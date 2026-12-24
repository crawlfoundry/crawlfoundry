import type { MarketLookup, RateLookup } from '@crawlfoundry/core'
import {
  enqueueDueAutomationDeliveries,
  processAutomationDelivery,
  reconcileAutomationCompletions,
} from '@crawlfoundry/core/worker'
import { automation, automationQueue, type Database } from '@crawlfoundry/database'
import { logged, workJobs } from './job.ts'

export async function automationWorker(
  db: Database,
  stop: AbortSignal,
  getRates?: RateLookup,
  onError: (error: unknown) => void = logged('automation.tick_failed'),
  getMarket?: MarketLookup,
) {
  await workJobs(
    db,
    automationQueue,
    { batchSize: 1, pollingIntervalSeconds: 1, burstWhenBatchFull: true },
    async (job) => {
      if (stop.aborted) return
      const delivery = automation.AutomationDelivery.parse(job.data)
      await processAutomationDelivery(db, delivery, getRates, Date.now, getMarket)
    },
  )

  const tick = async () => {
    if (stop.aborted) return
    try {
      await enqueueDueAutomationDeliveries(db)
      await reconcileAutomationCompletions(db)
    } catch (err) {
      onError(err)
    }
  }

  return tick
}
