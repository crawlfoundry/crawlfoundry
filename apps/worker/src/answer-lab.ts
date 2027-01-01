import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { runLabJob } from '@crawlfoundry/core/answer-lab'
import { LabDelivery, answerLabQueue, type Database } from '@crawlfoundry/database'
import { labRunId } from './gateway/lab-run.ts'
import { RetryLater, workJobs } from './job.ts'

export function labWorker(db: Database, fetch: FetchPage, stop: AbortSignal) {
  const page: FetchPage = (job, signal, permit) =>
    fetch({ ...job, run: labRunId(job.run) }, signal, permit)
  return workJobs(
    db,
    answerLabQueue,
    {
      batchSize: 1,
      pollingIntervalSeconds: 1,
      burstWhenBatchFull: true,
    },
    async (entry) => {
      const job = LabDelivery.parse(entry.data)
      if (entry.id !== job.id) throw new Error('Unexpected answer lab delivery')
      const signal = AbortSignal.any([stop, entry.signal, AbortSignal.timeout(58_000)])
      try {
        await runLabJob(db, job, page, signal, entry.retryCount >= 2)
      } catch (error) {
        if (signal.aborted && entry.retryCount < 2) throw new RetryLater()
        throw error
      }
    },
  )
}
