import { ComparisonJob } from '@crawlfoundry/contracts/content-comparison'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { runComparisonJob, type ComparisonOrders } from '@crawlfoundry/core/content-comparison'
import { comparisonQueue, type Database } from '@crawlfoundry/database'
import { labRunId } from './gateway/lab-run.ts'
import { RetryLater, workJobs } from './job.ts'

export { maintainComparisons } from '@crawlfoundry/core/content-comparison'

export function comparisonWorker(
  db: Database,
  fetch: FetchPage,
  shutdown: AbortSignal,
  orders?: ComparisonOrders,
) {
  // The restricted public reader also checks opt-outs on redirects and in headers.
  const page: FetchPage = (job, signal, permit) =>
    fetch({ ...job, run: labRunId(job.run) }, signal, permit)
  return workJobs<ComparisonJob>(
    db,
    comparisonQueue,
    { batchSize: 1, pollingIntervalSeconds: 1, burstWhenBatchFull: true },
    async (entry) => {
      const job = ComparisonJob.parse(entry.data)
      if (entry.id !== job.generation) throw new Error('Inconsistent job identity')
      const signal = AbortSignal.any([shutdown, entry.signal, AbortSignal.timeout(58_000)])
      const last = entry.retryCount >= 2
      try {
        await runComparisonJob(db, job, page, signal, last, orders)
      } catch (error) {
        if (signal.aborted && !last) throw new RetryLater()
        throw error
      }
    },
  )
}
