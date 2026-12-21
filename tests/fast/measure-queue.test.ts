import assert from 'node:assert/strict'
import { test } from 'node:test'
import { queueDashboard } from '../../tools/stats.ts'

await test('queue dashboard keeps all reads and reports the pending subset separately', () => {
  const idle = Array.from({ length: 38 }, () => ({ ms: 10, held: 0 }))
  const result = queueDashboard([...idle, { ms: 120, held: 2 }, { ms: 350, held: 1 }])
  assert.deepEqual(result.dashboardMs, { n: 40, p50: 10, p95: 10, p99: 350, max: 350 })
  assert.deepEqual(result.dashboardPendingMs, { n: 2, p50: 120, p95: 350, p99: 350, max: 350 })
  assert.equal(queueDashboard(idle).dashboardPendingMs, null)
})
