import { countAnswers, visibilityService } from '@crawlfoundry/core'
import type { SupplierSource } from '@crawlfoundry/core/market-supplier'
import type { Database } from '@crawlfoundry/database'
import { logError } from '@crawlfoundry/core/log'

type VisibilityConfig = Parameters<typeof visibilityService>[1]

// Scheduled visibility runner for configured local or operator-licensed AI providers.
export function visibilityJobs(
  db: Database,
  config?: VisibilityConfig,
  supplier?: SupplierSource,
  sourceKey?: Buffer,
) {
  const service = visibilityService(db, config, supplier, sourceKey)
  const halt = new AbortController()
  // Each task waits only for itself. A slow single plan never delays the runs of other websites.
  function repeated(task: (signal: AbortSignal) => Promise<void>) {
    let running: Promise<void> | undefined
    return {
      start() {
        running ??= task(halt.signal)
          .catch((error: unknown) => logError('visibility.scheduled_failed', error))
          .finally(() => {
            running = undefined
          })
      },
      done: () => running,
    }
  }
  // Unsent reservations must expire even after the last provider was removed.
  const tasks = [
    repeated(service.runDue),
    repeated(service.runBatches),
    repeated((signal) => countAnswers(db, signal)),
  ]
  const timer = setInterval(() => {
    for (const task of tasks) task.start()
  }, 5000)

  return {
    ...service,
    async close() {
      halt.abort()
      clearInterval(timer)
      for (const task of tasks) await task.done()
      await service.batchesIdle()
    },
  }
}
