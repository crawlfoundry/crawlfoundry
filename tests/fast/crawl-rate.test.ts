import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  crawlConnections,
  externalLinkRate,
  hostConnections,
  hostRate,
} from '@crawlfoundry/contracts/fetch'
import { hostPool } from '@crawlfoundry/worker/gateway'

await test('operators choose start rate, ceiling and connections within bounds', () => {
  assert.deepEqual(hostRate(), { start: 3, ceiling: 5 })
  assert.deepEqual(hostRate('3', '8'), { start: 3, ceiling: 8 })
  assert.deepEqual(hostRate('6', '4'), { start: 6, ceiling: 6 })
  assert.deepEqual(hostRate('0', '11'), { start: 3, ceiling: 5 })
  assert.deepEqual(hostRate('2.5', 'x'), { start: 3, ceiling: 5 })
  assert.equal(hostConnections('6'), 6)
  assert.equal(hostConnections('7'), crawlConnections.standard)
})

await test('fast answers raise the rate to its ceiling, a slow one returns it to the start', () => {
  const pool = hostPool(true, 6, { start: 3, ceiling: 8 })
  assert.equal(pool.rate, 3)
  for (let i = 0; i < 9; i++) pool.answered(300)
  assert.equal(pool.rate, 3)
  pool.answered(300)
  assert.equal(pool.rate, 4)
  for (let i = 0; i < 100; i++) pool.answered(300)
  assert.equal(pool.rate, 8)
  // Rising response time: slower than two seconds and twice the usual time.
  pool.answered(2500)
  assert.equal(pool.rate, 3)
  // Answers near one second never raise the rate.
  for (let i = 0; i < 30; i++) pool.answered(1200)
  assert.equal(pool.rate, 3)
})

await test('a 429 halves rate and pool, a crawl delay stops the rise', () => {
  const pool = hostPool(true, 6, { start: 4, ceiling: 8 })
  for (let i = 0; i < 40; i++) pool.answered(200)
  assert.equal(pool.rate, 8)
  assert.ok(pool.throttled(1000) >= 1000)
  assert.equal(pool.rate, 4)
  assert.equal(pool.capacity, 3)
  // Below the full pool the rate stays until connections are restored.
  for (let i = 0; i < 10; i++) pool.answered(200)
  assert.equal(pool.rate, 4)
  const spaced = hostPool(true, 6, { start: 3, ceiling: 8 })
  spaced.space(10_000)
  for (let i = 0; i < 50; i++) spaced.answered(100)
  assert.equal(spaced.rate, 3)
  // One request at a time under a robots spacing, the first one at once.
  assert.equal(spaced.due(), 0)
})

await test('a lab gateway and the former call keep their fixed pace', () => {
  const lab = hostPool(false, 6, { start: 3, ceiling: 8 })
  for (let i = 0; i < 50; i++) lab.answered(10)
  assert.equal(lab.rate, 3)
  assert.equal(lab.capacity, 1)
  const fixed = hostPool(true, 3)
  for (let i = 0; i < 50; i++) fixed.answered(10)
  assert.equal(fixed.rate, 3)
})

await test('an external link host starts at one request per second and rises only while it stays fast', async () => {
  const pool = hostPool(true, 1, { start: 1, ceiling: externalLinkRate })
  assert.equal(pool.rate, 1)
  // One request at a time.
  const signal = AbortSignal.timeout(5000)
  await pool.token(signal)
  assert.ok(pool.due() > 500)
  for (let i = 0; i < 10; i++) pool.answered(400)
  assert.equal(pool.rate, 2)
  for (let i = 0; i < 100; i++) pool.answered(400)
  assert.equal(pool.rate, externalLinkRate)
  // A server error or a request without an answer returns it to one.
  pool.answered(300, true)
  assert.equal(pool.rate, 1)
  for (let i = 0; i < 20; i++) pool.answered(300)
  pool.slowed()
  assert.equal(pool.rate, 1)
})
