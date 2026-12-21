import { createHash } from 'node:crypto'
import { z } from 'zod'
import { evidence } from '../deploy/attestation.ts'
import { distribution } from './stats.ts'

// Identity is available before the load test and independent of its result.
// The image order is fixed by the same schema the installer verifies.
export const build = evidence
  .pick({
    commit: true,
    version: true,
    lock: true,
    web: true,
    migrations: true,
    bundle: true,
    schema: true,
    platform: true,
    images: true,
  })
  .strip()
export function buildId(input: unknown) {
  const identity = build.parse(input)
  if (new Set(Object.values(identity.images)).size !== 6)
    throw new Error('Distinct image identities required')
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}

const count = z.int().nonnegative()
const positive = z.int().positive()
const id = z.uuid().toLowerCase()
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const mode = z.enum(['plain', 'rendered'])
const query = z.enum(['dashboard', 'summary', 'details', 'board'])
const sample = {
  // Independent monitor. Use the complete service group's cgroup high water mark.
  workerStartedMs: positive,
  peakBytes: positive,
  oomKills: z.literal(0),
  active: count,
  queued: count,
  held: count,
  used: count,
  databaseBytes: positive,
  logBytes: count,
}
export const event = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('start'),
    suite: z.enum(['release', 'fixture']),
    cpus: z.literal(4),
    memoryLimitBytes: z.literal(8589934592),
    slots: positive,
    jobLimit: positive,
    ...sample,
  }),
  z.strictObject({ type: z.literal('health'), ...sample }),
  z.strictObject({ type: z.literal('accepted'), id }),
  z.strictObject({ type: z.literal('burstDue'), due: positive }),
  z.strictObject({ type: z.literal('completed'), id, success: z.boolean() }),
  z.strictObject({
    type: z.literal('overBudget'),
    status: z.int().min(100).max(599),
    error: z.enum(['limit_reached', 'other']),
  }),
  z.strictObject({ type: z.literal('crawl'), id, mode, transport: z.literal('http') }),
  z.strictObject({ type: z.literal('crawled'), id, pages: positive }),
  z.strictObject({
    type: z.literal('read'),
    mode: mode.or(z.literal('queue')),
    query,
    durationUs: positive,
  }),
  z.strictObject({ type: z.literal('finish'), ...sample }),
])
export const observation = z.strictObject({
  v: z.literal(1),
  build: digest,
  session: id,
  seq: count,
  atMs: positive,
  elapsedMs: count,
  event,
})
export type Observation = z.infer<typeof observation>
type Event = Observation['event']
type Of<K extends Event['type']> = Extract<Event, { type: K }>
const hour = 3600000
const maxGap = 5 * 60000

// The first worker is held back until every job of the burst is due. Only
// after this cohort drains do the next 24 hours of admissions begin.
class Queue {
  private admitted = new Set<string>()
  private completed = new Set<string>()
  private failed = 0
  private dayStart: number | undefined
  private timely = 0
  private hours = new Set<number>()
  private probed = false
  burst = 0
  violations = 0
  busy() {
    return this.burst > 0 && this.completed.size < this.admitted.size
  }
  has(id: string) {
    return this.admitted.has(id)
  }

  add(e: Of<'accepted' | 'completed' | 'burstDue' | 'overBudget'>, elapsed: number, limit: number) {
    if (this.probed) throw new Error('Queue event after limit probe')
    switch (e.type) {
      case 'accepted': {
        if (this.admitted.has(e.id)) throw new Error('Duplicate operation')
        if (this.burst) this.day(elapsed)
        this.admitted.add(e.id)
        if (this.admitted.size > limit) this.violations++
        break
      }
      case 'burstDue':
        if (this.burst || e.due !== this.admitted.size) throw new Error('Incorrect due backlog')
        this.burst = e.due
        break
      case 'completed':
        if (!this.burst || !this.admitted.has(e.id) || this.completed.has(e.id))
          throw new Error('Unknown, premature or duplicate completion')
        this.completed.add(e.id)
        if (!e.success) this.failed++
        else if (this.dayStart !== undefined && elapsed < this.dayStart + 24 * hour) this.timely++
        break
      case 'overBudget':
        if (this.admitted.size !== limit) throw new Error('Missing full-budget probe')
        this.probed = true
        if (e.status < 400 || e.status >= 500 || e.error !== 'limit_reached') this.violations++
        break
    }
  }
  private day(elapsed: number) {
    if (this.dayStart === undefined) {
      if (this.completed.size !== this.burst) throw new Error('Burst has not drained')
      this.dayStart = elapsed
    }
    const bucket = Math.floor((elapsed - this.dayStart) / hour)
    if (bucket >= 24) throw new Error('Daily jobs span more than one day')
    this.hours.add(bucket)
  }
  result(end: Of<'finish'>, elapsed: number) {
    if (
      !this.probed ||
      this.hours.size !== 24 ||
      this.dayStart === undefined ||
      elapsed < this.dayStart + 24 * hour
    )
      throw new Error('Incomplete real-time daily workload')
    if (end.active || end.queued || end.held || end.used !== this.admitted.size)
      throw new Error('Queue or budget did not reconcile')
    return {
      jobsInOneDay: this.timely,
      burst: this.burst,
      lostJobs: this.admitted.size - this.completed.size + this.failed,
      limitViolations: this.violations,
    }
  }
}

