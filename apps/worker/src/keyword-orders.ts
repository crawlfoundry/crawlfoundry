import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import {
  checkedSource,
  processKeywordOrder,
  reconcileKeywordReceipt,
  resumeKeywordOrders,
  type KeywordSource,
} from '@crawlfoundry/core/worker'
import { keywordQueue, type Database } from '@crawlfoundry/database'
import { workJobs } from './job.ts'

export async function keywordWorker(
  db: Database,
  stop: AbortSignal,
  options?: KeywordSource,
  startup: 'reconcile' | 'defer' = 'reconcile',
) {
  const provider = options ? checkedSource(options) : undefined
  const reconcile = async () => {
    await resumeKeywordOrders(db, provider, stop)
    if (provider && (provider.rates.direct || db.serviceMode === 'cloud'))
      await reconcileKeywordReceipt(db, provider, stop)
  }
  if (startup === 'reconcile') await reconcile()
  if (!provider) return reconcile
  await workJobs(
    db,
    keywordQueue,
    { batchSize: 1, pollingIntervalSeconds: 1, burstWhenBatchFull: true },
    async (entry) => {
      const job = KeywordDelivery.parse(entry.data)
      if (entry.id !== job.id) throw new Error('Unexpected keyword delivery identity')
      if (!stop.aborted) await processKeywordOrder(db, job, provider, stop)
    },
  )
  return reconcile
}
