import { priceReply } from '../dataforseo-rates.ts'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KeywordDelivery, type KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import type { Results } from '@crawlfoundry/contracts/keywords'
import { keywordOrderService } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { rankingService } from '@crawlfoundry/core/rankings'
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
    dailyBudgetCents: 9,
    eurPerUsd: '0.95',
    login: 'test@example.org',
    password: 'only-a-test',
    keywords: true,
  })
  const requests: string[] = []
  let interim: number | undefined
  let short = false
  let settle = false
  // Google ends its list after this many organic results.
  let ended: number | null = null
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
    let raw = await serp.simulate(req)
    if (interim && req.method === 'GET') {
      const queued = JSON.parse(raw) as { tasks: [Record<string, unknown>] }
      const cost = 0.0006
      return JSON.stringify({
        ...queued,
        cost,
        tasks: [{ ...queued.tasks[0], cost, status_code: interim, result: null, result_count: 0 }],
      })
    }
    if (ended !== null && req.method === 'GET') {
      const stored = JSON.parse(raw) as {
        tasks: [{ result: [{ items_count: number; pages_count: number; items: unknown[] }] }]
      }
      const page = stored.tasks[0].result[0]
      page.pages_count = Math.ceil(ended / 10)
      page.items_count = ended
      page.items = Array.from({ length: ended }, (_, index) => ({
        page: Math.floor(index / 10) + 1,
        type: 'organic',
        rank_group: index + 1,
        rank_absolute: index + 1,
        domain: 'pages.example',
        url: 'https://pages.example/items/' + String(index + 1),
      }))
      raw = JSON.stringify(stored)
    }
    // DataForSEO bills ten pages on the POST and settles the pages it crawled on the GET.
    if (settle)
      return raw.replaceAll('"cost":0.01', req.method === 'GET' ? '"cost":0.0015' : '"cost":0.00465')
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
    // A batch POST bills each task once: the total is their sum.
    const priced = JSON.parse(raw.replaceAll('"cost":0.01', '"cost":0.0006')) as {
      cost: number
      tasks: unknown[]
    }
    if (req.method === 'POST') priced.cost = Number((0.0006 * priced.tasks.length).toFixed(6))
    return JSON.stringify(priced)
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
  assert.equal(q.availability?.availableCents, 9)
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
  // One page for the measurement and one for the protection.
  assert.equal(r.externalUsd, '0.0012')
  assert.equal(r.availability?.availableCents, 7)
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
  assert.equal(next.externalUsd, '0.0012')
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
  // A finished result with the lower settled cost of the crawled pages completes the order.
  tariff = priceReply()
  settle = true
  const deepInput = {
    targets: await add(['Tiefe Suche']),
    kind: 'serp',
    depth: 100,
    fresh: true,
  } as const
  const previous = keywordOrderService(site.db, { ...source.rates, serp100: '0.00465' })
  const prior = await previous.quote(owner, a, deepInput)
  assert.equal(prior.externalUsd, '0.00525')
  await assert.rejects(service.admit(owner, a, randomUUID(), confirmation(prior)), { code: 'conflict' })
  const deep = await service.quote(owner, a, deepInput)
  assert.equal(deep.maximumCents, 0)
  assert.equal(deep.externalUsd, '0.0066')
  // The balance pays nothing, the operator's provider cost stays visible before buying.
  const measure = await rankingService(site.db, source.rates).measureQuotes(owner, a, {
    selection: { ids: deep.items.map((item) => item.id) },
    depth: 100,
  })
  assert.equal(measure.maximumCents, 0)
  assert.deepEqual(measure.operatorCost, {
    usd: measure.quotes[0]?.externalUsd,
    cents: measure.quotes[0]?.availability?.budget?.maximumCents,
  })
  assert.ok(Number(measure.operatorCost?.usd) > 0 && Number(measure.operatorCost?.cents) >= 1)
  const preview = await rankingService(site.db, source.rates).measurePrice(owner, a, {
    count: deep.items.length,
    depth: 100,
  })
  assert.deepEqual(
    [preview.channel, preview.maximumCents, preview.operatorCost],
    ['selfhost', 0, measure.operatorCost],
  )
  // The own account pays: dollars with the rate of the reservation, no balance.
  assert.equal(preview.offer?.blocked, null)
  assert.ok(Number(preview.offer?.eurPerUsd) > 0)
  assert.equal(
    preview.offer?.lines.reduce((sum, line) => sum + Number(line.externalUsd), 0).toFixed(6),
    Number(measure.operatorCost?.usd).toFixed(6),
  )
  await service.admit(owner, a, randomUUID(), confirmation(deep))
  await run(deep)
  for (interim of [20100, 40601, 40602]) {
    await db.query('UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1', [deep.id])
    assert.equal(await run(deep), 'waiting')
    const row = await db.query<{ ceiling: string }>(
      "SELECT receipt#>>'{tickets,0,costUsd}' AS ceiling FROM jobs.keyword_order WHERE id=$1",
      [deep.id],
    )
    assert.equal(row.rows[0]?.ceiling, '0.00465')
  }
  interim = undefined
  await db.query('UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1', [deep.id])
  await run(deep)
  // The settled amount of the crawled pages is the actual cost.
  assert.partialDeepStrictEqual(await history(deep), {
    state: 'completed',
    chargedCents: 0,
    actualUsd: '0.0015',
  })
  // The live case: Google ends after 27 results on three pages, DataForSEO crawls and settles
  // three pages. The check counts to 100 and a keyword without a hit is not found.
  const deliver = async (phrase: string) => {
    const order = await service.quote(owner, a, {
      targets: await add([phrase]),
      kind: 'serp',
      depth: 100,
      fresh: true,
    })
    await service.admit(owner, a, randomUUID(), confirmation(order))
    await run(order)
    await db.query('UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1', [order.id])
    await run(order)
    const { rows } = await db.query<{ depth: number; position: number | null; value: Results }>(
      'SELECT depth,"position",value FROM data.keyword_reading WHERE order_id=$1',
      [order.id],
    )
    return { order: await history(order), reading: rows[0] }
  }
  short = false
  ended = 27
  const end = await deliver('Kurze Liste')
  assert.partialDeepStrictEqual(end.order, { state: 'completed', chargedCents: 0, actualUsd: '0.0015' })
  assert.deepEqual(
    [
      end.reading?.depth,
      end.reading?.position,
      end.reading?.value.ended,
      end.reading?.value.results.length,
    ],
    [100, null, true, 27],
  )
  const point = await db.query<{ depth: number }>(
    'SELECT depth FROM data.rank_point WHERE keyword_id=(SELECT keyword_id FROM data.keyword_reading WHERE order_id=$1)',
    [end.order?.id],
  )
  assert.deepEqual(point.rows, [{ depth: 100 }])
  // Without the lower settled amount the same list proves only its 27 positions.
  settle = false
  const echo = await deliver('Kurze Liste ohne Beleg')
  assert.partialDeepStrictEqual(echo.order, { state: 'partial' })
  assert.deepEqual([echo.reading?.depth, echo.reading?.value.ended], [27, undefined])
  ended = null
  const pair = ['POST', 'GET']
  assert.deepEqual(serp.calls, [...pair, ...pair, 'POST', 'GET', 'GET', 'GET', 'GET', ...pair, ...pair])
  // One check reads every open result of a batch instead of five per minute.
  const many = await service.quote(owner, a, {
    targets: await add(Array.from({ length: 12 }, (_, i) => 'Viele Treffer ' + String(i + 1))),
    kind: 'serp',
    depth: 10,
    fresh: true,
  })
  const before = serp.calls.length
  await service.admit(owner, a, randomUUID(), confirmation(many))
  await run(many)
  await db.query('UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1', [many.id])
  await run(many)
  assert.equal(serp.calls.slice(before).filter((call) => call === 'GET').length, 12)
  assert.partialDeepStrictEqual(await history(many), { state: 'completed' })
  assert.doesNotMatch(
    JSON.stringify((await db.query('SELECT plan,receipt FROM jobs.keyword_order')).rows),
    /only-a-test|test@example|Basic /,
  )
  assert.deepEqual(await wallet(), initial)
  assert.equal((await db.query("SELECT FROM billing.ledger_event WHERE source='keyword'")).rowCount, 0)
})
