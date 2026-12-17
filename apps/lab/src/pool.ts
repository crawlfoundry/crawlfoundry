import { readFileSync } from 'node:fs'
import {
  labQueueWaitMs,
  labTimeoutBounds,
  type LabMeasureInput,
  type LabMeasureOutput,
  type LabMetrics,
} from '@crawlfoundry/contracts/lab'

export type LabJobRunner = {
  run: (input: LabMeasureInput, signal: AbortSignal) => Promise<LabMeasureOutput>
  retire?: () => Promise<void>
  close?: () => Promise<void>
  readonly pages?: number
  readonly restarts?: number
  readonly healthy?: boolean
}

export type LabPoolOptions = {
  slots: 1
  queue: number
  queueWaitMs: number
  recycleAfter: number
  recycleMemory: number
  pauseMemory: number
  defaultTimeoutMs: number
  watchdogGraceMs: number
}

export type LabBusyReply = { busy: true; retryAfter: number }

type Job = {
  input: LabMeasureInput
  signal: AbortSignal
  finish: (result: LabMeasureOutput | LabBusyReply) => void
  timer: NodeJS.Timeout
}

const whole = (value: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback
}

const share = (value: string | undefined, fallback: number) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0.1 && n <= 1 ? n : fallback
}

// cgroup v2 memory of the container, or nothing outside a container.
export function cgroupMemory(): { used: number; limit: number | null } | undefined {
  try {
    const used = Number(readFileSync('/sys/fs/cgroup/memory.current', 'utf8'))
    const max = readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim()
    return Number.isFinite(used) ? { used, limit: max === 'max' ? null : Number(max) } : undefined
  } catch {
    return
  }
}

export function poolOptions(env: NodeJS.ProcessEnv = process.env): LabPoolOptions {
  return {
    // Strictly one active measurement per instance so Web Vitals never contend for CPU.
    slots: 1,
    queue: whole(env.CF_LAB_QUEUE, 4, 0, 256),
    queueWaitMs: whole(env.CF_LAB_QUEUE_WAIT_MS, labQueueWaitMs, 1000, 120_000),
    recycleAfter: whole(env.CF_LAB_RECYCLE_PAGES, 25, 1, 1000),
    recycleMemory: share(env.CF_LAB_RECYCLE_MEMORY, 0.75),
    pauseMemory: share(env.CF_LAB_PAUSE_MEMORY, 0.9),
    defaultTimeoutMs: whole(
      env.CF_LAB_TIMEOUT,
      labTimeoutBounds.standard,
      labTimeoutBounds.min,
      labTimeoutBounds.max,
    ),
    watchdogGraceMs: 25_000,
  }
}

// Serial measurement queue with bounded waiting, Retry-After overload signaling,
// memory pressure checks and hang watchdog.
export class LabPool {
  readonly options: LabPoolOptions
  readonly #runner: LabJobRunner
  readonly #stalled: () => void
  readonly #memory: typeof cgroupMemory
  readonly #queue: Job[] = []
  #active = 0
  #failures = 0
  #closed = false
  #finished: number[] = []
  #seconds = 10
  stats = { measured: 0, failed: 0, rejected: 0, restarts: 0 }

  constructor(
    runner: LabJobRunner,
    options: LabPoolOptions = poolOptions(),
    stalled: () => void = () => undefined,
    memory: typeof cgroupMemory = cgroupMemory,
  ) {
    this.#runner = runner
    this.options = options
    this.#stalled = stalled
    this.#memory = memory
  }

  get healthy() {
    return !this.#closed && this.#failures < 3 && (this.#runner.healthy ?? true)
  }

