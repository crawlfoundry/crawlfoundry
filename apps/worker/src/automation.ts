import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import {
  enqueueDueAutomationDeliveries,
  processAutomationDelivery,
  reconcileAutomationCompletions,
} from '@crawlfoundry/core/worker'
import { automation, automationQueue, type Database } from '@crawlfoundry/database'

export async function automationWorker(
  db: Database,
  stop: AbortSignal,
  getRates?: () => RateCard | undefined,
  onError: (error: unknown) => void = (err) => console.error(err),
) {
  await db.queue.work(
    automationQueue,
    { batchSize: 1, pollingIntervalSeconds: 1, burstWhenBatchFull: true },
    async (jobs) => {
      for (const job of jobs) {
        if (stop.aborted) return
        const delivery = automation.AutomationDelivery.parse(job.data)
        await processAutomationDelivery(db, delivery, getRates)
      }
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
