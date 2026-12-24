// A slow Live answer is paid for. It must be stored, and never be bought a second time.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { resumeKeywordOrders } from '@crawlfoundry/core/worker'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { priceReply } from '../dataforseo-rates.ts'
import { metrics } from '../keyword-supplier.ts'
import { liveSupplier } from '../live-supplier.ts'
import { setup, type TestSystem } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { order, orderKeyword, retry, row, supplier } from './market-dispatch-fixture.ts'

function profile(s: TestSystem) {
  const base = marketSupplier(s, s.fixture.a)
  assert.ok(base.dataforseo)
  // The pace of the account checks is kept per login.
  const login = randomUUID() + '@example.org'
  return { ...base, dataforseo: { ...base.dataforseo, login, keywords: true } }
}
async function keywordRun(t: TestContext, s: TestSystem, seconds: number) {
  const config = profile(s)
  const source = keywordSource(config)
  assert.ok(source)
  await orderKeyword(s, config, 'rosen')
  const worker = await s.worker()
  const { purchases } = liveSupplier(t, (request) => {
    if (request.method === 'GET') return { after: 1000, body: priceReply() }
    // The supplier does not list the purchase yet.
    if (request.url.endsWith('/id_list')) return { after: 1000, body: '{}' }
    return { after: seconds * 1000, body: metrics(request, { cost: 0.01212 }) }
  })
  try {
    for (let i = 0; i < 2; i++) {
      await retry(s)
      await resumeKeywordOrders(worker, source)
    }
  } finally {
    await worker.close()
  }
  const { rows } = await s.admin.query(
    `SELECT state,delivered,receipt->>'costUsd' AS cost FROM jobs.keyword_order WHERE accepted_at IS NOT NULL`,
  )
  return { orders: rows, bought: purchases().length }
}

await test('keyword metrics that take 12 seconds are stored and billed once', async (t) => {
  await using s = await setup()
  assert.deepEqual(await keywordRun(t, s, 12), {
    orders: [{ state: 'completed', delivered: 1, cost: '0.01212' }],
    bought: 1,
  })
})

await test('an answer after the limit is looked up by its order and never bought again', async (t) => {
  await using s = await setup()
  const { orders, bought } = await keywordRun(t, s, 36)
  assert.partialDeepStrictEqual(orders, [{ state: 'acceptance_unknown', cost: null }])
  assert.equal(bought, 1)
})

await test('a domain report that takes 12 seconds is stored', async (t) => {
  await using s = await setup()
  const config = profile(s)
  const id = await order(s, config, 'shop.example')
  const worker = await s.worker()
  try {
    const { send } = supplier()
    const { purchases } = liveSupplier(t, async (request) => ({
      after: request.method === 'GET' ? 1000 : 12000,
      body: await send(request),
    }))
    const market = marketProcessor(worker, new AbortController().signal, { config })
    await market.processOrder(id)
    assert.partialDeepStrictEqual(await row(s, id), { state: 'complete', failure: null })
    await retry(s)
    await market.tick()
    assert.equal(purchases().length, 1)
  } finally {
    await worker.close()
  }
})
