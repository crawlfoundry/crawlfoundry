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

// db.queue.work with the frame around each job of a batch.
export async function workJobs<T>(
  db: Pick<Database, 'queue'>,
  queue: string,
  options: WorkOptions,
  handle: (job: Job<T>) => Promise<unknown>,
) {
  return db.queue.work<T>(queue, options, async (jobs) => {
    for (const job of jobs) await runJob(queue, job, handle)
  })
}
