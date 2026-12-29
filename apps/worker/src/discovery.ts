import { discoveryRunner, type RunnerDeps } from '@crawlfoundry/core'
import { installationMeter, type ProviderHub } from '@crawlfoundry/core/provider-settings'
import type { AutocompleteConfig } from '@crawlfoundry/core/providers'
import { discoveryQueue, keywordDiscovery, type Database } from '@crawlfoundry/database'
import { logged, workJobs } from './job.ts'
import { backgroundStarted } from '@crawlfoundry/core/log'

export type ResearchOptions = {
  collectOnly?: boolean
  // The suggestion source of the installation files, used only while none is saved.
  suggestions?: AutocompleteConfig | undefined
  // Suggestion source and recorded transports of a test.
  test?: { autocomplete?: AutocompleteConfig | undefined; send?: RunnerDeps['send'] } | undefined
}
// The one start of keyword research, for every kind of market service and for
// the local system. The provider view decides which tasks can be answered. A
// task without its provider ends without a request and costs nothing.
export function researchWorker(db: Database, hub: ProviderHub, options: ResearchOptions = {}) {
  return discoveryWorker(
    db,
    {
      collectOnly: options.collectOnly === true,
      profile: hub.profile,
      former: hub.former,
      supplier: hub.supplier,
      autocomplete: () => options.test?.autocomplete ?? hub.suggestions(options.suggestions),
      meter: installationMeter(db),
      send: options.test?.send,
    },
    { refresh: hub.refresh },
  )
}

// Keyword discovery tasks in the worker. A queue message wakes the worker for
// one task. The claim in the database decides what runs: at most two tasks
// per organization and a bounded number per provider lane, fair across
// organizations. A periodic pass picks up tasks whose wake-up was spent while
// there was no room, takes over expired leases and sweeps old quotes.
async function discoveryWorker(
  db: Database,
  deps: RunnerDeps,
  // refresh loads the provider settings before the first task and then keeps them
  // current, so saved keys apply without a restart.
  options: { refresh: () => Promise<unknown>; slots?: number; every?: number },
) {
  const runner = discoveryRunner(db, deps)
  const slots = options.slots ?? 4
  const running = new Set<Promise<void>>()
  let stopped = false
  let loaded = false
  const start = (wanted: string | null) => {
    if (stopped || !loaded || running.size >= slots) return false
    const work: Promise<void> = runner
      .step(wanted)
      .then((found) => {
        // A finished task frees room: the next due task follows at once.
        if (found) start(null)
      })
      .catch(logged('discovery.step_failed'))
      .finally(() => running.delete(work))
    running.add(work)
    return true
  }
  await workJobs(
    db,
    discoveryQueue,
    { batchSize: 1, pollingIntervalSeconds: 1, burstWhenBatchFull: true },
    async (entry) => {
      const job = keywordDiscovery.Delivery.parse(entry.data)
      if (entry.id !== job.id) throw new Error('Unexpected discovery delivery identity')
      // A key saved a moment ago already serves the first order bought with it.
      if (loaded) await options.refresh().catch(logged('discovery.refresh_failed'))
      start(job.id)
    },
  )
  let pass: Promise<void> | undefined
  let ticks = 0
  const tick = () => {
    pass ??= (async () => {
      backgroundStarted('discovery')
      await options.refresh()
      loaded = true
      if (stopped) return
      if (ticks++ % 12 === 0) await runner.sweep()
      // Fill the free slots. A step without a due task ends at once.
      for (let free = slots - running.size; free > 0; free--) start(null)
    })()
      .catch(logged('discovery.pass_failed'))
      .finally(() => {
        pass = undefined
      })
  }
  const timer = setInterval(tick, options.every ?? 5000)
  tick()
  return async () => {
    stopped = true
    clearInterval(timer)
    await db.queue.offWork(discoveryQueue)
    await pass
    await Promise.all(running)
  }
}