class Crawl {
  private active = 0
  private readings = {
    dashboard: [] as number[],
    summary: [] as number[],
    details: [] as number[],
    board: [] as number[],
  }
  pages = 0
  parallel = 0

  begin() {
    if (!this.pages && this.active) throw new Error('Finish baseline crawl first')
    this.active++
    if (this.pages) this.parallel = Math.max(this.parallel, this.active)
  }
  finish(pages: number) {
    if (!this.pages) this.pages = pages
    this.active--
  }
  read(e: Of<'read'>) {
    if (this.active < 4) throw new Error('Interactive reads require four registered runs')
    this.readings[e.query].push(e.durationUs)
  }
  p95() {
    if (this.active) throw new Error('Unfinished crawl')
    return Math.max(
      ...Object.values(this.readings).map((readings) => {
        if (readings.length < 100) throw new Error('Missing interactive samples')
        return distribution(readings).p95
      }),
    )
  }
}

class Endurance {
  private last = 0
  private wall = 0
  private used = 0
  private worker = 0
  restarts = 0
  peak = 0

  observe(row: Observation, start: Of<'start'>, queue: Queue) {
    const e = row.event
    if (row.elapsedMs - this.last > maxGap) throw new Error('Gap in endurance monitor')
    if (e.type !== 'health' && e.type !== 'start' && e.type !== 'finish') return
    if (e.workerStartedMs > row.atMs || e.workerStartedMs < this.worker)
      throw new Error('Invalid worker start')
    if (e.used < this.used) throw new Error('Budget counter regressed')
    if (this.worker && e.workerStartedMs !== this.worker) {
      if (e.workerStartedMs <= this.wall) throw new Error('Unverified restart')
      this.restarts++
    }
    this.last = row.elapsedMs
    this.wall = row.atMs
    this.used = e.used
    this.worker = e.workerStartedMs
    this.peak = Math.max(this.peak, e.peakBytes)
    if (e.active > start.slots || e.used + e.held > start.jobLimit) queue.violations++
  }
}

export class ReleaseLoad {
  private first: Observation | undefined
  private start: Of<'start'> | undefined
  private end: Of<'finish'> | undefined
  private sequence = 0
  private elapsed = 0
  private wall = 0
  private endurance = new Endurance()
  private jobs = new Queue()
  private dashboards: number[] = []
  private runs = new Map<string, Crawl | null>()
  private plain = new Crawl()
  private rendered = new Crawl()

  add(row: Observation) {
    this.checkClock(row)
    const e = row.event
    if (e.type === 'start') {
      if (this.start || e.queued || e.active || e.held || e.used)
        throw new Error('Expected an empty initial queue')
      this.start = e
    }
    if (!this.start) throw new Error('Missing initial observation')
    if (e.type === 'accepted' && this.runs.has(e.id)) throw new Error('Crawl counted as a queue job')
    this.endurance.observe(row, this.start, this.jobs)
    switch (e.type) {
      case 'start':
      case 'health':
        break
      case 'finish':
        this.end = e
        break
      case 'accepted':
      case 'completed':
      case 'burstDue':
      case 'overBudget':
        this.jobs.add(e, row.elapsedMs, this.start.jobLimit)
        break
      case 'crawl':
        if (this.runs.has(e.id) || this.jobs.has(e.id)) throw new Error('Duplicate crawl')
        this[e.mode].begin()
        this.runs.set(e.id, this[e.mode])
        break
      case 'crawled': {
        const run = this.runs.get(e.id)
        if (!run) throw new Error('Unknown or already completed crawl')
        run.finish(e.pages)
        this.runs.set(e.id, null)
        break
      }
      case 'read':
        if (e.mode !== 'queue') this[e.mode].read(e)
        else if (e.query === 'dashboard' && this.jobs.busy()) this.dashboards.push(e.durationUs)
        else throw new Error('Unexpected queue query')
        break
    }
  }

  private checkClock(row: Observation) {
    this.first ??= row
    if (
      this.end ||
      row.seq !== this.sequence++ ||
      row.session !== this.first.session ||
      row.build !== this.first.build
    )
      throw new Error('Mixed, reordered or truncated observation stream')
    if (
      (!row.seq && row.elapsedMs !== 0) ||
      row.elapsedMs < this.elapsed ||
      row.atMs < this.wall ||
      Math.abs(row.atMs - this.first.atMs - row.elapsedMs) > 60000
    )
      throw new Error('Inconsistent measurement clocks')
    this.wall = row.atMs
    this.elapsed = row.elapsedMs
  }

  result(observations: string, nowMs = Date.now()) {
    if (!this.first || !this.start || !this.end || this.wall > nowMs || this.dashboards.length < 100)
      throw new Error('Incomplete measurement run')
    const p95Us = Math.max(distribution(this.dashboards).p95, this.plain.p95(), this.rendered.p95())
    const load = evidence.shape.load.parse({
      durationHours: Math.min(this.elapsed, this.wall - this.first.atMs) / hour,
      restarts: this.endurance.restarts,
      ...this.jobs.result(this.end, this.elapsed),
      pages: Math.min(this.plain.pages, this.rendered.pages),
      parallelRuns: Math.min(this.plain.parallel, this.rendered.parallel),
      p95Milliseconds: p95Us / 1000,
      maxMemoryMiB: this.endurance.peak / 1048576,
      observations,
    })
    return { load, build: this.first.build, suite: this.start.suite }
  }
}
