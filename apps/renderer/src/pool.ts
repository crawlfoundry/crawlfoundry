import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import type { Browser } from 'playwright-core'
import { renderQueueWaitMs, renderTimeoutMs, type RenderFailure } from '@crawlfoundry/contracts/render'

export type PoolBrowser = Pick<Browser, 'newContext' | 'isConnected' | 'close'> & {
  once(event: 'disconnected', listener: () => void): unknown
}
export type PoolOptions = {
  // Pages rendered at the same time, each in its own context and renderer process.
  slots: number
  // Pages of one run (scope) rendered at the same time.
  perScope: number
  // Pages waiting in the service and of one run. More answer 429 with Retry-After.
  queue: number
  scopeQueue: number
  queueWaitMs: number
  // A browser is replaced after this many pages or above this share of the memory limit.
  recycleAfter: number
  recycleMemory: number
  // No new page starts above this share of the memory limit.
  pauseMemory: number
  hardMs: number
}
export type Busy = { busy: true; retryAfter: number }
// What a page answers when it never ran.
type Failed = { ok: false; reason: RenderFailure }
type Outcome = { ok: boolean }
type Job = {
  scope: string
  run: (browser: PoolBrowser, signal: AbortSignal) => Promise<Outcome>
  signal: AbortSignal
  finish: (result: Outcome | Failed | Busy) => void
  timer: NodeJS.Timeout
}
type Generation = { browser: PoolBrowser; pages: number; active: number; retiring: boolean }

const whole = (value: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback
}
const share = (value: string | undefined, fallback: number) => {
  const n = Number(value)
  return Number.isFinite(n) && n > 0.1 && n <= 1 ? n : fallback
}

// CPUs the container may use: the cgroup quota if one is set, else the visible cores.
export function containerCores() {
  const visible = availableParallelism()
  try {
    const [quota, period] = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/)
    const share = Number(quota) / Number(period)
    return Number.isFinite(share) && share > 0
      ? Math.max(1, Math.min(visible, Math.ceil(share)))
      : visible
  } catch {
    return visible
  }
}
// About 300 MB per tab plus 400 MB for the browser and the service, measured with replayed pages.
export const tabBytes = 300 * 1024 * 1024
export const baseBytes = 400 * 1024 * 1024

