import type { Job, WorkOptions } from 'pg-boss'
import { backgroundStarted, logError, logEvent, withLogContext } from '@crawlfoundry/core/log'
export { logged } from '@crawlfoundry/core/log'
import type { Database } from '@crawlfoundry/database'

// The frame of every queue handler (docs/adr/0013-errors.md). Each job runs with
// its queue, job ID and attempt in the log context, so every line it writes can
// be found by the job. A defect is logged with its frames and thrown again, and
// pg-boss retries it with the backoff of its queue. A planned retry throws
// RetryLater and is logged without frames. Expected outcomes are stored as reasons
// by the handler and never thrown.
export class RetryLater extends Error {
  constructor() {
    super('Retry later')
    this.name = 'RetryLater'
  }
}

export function runJob<T>(queue: string, job: Job<T>, handle: (job: Job<T>) => Promise<unknown>) {
  return withLogContext({ queue, jobId: job.id, attempt: job.retryCount }, async () => {
    backgroundStarted('job')
    try {
      await handle(job)
    } catch (error) {
      if (error instanceof RetryLater) logEvent('warn', 'job_retry')
      else logError('job_failed', error)
      throw error
    }
  })
}

// fetch() skips the timers and signal installed by pg-boss work().
async function selectedJob<T>(
  boss: Database['queue'],
  queue: string,
  job: Job<T>,
  handle: (job: Job<T>) => Promise<unknown>,
) {
  const claim = new AbortController()
  const lost = Promise.withResolvers<void>()
  claim.signal.addEventListener('abort', () => lost.resolve(), { once: true })
  const refresh = async () => {
    const { settled } = await boss.touch(queue, job)
    if (settled && !settled.includes(job.id)) claim.abort()
  }
  const heartbeat = job.heartbeatSeconds
    ? setInterval(() => {
        if (!claim.signal.aborted) refresh().catch((error: unknown) => logError('job_failed', error))
      }, job.heartbeatSeconds * 500)
    : undefined
  const timeout = setTimeout(() => claim.abort(), job.expireInSeconds * 1000)
  const work = runJob(queue, { ...job, signal: claim.signal }, handle).catch(() => claim.abort())
  try {
    await Promise.race([work, lost.promise])
    if (claim.signal.aborted) await boss.fail(queue, job)
    else await boss.complete(queue, job)
  } finally {
    clearTimeout(timeout)
    clearInterval(heartbeat)
    // Keep the slot occupied until the old handler stops.
    await work
  }
  return job.id
}

// The same frame for a batch or a single transactionally selected delivery.
export async function workJobs<T>(
  db: Pick<Database, 'queue'>,
  queue: string,
  options: WorkOptions | { delivery: Job<T> },
  handle: (job: Job<T>) => Promise<unknown>,
) {
  if ('delivery' in options) return selectedJob(db.queue, queue, options.delivery, handle)
  return db.queue.work<T>(queue, options, async (jobs) => {
    for (const job of jobs) await runJob(queue, job, handle)
  })
}
