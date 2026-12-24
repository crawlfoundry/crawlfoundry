import { modelTests } from '@crawlfoundry/core/agent-model-catalog-tests'
import { logError } from '@crawlfoundry/core/log'
import type { ProviderHub } from '@crawlfoundry/core/provider-settings'
import type { Database } from '@crawlfoundry/database'

type Transport = Parameters<typeof modelTests>[2]
export type ModelOptions = { send: Transport; chat?: Transport; interval?: number }
const offline: Transport = () => Promise.reject(new Error('No model list'))

// Runs a model test the operator confirmed and keeps the model list current.
// Two servers may run it at once: the database hands every order out once.
export function modelService(db: Database, hub: ProviderHub, options?: ModelOptions) {
  const tests = modelTests(db, hub, options?.send ?? offline, options)
  if (!options) return { tests, close: () => Promise.resolve() }
  let running: Promise<void> | undefined
  const timer = setInterval(() => {
    running ??= tests
      .run()
      .catch((error: unknown) => logError('agents.models_failed', error))
      .finally(() => {
        running = undefined
      })
  }, options.interval ?? 5000)
  timer.unref()
  return {
    tests,
    async close() {
      clearInterval(timer)
      await running
    },
  }
}
