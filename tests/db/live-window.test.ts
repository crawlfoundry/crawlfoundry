// The wait for the account check never shortens the purchase.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { resumeKeywordOrders } from '@crawlfoundry/core/worker'
import { accountPace } from '../../packages/core/src/providers/dataforseo-client.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { metrics } from '../keyword-supplier.ts'
import { liveSupplier } from '../live-supplier.ts'
import { setup } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { limited, orderKeyword, retry } from './market-dispatch-fixture.ts'

await test('keyword metrics are stored after a long wait for the account check', async (t) => {
  await using s = await setup()
  const base = marketSupplier(s, s.fixture.a)
  assert.ok(base.dataforseo)
  const login = randomUUID() + '@example.org'
  const config = { ...base, dataforseo: { ...base.dataforseo, login, keywords: true } }
  const source = keywordSource(config)
  assert.ok(source)
  await orderKeyword(s, config, 'rosen')
  const worker = await s.worker()
  try {
    // Two throttled checks use 33 of the 45 seconds.
    let checks = 0
    const { pass, purchases } = liveSupplier(t, (request) =>
      request.method === 'GET'
        ? { after: 1000, body: checks++ < 2 ? limited : priceReply() }
        : { after: 30000, body: metrics(request, { cost: 0.01212 }) },
    )
    t.mock.method(accountPace, 'sleep', (ms: number) => {
      pass(ms)
      return Promise.resolve()
    })
    await retry(s)
    await resumeKeywordOrders(worker, source)
    const { rows } = await s.admin.query(
      'SELECT state,delivered FROM jobs.keyword_order WHERE accepted_at IS NOT NULL',
    )
    assert.deepEqual(rows, [{ state: 'completed', delivered: 1 }])
    assert.equal(purchases().length, 1)
  } finally {
    await worker.close()
  }
})
