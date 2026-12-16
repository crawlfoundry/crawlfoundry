import { priceReply } from '../dataforseo-rates.ts'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KeywordDelivery, type KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { keywordOrderService } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { exampleRates, orderFixture, confirmation } from '../keyword-orders.ts'
import { metrics, rankings } from '../keyword-supplier.ts'

await test('direct keyword prices bind a customer and grant, one Labs purchase and a standard SERP post with a free poll', async () => {
  await using t = await orderFixture(exampleRates({ channel: 'selfhost' }))
  const { site, db, add } = t
  const { owner, org, a, b, customerA } = site.fixture
  const wallet = async () =>
    (
      await db.query<{ balance: number; reserved: number }>(
        'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows
  const initial = await wallet()
  const config = productionSupplier.parse({
    provider: 'dataforseo',
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    validUntil: Date.now() + 3600000,
    priceVersion: 1,
    dailyBudgetCents: 5,
    eurPerUsd: '0.95',
    login: 'test@example.org',
    password: 'only-a-test',
    keywords: true,
  })
  const requests: string[] = []
  let short = false
  let tariff = priceReply()
  const serp = rankings()
  const source = keywordSource(config, async (req) => {
    assert.equal(
      req.headers?.authorization,
      'Basic ' + Buffer.from('test@example.org:only-a-test').toString('base64'),
    )
    const path = new URL(req.url).pathname
    if (path.endsWith('/appendix/user_data')) return tariff
    requests.push(path)
    if (path.endsWith('keyword_overview/live')) return metrics(req, { cost: 0.01212 })
    const raw = await serp.simulate(req)
    if (short && req.method === 'GET') {
      const stored = JSON.parse(raw) as {
        tasks: [{ result: [{ items_count: number; pages_count: number; items: unknown[] }] }]
      }
      const page = stored.tasks[0].result[0]
      page.pages_count = 1
      page.items_count = 8
      page.items = Array.from({ length: 8 }, (_, index) => ({
        page: 1,
        type: 'organic',
        rank_group: index + 1,
        rank_absolute: index + 2,
        domain: 'pages.example',
        url: 'https://pages.example/items/' + String(index + 1),
      }))
      return JSON.stringify(stored).replaceAll('"cost":0.01', '"cost":0.0006')
    }
    return raw.replaceAll('"cost":0.01', '"cost":0.0006')
  })
  assert.ok(source)
  const service = keywordOrderService(site.db, source.rates)
  const worker = await t.worker()
  const run = async (q: KeywordQuote) =>
    processKeywordOrder(
      worker,
      KeywordDelivery.parse({ v: 1, id: q.id, organizationId: org, workspaceId: a }),
      source,
    )
  const history = async (q: KeywordQuote) =>
    (await service.list(owner, a)).orders.find((o) => o.id === q.id)
  const targets = await add(['Blume'])
  const input = { kind: 'metrics', depth: null, targets, fresh: false } as const
  assert.equal((await service.list(owner, b)).enabled, false)
  const q = await service.quote(owner, a, input)
  assert.equal(q.externalUsd, '0.01212')
  assert.equal(q.maximumCents, 0)
  assert.equal(q.availability?.availableCents, 5)
  assert.deepEqual(q.availability?.budget, { maximumCents: 2, eurPerUsd: '0.95' })
  const changed = keywordOrderService(site.db, {
    ...source.rates,
    direct: { ...source.rates.direct!, customerId: randomUUID() },
  })
  await assert.rejects(changed.admit(owner, a, randomUUID(), confirmation(q)), { code: 'conflict' })
  assert.deepEqual(requests, [])
  await service.admit(owner, a, randomUUID(), confirmation(q))
  await run(q)
  await run(q)
  assert.partialDeepStrictEqual(await history(q), {
    state: 'completed',
    actualUsd: '0.01212',
    budget: { maximumCents: 2, usedCents: 2, eurPerUsd: '0.95' },
    chargedCents: 0,
  })
  assert.deepEqual(requests, ['/v3/dataforseo_labs/google/keyword_overview/live'])
  const r = await service.quote(owner, a, {
    targets: await add(['Rank']),
    kind: 'serp',
    depth: 10,
    fresh: true,
  })
  assert.equal(r.externalUsd, '0.0006')
  assert.equal(r.availability?.availableCents, 3)
  await service.admit(owner, a, randomUUID(), confirmation(r))
  await run(r)
  await db.query('UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1', [r.id])
  await run(r)
  assert.partialDeepStrictEqual(await history(r), {
    state: 'completed',
    actualUsd: '0.0006',
    chargedCents: 0,
  })
  assert.deepEqual(serp.calls, ['POST', 'GET'])
  short = true
  const targetsShort = await add(['Kürzere Seite'])
  const target = { targets: targetsShort, kind: 'serp', depth: 10, fresh: true } as const
  const smaller = await service.quote(owner, a, target)
  await service.admit(owner, a, randomUUID(), confirmation(smaller))
  await run(smaller)
  await db.query('UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1', [smaller.id])
  await run(smaller)
  assert.partialDeepStrictEqual(await history(smaller), {
    state: 'partial',
    actualUsd: '0.0006',
    chargedCents: 0,
  })
  assert.deepEqual(
    (await db.query('SELECT depth,position FROM data.keyword_reading WHERE order_id=$1', [smaller.id]))
      .rows,
    [{ depth: 8, position: null }],
  )
  const [term] = targetsShort
  assert.ok(term)
  const next = await service.quote(owner, a, {
    ...target,
    fresh: false,
    targets: [{ ...term, version: 1 }],
  })
  assert.equal(next.externalUsd, '0.0006')
  // An altered tariff must not be used, even after consent at the original rate.
  tariff = priceReply().replace('0.0006', '0.0007')
  await service.admit(owner, a, randomUUID(), confirmation(next))
  await run(next)
  assert.partialDeepStrictEqual(await history(next), {
    state: 'blocked',
    actualUsd: '0',
    budget: { maximumCents: 1, usedCents: 0, eurPerUsd: '0.95' },
  })
  assert.deepEqual(serp.calls, ['POST', 'GET', 'POST', 'GET'])
  assert.doesNotMatch(
    JSON.stringify((await db.query('SELECT plan,receipt FROM jobs.keyword_order')).rows),
    /only-a-test|test@example|Basic /,
  )
  assert.deepEqual(await wallet(), initial)
  assert.equal((await db.query("SELECT FROM billing.ledger_event WHERE source='keyword'")).rowCount, 0)
})