// Defaults follow the container: one tab per core (one core is kept free from three
// cores on), at most 16 tabs and only as many as the memory limit holds.
export function poolOptions(
  env: NodeJS.ProcessEnv = process.env,
  cores = containerCores(),
  memoryLimit: number | null = cgroupMemory()?.limit ?? null,
): PoolOptions {
  const byCpu = cores <= 2 ? cores : cores - 1
  const byMemory = memoryLimit ? Math.floor((memoryLimit - baseBytes) / tabBytes) : 16
  const slots = whole(env.CF_RENDER_TABS, Math.max(1, Math.min(16, byCpu, byMemory)), 1, 64)
  return {
    slots,
    perScope: whole(env.CF_RENDER_TABS_PER_RUN, slots, 1, slots),
    queue: whole(env.CF_RENDER_QUEUE, slots * 8, 1, 4096),
    scopeQueue: whole(env.CF_RENDER_QUEUE_PER_RUN, slots * 4, 1, 4096),
    queueWaitMs: renderQueueWaitMs,
    recycleAfter: whole(env.CF_RENDER_RECYCLE_PAGES, 500, 1, 100_000),
    recycleMemory: share(env.CF_RENDER_RECYCLE_MEMORY, 0.75),
    pauseMemory: share(env.CF_RENDER_PAUSE_MEMORY, 0.9),
    hardMs: renderTimeoutMs,
  }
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

// One browser with a fixed number of tabs. Runs are served in turn (round robin), so a
// large run never delays a small one by more than one page per slot. A browser that
// crashed or reached its page or memory limit is replaced, the old one closes once idle.
export class RenderPool {
  readonly options: PoolOptions
  readonly #launch: () => Promise<PoolBrowser>
  readonly #stalled: () => void
  readonly #memory: typeof cgroupMemory
  #current: Generation | undefined
  #launching: Promise<Generation> | undefined
  #failures = 0
  #closed = false
  readonly #queues = new Map<string, Job[]>()
  readonly #activeByScope = new Map<string, number>()
  #order: string[] = []
  #turn = 0
  #active = 0
  #queued = 0
  #finished: number[] = []
  #seconds = 2
  stats = { rendered: 0, failed: 0, rejected: 0, restarts: 0, pages: 0 }

  constructor(
    launch: () => Promise<PoolBrowser>,
    options: PoolOptions,
    stalled: () => void,
    memory: typeof cgroupMemory = cgroupMemory,
  ) {
    this.#launch = launch
    this.options = options
    this.#stalled = stalled
    this.#memory = memory
  }

  // Adopt an already verified browser as the first generation.
  adopt(browser: PoolBrowser) {
    this.#current = this.#watch(browser)
  }

  get healthy() {
    return !this.#closed && (!!this.#launching || !!this.#current?.browser.isConnected())
  }

  #watch(browser: PoolBrowser): Generation {
    const generation: Generation = { browser, pages: 0, active: 0, retiring: false }
    browser.once('disconnected', () => {
      if (this.#current === generation) {
        this.#current = undefined
        if (!this.#closed) {
          this.stats.restarts++
          this.#replace()
        }
      }
    })
    return generation
  }

  async #generation(): Promise<Generation> {
    const current = this.#current
    if (current && !current.retiring && current.browser.isConnected()) return current
    this.#launching ??= this.#launch()
      .then((browser) => {
        this.#failures = 0
        const generation = this.#watch(browser)
        if (this.#closed) void browser.close().catch(() => undefined)
        this.#current = generation
        return generation
      })
      .catch((error: unknown) => {
        // Three failed launches in a row end the process so the container restarts.
        if (++this.#failures >= 3) this.#stalled()
        throw error
      })
      .finally(() => {
        this.#launching = undefined
      })
    return this.#launching
  }

  #retire(generation: Generation) {
    if (generation.retiring) return
    generation.retiring = true
    if (this.#current === generation) {
      this.#current = undefined
      this.stats.restarts++
      this.#replace()
    }
    if (generation.active === 0) this.#close(generation)
  }

  // Starts the next browser at once. Without it the service reports itself unhealthy
  // after a recycle or crash, refuses every page and so never launches a browser.
  #replace() {
    if (!this.#closed) this.#generation().catch(() => undefined)
  }

  #close(generation: Generation) {
    const hung = setTimeout(this.#stalled, this.options.hardMs + 3000)
    void generation.browser
      .close()
      .catch(() => undefined)
      .finally(() => clearTimeout(hung))
  }

  #retryAfter() {
    const waiting = this.#queued + this.#active
    return Math.max(1, Math.min(60, Math.ceil((waiting / this.options.slots) * this.#seconds)))
  }

  submit<T extends Outcome>(
    scope: string,
    run: (browser: PoolBrowser, signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T | Failed | Busy> {
    const queue = this.#queues.get(scope) ?? []
    if (this.#closed || this.#queued >= this.options.queue || queue.length >= this.options.scopeQueue) {
      this.stats.rejected++
      return Promise.resolve({ busy: true, retryAfter: this.#retryAfter() })
    }
    return new Promise((resolve) => {
      const job: Job = {
        scope,
        run,
        signal,
        // Only this page's own `run` and the pool itself answer.
        finish: (result) => resolve(result as T | Failed | Busy),
        // A page that waited too long goes back to the worker, which retries later.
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
          if (this.#dequeue(job)) resolve({ ok: false, reason: 'timeout' })
        },
        { once: true },
      )
      if (!this.#queues.has(scope)) {
        this.#queues.set(scope, queue)
        this.#order.push(scope)
      }
      queue.push(job)
      this.#queued++
      this.#pump()
    })
  }

  #dequeue(job: Job) {
    const queue = this.#queues.get(job.scope)
    const at = queue?.indexOf(job) ?? -1
    if (!queue || at < 0) return false
    queue.splice(at, 1)
    this.#queued--
    clearTimeout(job.timer)
    if (!queue.length) this.#drop(job.scope)
    return true
  }

  #drop(scope: string) {
    this.#queues.delete(scope)
    const at = this.#order.indexOf(scope)
    if (at < 0) return
    this.#order.splice(at, 1)
    if (at < this.#turn) this.#turn--
    if (this.#turn >= this.#order.length) this.#turn = 0
  }

  // The next job in round robin order whose run is below its tab limit.
  #next(): Job | undefined {
    const count = this.#order.length
    for (let i = 0; i < count; i++) {
      const at = (this.#turn + i) % count
      const scope = this.#order[at] ?? ''
      if ((this.#activeByScope.get(scope) ?? 0) >= this.options.perScope) continue
      const queue = this.#queues.get(scope)
      const job = queue?.shift()
      if (!queue || !job) continue
      this.#turn = (at + 1) % count
      this.#queued--
      clearTimeout(job.timer)
      if (!queue.length) this.#drop(scope)
      return job
    }
    return
  }

  #pump() {
    while (this.#active < this.options.slots && this.#queued > 0) {
      // Under memory pressure only running pages finish until memory falls again.
      const memory = this.#memory()
      if (memory?.limit && this.#active > 0 && memory.used > memory.limit * this.options.pauseMemory)
        return
      const job = this.#next()
      if (!job) return
      this.#start(job).catch(() => undefined)
    }
  }

  async #start(job: Job) {
    this.#active++
    this.#activeByScope.set(job.scope, (this.#activeByScope.get(job.scope) ?? 0) + 1)
    const started = performance.now()
    let generation: Generation | undefined
    // A browser call that never settles cannot hold the service: the owner stops the
    // process, and the container restarts with a fresh browser.
    const watchdog = setTimeout(this.#stalled, this.options.hardMs + 3000)
    let result: Outcome | Failed
    try {
      generation = await this.#generation()
      generation.active++
      const signal = AbortSignal.any([job.signal, AbortSignal.timeout(this.options.hardMs)])
      result = await job.run(generation.browser, signal)
    } catch {
      result = { ok: false, reason: 'unavailable' }
    } finally {
      clearTimeout(watchdog)
    }
    this.#active--
    const left = (this.#activeByScope.get(job.scope) ?? 1) - 1
    if (left) this.#activeByScope.set(job.scope, left)
    else this.#activeByScope.delete(job.scope)
    const seconds = (performance.now() - started) / 1000
    this.#seconds = this.#seconds * 0.9 + seconds * 0.1
    if (result.ok) this.stats.rendered++
    else this.stats.failed++
    const now = Date.now()
    this.#finished.push(now)
    while ((this.#finished[0] ?? now) < now - 60_000) this.#finished.shift()
    if (generation) {
      generation.active--
      generation.pages++
      this.stats.pages++
      const memory = this.#memory()
      if (
        (!generation.retiring && generation.pages >= this.options.recycleAfter) ||
        (memory?.limit && memory.used > memory.limit * this.options.recycleMemory) ||
        !generation.browser.isConnected()
      ) {
        if (generation.retiring) {
          if (generation.active === 0) this.#close(generation)
        } else this.#retire(generation)
      } else if (generation.retiring && generation.active === 0) this.#close(generation)
    }
    job.finish(result)
    this.#pump()
  }

  metrics() {
    const memory = this.#memory()
    const cutoff = Date.now() - 60_000
    return {
      slots: this.options.slots,
      active: this.#active,
      queued: this.#queued,
      scopes: new Set([...this.#queues.keys(), ...this.#activeByScope.keys()]).size,
      rendered: this.stats.rendered,
      failed: this.stats.failed,
      rejected: this.stats.rejected,
      perMinute: this.#finished.filter((at) => at >= cutoff).length,
      restarts: this.stats.restarts,
      browserPages: this.#current?.pages ?? 0,
      memoryBytes: memory?.used ?? null,
      memoryLimitBytes: memory?.limit ?? null,
    }
  }

  async close() {
    this.#closed = true
    for (const scope of [...this.#order])
      for (const job of [...(this.#queues.get(scope) ?? [])])
        if (this.#dequeue(job)) job.finish({ ok: false, reason: 'unavailable' })
    await this.#current?.browser.close().catch(() => undefined)
  }
}