  #retryAfter() {
    const waiting = this.#queue.length + this.#active
    return Math.max(1, Math.min(60, Math.ceil(waiting * this.#seconds)))
  }

  #memoryPaused() {
    const memory = this.#memory()
    return !!(memory?.limit && memory.used > memory.limit * this.options.pauseMemory)
  }

  submit(input: LabMeasureInput, signal: AbortSignal): Promise<LabMeasureOutput | LabBusyReply> {
    if (this.#closed) {
      this.stats.rejected++
      return Promise.resolve({ busy: true, retryAfter: 5 })
    }
    if (signal.aborted)
      return Promise.resolve({ browser: null, result: { state: 'failed', reason: 'interrupted' } })
    if (this.#active === 0 && this.#memoryPaused()) {
      this.stats.rejected++
      this.#runner.retire?.().catch(() => undefined)
      return Promise.resolve({ busy: true, retryAfter: 5 })
    }
    const busyOrFull =
      this.#queue.length >= this.options.queue && (this.#active > 0 || this.#memoryPaused())
    if (busyOrFull) {
      this.stats.rejected++
      return Promise.resolve({ busy: true, retryAfter: this.#retryAfter() })
    }
    return new Promise((resolve) => {
      const job: Job = {
        input,
        signal,
        finish: resolve,
        timer: setTimeout(() => {
          if (this.#dequeue(job)) {
            this.stats.rejected++
            resolve({ busy: true, retryAfter: this.#retryAfter() })
          }
        }, this.options.queueWaitMs),
      }
      signal.addEventListener(
        'abort',
        () => {
          if (this.#dequeue(job))
            resolve({ browser: null, result: { state: 'failed', reason: 'interrupted' } })
        },
        { once: true },
      )
      this.#queue.push(job)
      this.#pump()
    })
  }

  #dequeue(job: Job) {
    const at = this.#queue.indexOf(job)
    if (at < 0) return false
    this.#queue.splice(at, 1)
    clearTimeout(job.timer)
    return true
  }

  #pump() {
    if (this.#closed || this.#active > 0 || this.#queue.length === 0) return
    if (this.#memoryPaused()) {
      this.#runner.retire?.().catch(() => undefined)
      for (const job of [...this.#queue]) {
        if (this.#dequeue(job)) {
          this.stats.rejected++
          job.finish({ busy: true, retryAfter: 5 })
        }
      }
      return
    }
    const job = this.#queue.shift()
    if (!job) return
    clearTimeout(job.timer)
    void this.#start(job).catch(() => undefined)
  }

  async #start(job: Job) {
    this.#active = 1
    const started = performance.now()
    const pageTimeout = job.input.timeout ?? this.options.defaultTimeoutMs
    const watchdog = setTimeout(this.#stalled, pageTimeout + this.options.watchdogGraceMs)
    let output: LabMeasureOutput
    try {
      const signal = AbortSignal.any([job.signal, AbortSignal.timeout(pageTimeout + 10_000)])
      output = await this.#runner.run(job.input, signal)
      // Without a browser every page ends as unavailable. Three in a row mark the
      // instance unhealthy and end the process, so it restarts instead of draining pages.
      const result = output.result
      if (output.browser === null && result.state === 'failed' && result.reason === 'unavailable') {
        if (++this.#failures >= 3) this.#stalled()
      } else this.#failures = 0
    } catch {
      if (++this.#failures >= 3) this.#stalled()
      output = {
        browser: null,
        result: { state: 'failed', reason: job.signal.aborted ? 'interrupted' : 'unavailable' },
      }
    } finally {
      clearTimeout(watchdog)
    }
    this.#active = 0
    const seconds = Math.max(0.5, (performance.now() - started) / 1000)
    this.#seconds = this.#seconds * 0.8 + seconds * 0.2
    if (output.result.state === 'measured') this.stats.measured++
    else this.stats.failed++
    const now = Date.now()
    this.#finished.push(now)
    while ((this.#finished[0] ?? now) < now - 60_000) this.#finished.shift()
    const memory = this.#memory()
    if (memory?.limit && memory.used > memory.limit * this.options.recycleMemory) {
      this.stats.restarts++
      await this.#runner.retire?.().catch(() => undefined)
    }
    job.finish(output)
    this.#pump()
  }

  metrics(): LabMetrics {
    const memory = this.#memory()
    const cutoff = Date.now() - 60_000
    return {
      slots: 1,
      active: this.#active,
      queued: this.#queue.length,
      measured: this.stats.measured,
      failed: this.stats.failed,
      rejected: this.stats.rejected,
      perMinute: this.#finished.filter((at) => at >= cutoff).length,
      restarts: this.stats.restarts + (this.#runner.restarts ?? 0),
      browserPages: this.#runner.pages ?? 0,
      memoryBytes: memory?.used ?? null,
      memoryLimitBytes: memory?.limit ?? null,
    }
  }

  async close() {
    this.#closed = true
    for (const job of [...this.#queue]) {
      if (this.#dequeue(job))
        job.finish({ browser: null, result: { state: 'failed', reason: 'unavailable' } })
    }
    await this.#runner.close?.().catch(() => undefined)
  }
}
