// The service stops while an order for search volume is checked or on its way.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { finishPurchases } from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { setup } from '../setup.ts'
import { account, fresh, opened, order, row, run, supplier, towns } from './local-volume-fixture.ts'

await test('stopped during the free check: nothing leaves and the order waits', async () => {
  await using t = await setup()
  await towns(t)
  await using open = await opened(t)
  const { worker } = open
  const config = account(t)
  const id = await order(t, config, [fresh()])
  const stop = new AbortController()
  const { sent, send } = supplier()
  const checking = Promise.withResolvers<void>()
  const held: Transport = async (request) => {
    checking.resolve()
    await new Promise((done) => stop.signal.addEventListener('abort', done, { once: true }))
    return send(request)
  }
  const work = run(worker, config, held, stop.signal).processOrder(id)
  await checking.promise
  stop.abort()
  await finishPurchases(worker)
  await work
  assert.equal(sent.length, 0)
  const end = await row(t, id)
  assert.deepEqual([end?.state, end?.sent], ['queued', false])
})

await test('stopped after sending: the answer is stored before the database closes', async () => {
  await using t = await setup()
  await towns(t)
  await using open = await opened(t)
  const { worker } = open
  const config = account(t)
  const id = await order(t, config, [fresh()])
  const [leaving, answer] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const { sent, send } = supplier(async (request, played) => {
    leaving.resolve()
    await answer.promise
    return played(request)
  })
  const work = run(worker, config, send).processOrder(id)
  await leaving.promise
  const finished = finishPurchases(worker)
  answer.resolve()
  await finished
  await work
  assert.equal(sent.length, 1)
  assert.equal((await row(t, id))?.state, 'complete')
})
