import {
  discoveryRunner,
  keywordDiscoveryService,
  type DiscoveryDeps,
  type RunnerDeps,
} from '@crawlfoundry/core'
import type { Database } from '@crawlfoundry/database'

// Keyword discovery in the app process: the service for the routes and a
// runner that works through queued tasks. One task at a time per process.
export function discoveryJobs(db: Database, deps: RunnerDeps, interval = 1500) {
  const service = keywordDiscoveryService(db, deps satisfies DiscoveryDeps)
  const runner = discoveryRunner(db, deps)
  let busy: Promise<void> | undefined
  let stopped = false
  let ticks = 0
  async function drain() {
    // Up to 20 tasks per tick keep a burst short without starving other timers.
    for (let i = 0; i < 20 && !stopped; i++) if (!(await runner.step())) break
    if (++ticks % 2400 === 0) await runner.prune()
  }
  const timer = setInterval(() => {
    busy ??= drain()
      .catch(() => console.error('Keyword discovery task failed'))
      .finally(() => {
        busy = undefined
      })
  }, interval)
  return {
    service,
    async close() {
      stopped = true
      clearInterval(timer)
      await busy
    },
  }
}
