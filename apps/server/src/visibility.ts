import { visibilityService } from '@crawlfoundry/core'
import type { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import type { Database } from '@crawlfoundry/database'

type VisibilityConfig = Parameters<typeof visibilityService>[1]

// Scheduled visibility runner for configured local or operator-licensed AI providers.
export function visibilityJobs(db: Database, config?: VisibilityConfig, supplier?: MarketSupplier) {
  const service = visibilityService(db, config, supplier)
  const halt = new AbortController()
  let running: Promise<void> | undefined
  let timer: ReturnType<typeof setInterval> | undefined

  function ensureTimer() {
    if (timer || halt.signal.aborted) return
    timer = setInterval(() => {
      running ??= service
        .runDue(halt.signal)
        .catch(() => console.error('Visibility scheduled check failed'))
        .finally(() => {
          running = undefined
        })
    }, 5000)
  }

  if (config || supplier) ensureTimer()

  return {
    ...service,
    attachSupplier(next?: MarketSupplier) {
      service.attachSupplier(next)
      if (next) ensureTimer()
    },
    async close() {
      halt.abort()
      if (timer) clearInterval(timer)
      await running
    },
  }
}
