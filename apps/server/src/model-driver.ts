import { refreshModels } from '@crawlfoundry/core/agent-model-catalog-service'
import { catalogEvery } from '@crawlfoundry/core/agent-model-catalog-source'
import { logError, logEvent } from '@crawlfoundry/core/log'
import type { ProviderHub } from '@crawlfoundry/core/provider-settings'
import type { Database } from '@crawlfoundry/database'

export type ModelOptions = { send: Parameters<typeof refreshModels>[1]; interval?: number }

// One owner, independent of the agent worker. A saved account wakes it immediately.
export function modelService(db: Database, hub: ProviderHub, options?: ModelOptions) {
  let running: Promise<void> | undefined
  let next = 0
  function refresh() {
    const now = Date.now()
    if (!options || running || now < next || !hub.profile().ai.openrouter) return
    next = now + 30 * 60_000
    running = refreshModels({ process: db.entry }, options.send, now)
      .then((result) => {
        if ('catalog' in result) next = result.catalog.fetchedAt + catalogEvery
        else if (result.status !== 'outrun')
          logEvent('warn', 'agents.models_kept', { code: result.status })
      })
      .catch((error: unknown) => logError('agents.models_failed', error))
      .finally(() => {
        running = undefined
      })
  }
  refresh()
  const timer = options && setInterval(refresh, options.interval ?? 60_000)
  timer?.unref()
  return {
    refresh,
    async close() {
      clearInterval(timer)
      await running
    },
  }
}
