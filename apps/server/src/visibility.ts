import { visibilityService } from '@crawlfoundry/core'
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
  let running: Promise<void> | undefined
  // Unsent reservations must expire even after the last provider was removed.
  const timer = setInterval(() => {
    running ??= service
      .runDue(halt.signal)
      .catch((error: unknown) => logError('visibility.scheduled_failed', error))
      .finally(() => {
        running = undefined
      })
  }, 5000)

  return {
    ...service,
    async close() {
      halt.abort()
      clearInterval(timer)
      await running
    },
  }
}
