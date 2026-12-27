// Only a purchase that left keeps a stopping service waiting.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Database } from '@crawlfoundry/database'
import { finishPurchases, purchasing, untilStop, waitForCleanup } from '@crawlfoundry/core/purchase-stop'

const service = () => ({}) as Database

await test('a stalled cleanup is bounded and an early failure is reported', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = Promise.withResolvers<void>()
  const closing = waitForCleanup(pending.promise)
  t.mock.timers.tick(5000)
  await closing
  await assert.rejects(waitForCleanup(Promise.reject(new Error('Closing failed'))), /Closing failed/)
})

await test('a stopping service waits until a sent purchase is stored', async () => {
  const db = service()
  const answer = Promise.withResolvers<void>()
  const steps: string[] = []
  const order = purchasing(db, async ({ leave }) => {
    assert.equal(leave(), true)
    await answer.promise
    steps.push('stored')
  })
  const stopped = finishPurchases(db).then(() => steps.push('stopped'))
  await new Promise(setImmediate)
  assert.deepEqual(steps, [])
  answer.resolve()
  await Promise.all([order, stopped])
  assert.deepEqual(steps, ['stored', 'stopped'])
})

await test('an order that is still being checked is free at once and never leaves', async () => {
  const db = service()
  const check = Promise.withResolvers<string>()
  const order = purchasing(db, async ({ stop, leave }) => [
    await untilStop(check.promise, stop, 'free'),
    leave(),
  ])
  await finishPurchases(db)
  assert.deepEqual(await order, ['free', false])
  assert.equal(await purchasing(db, ({ leave }) => Promise.resolve(leave())), false)
})

await test('a failed purchase does not hold the service, and services do not wait for each other', async () => {
  const [one, other] = [service(), service()]
  const open = Promise.withResolvers<void>()
  const waiting = purchasing(other, async ({ leave }) => {
    leave()
    await open.promise
  })
  const failed = purchasing(one, ({ leave }) => {
    leave()
    return Promise.reject(new Error('Lost answer'))
  })
  await assert.rejects(failed, /Lost answer/)
  await finishPurchases(one)
  open.resolve()
  await waiting
})
