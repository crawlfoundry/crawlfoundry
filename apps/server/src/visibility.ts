import { visibilityService } from '@crawlfoundry/core'
import type { LocalVisibility } from '@crawlfoundry/core/providers'
import type { Database } from '@crawlfoundry/database'

// Only the application process can reach the operator's loopback model.
export function visibilityJobs(db: Database, config?: LocalVisibility) {
  const service = visibilityService(db, config)
  const halt = new AbortController()
  let running: Promise<void> | undefined
  const timer = config
    ? setInterval(() => {
        running ??= service
          .runDue(halt.signal)
          .catch(() => console.error('Local visibility check failed'))
          .finally(() => {
            running = undefined
          })
      }, 5000)
    : undefined
  return {
    ...service,
    async close() {
      halt.abort()
      clearInterval(timer)
      await running
    },
  }
}
