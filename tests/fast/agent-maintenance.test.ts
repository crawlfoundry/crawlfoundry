import assert from 'node:assert/strict'
import { test } from 'node:test'
import { maintenancePass } from '@crawlfoundry/core/agent-loop'

// Results of implemented tasks are read by the web server, see impact.test.ts.
await test('maintenance restores deferred tasks and cleans up only when asked', async () => {
  const calls: [string, number][] = []
  const run = (retention: boolean) =>
    maintenancePass({
      clock: () => 5,
      retention,
      store: {
        restoreDeferred(at) {
          calls.push(['restore', at])
          return Promise.resolve(2)
        },
        maintain(at) {
          calls.push(['maintain', at])
          return Promise.resolve()
        },
      },
    })
  assert.deepEqual(await run(false), { restored: 2 })
  assert.deepEqual(calls, [['restore', 5]])
  await run(true)
  assert.deepEqual(calls.slice(1), [
    ['restore', 5],
    ['maintain', 5],
  ])
})
