// What people see in the app who pay from their balance at Crawl Foundry: euros, never what
// the supplier charges us. The own account of an installation still shows its dollars.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { AreaQuote, AreaScheduleResult } from '@crawlfoundry/contracts/documents'
import {
  DiscoveryOrder,
  DiscoveryPrice,
  DiscoveryQuote,
  DiscoveryReceipt,
  RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { KeywordOrder, KeywordOrders, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { MarketOrder, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { MarketSeries } from '@crawlfoundry/contracts/market-series'
import { OrderPage } from '@crawlfoundry/contracts/orders'
import { MeasurePrice, MeasureQuotes } from '@crawlfoundry/contracts/rankings'
import { z } from 'zod'
import { SpendingReport } from '@crawlfoundry/contracts/spending-report'
import { readFunds } from '@crawlfoundry/database'
import { connectShop, base } from '../connect-shop.ts'
import { buying, selfHosted } from '../purchases.ts'
import { monthlyBill } from './connect-linked-fixture.ts'

type Shop = Pick<Awaited<ReturnType<typeof buying>>, 'server'>
// Every amount in dollars an answer names. The rate of Connect is a price of its own.
function dollars(value: unknown, at = ''): string[] {
  if (value === 'USD') return [at]
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, inner]) =>
    /usd$/i.test(key) && key !== 'eurPerUsd' && typeof inner === 'string' && /[1-9]/.test(inner)
      ? [`${at}.${key}`]
      : dollars(inner, `${at}.${key}`),
  )
}
async function desk({ server }: Shop, site: string) {
  const cookie = { cookie: 'owner', origin: server.origin }
  const read = async (
    path: string,
    init: { method?: string; headers?: Record<string, string>; body?: string },
  ) => {
    const response = await server.request('/api/v1' + path, init)
    const text = await response.text()
    assert.ok(response.status === 200 || response.status === 202, `${path} ${text}`)
    return JSON.parse(text) as unknown
  }
  const seen = async () => Dashboard.parse(await read('/dashboard', { headers: cookie }))
  const { identity, sites } = await seen()
  const access = sites.find(({ workspaceId }) => workspaceId === site)?.accessRevision
  const headers = {
    ...cookie,
    ...{
      'content-type': 'application/json',
      'X-Crawl-Session': identity.session,
      'X-Crawl-Access': access ?? assert.fail(),
    },
  }
  const post = async <T>(schema: z.ZodType<T>, path: string, body: object, more = {}) =>
    schema.parse(
      await read(path, {
        ...{ method: 'POST', headers: { ...headers, ...more }, body: JSON.stringify(body) },
      }),
    )
  const at = '/workspaces/' + site
  return {
    post: <T>(schema: z.ZodType<T>, path: string, body: object, more = {}) =>
      post(schema, at + path, body, more),
    spending: async () => {
      const { directory } = await seen()
      const { organizationId, accessRevision } = directory?.organizations[0] ?? assert.fail()
      const more = { 'X-Crawl-Access': accessRevision }
      return post(SpendingReport, `/organizations/${organizationId}/spending`, { zone: 'UTC' }, more)
    },
    get: async <T>(schema: z.ZodType<T>, path: string) =>
      schema.parse(await read(at + path, { headers })),
    order: async (receipt: string) => {
      const { view } = await seen()
      const page = await post(OrderPage, '/dashboard/orders', { view, workspaceId: site, receipt })
      return page.rows[0] ?? assert.fail()
    },
  }
}
const chosen = (ids: string[]) => ({ ids })
const wish = (ids: string[]) => ({
  ...{ kind: 'metrics', depth: null, fresh: true },
  targets: ids.map((id) => ({ id, version: 0 })),
})
const desktop = { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null }
const tomorrow = () => new Date(Date.now() + 864e5).toISOString().slice(0, 10)
const market = () => {
  const day = new Date().toISOString().slice(0, 10)
  return {
    ...{ kind: 'domainSnapshot', domain: 'blumen.example', market: { ...desktop } },
    ...{ from: day, to: day, page: 1 },
  }
}

await test('a purchase through Connect names euros from the price to the receipt', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await connectShop(stack, base)
  const { linked } = t
  const { a, org, owner } = linked.own.fixture
  const app = await desk(t, a)
  const costs: (string | undefined)[] = []
  linked.wire.line = async (_, forward) => {
    const answer = await forward()
    for (const [, cost] of (await answer.clone().text()).matchAll(/"costUsd":("[^"]*")/g))
      costs.push(cost)
    return answer
  }
  const ids = await t.add(['blumen', 'rosen'])

  await suite.test('keyword figures', async () => {
    const quote = await app.post(KeywordQuote, '/keywords/quotes', wish(ids))
    assert.deepEqual([quote.channel, dollars(quote)], ['connect', []])
    assert.ok(quote.maximumCents > 0)
    const { id, priceVersion, maximumCents, externalUsd } = quote
    const consent = { id, priceVersion, maximumCents, externalUsd, confirmed: true }
    const key = { 'Idempotency-Key': id }
    // Another amount than the one that was shown buys nothing.
    await assert.rejects(
      app.post(KeywordOrder, '/keywords/orders', { ...consent, maximumCents: maximumCents + 1 }, key),
      /conflict/,
    )
    const before = await linked.wallet()
    const order = await app.post(KeywordOrder, '/keywords/orders', consent, key)
    assert.partialDeepStrictEqual(order, { channel: 'connect', maximumCents })
    assert.equal(await t.deliver(order.id), 'completed')
    await linked.upkeep()
    const { charged } = await linked.sale(order.id)
    assert.ok(charged)
    assert.deepEqual(await linked.wallet(), { balance: before.balance - charged, reserved: 0 })
    const listed = await app.order(order.id)
    const { orders } = await app.get(KeywordOrders, '/keywords/orders')
    assert.partialDeepStrictEqual(listed.detail, { channel: 'connect', chargedCents: charged })
    assert.deepEqual([orders[0]?.id, orders[0]?.chargedCents], [order.id, charged])
    assert.deepEqual([dollars(order), dollars(listed), dollars(orders)], [[], [], []])
  })
  await suite.test('positions', async () => {
    const request = { selection: chosen(ids), depth: 10 }
    const price = await app.post(MeasurePrice, '/rankings/measure/price', request)
    const offer = await app.post(MeasureQuotes, '/rankings/measure/quotes', request)
    assert.deepEqual([price.channel, offer.quotes[0]?.channel], ['connect', 'connect'])
    assert.ok(price.maximumCents > 0)
    assert.deepEqual(price.maximumCents, offer.maximumCents)
    assert.deepEqual([dollars(price), dollars(offer)], [[], []])
    // The same for keywords that are not saved yet.
    const fresh = await app.post(MeasurePrice, '/rankings/measure/price', { count: 3, depth: 10 })
    assert.equal(
      fresh.offer?.lines.reduce((sum, line) => sum + (line.cents ?? 0), 0),
      fresh.maximumCents,
    )
    assert.deepEqual([fresh.offer?.eurPerUsd, dollars(fresh)], [null, []])
  })
  await suite.test('a domain, once and as a series', async () => {
    const selection = market()
    const quote = await app.post(MarketQuote, '/documents/quote-market', { selection, refresh: true })
    assert.equal(quote.payer, 'connect')
    assert.deepEqual([quote.pricing, dollars(quote)], [undefined, []])
    const { id, priceVersion, maximumCents } = quote
    const consent = { id, priceVersion, maximumCents, confirmed: true }
    const order = await app.post(MarketOrder, '/documents/buy-market', consent)
    await t.deliverList(order.id)
    await linked.upkeep()
    const { charged } = await linked.sale(order.id)
    const listed = await app.order(order.id)
    assert.equal(order.payer, 'connect')
    assert.partialDeepStrictEqual(listed.detail, {
      channel: 'market',
      payer: 'connect',
      chargedCents: charged,
    })
    assert.deepEqual([dollars(order), dollars(listed)], [[], []])

    const request = { selection, cadence: 'weekly', maximumRuns: 2, firstAt: null }
    const series = await app.post(MarketSeries, '/documents/preview-market-series', request)
    assert.equal(series.payer, 'connect')
    assert.deepEqual([series.totalCents, series.totalExternalUsd], [series.maximumCents * 2, null])
    const { version, totalCents, totalExternalUsd } = series
    const started = await app.post(MarketSeries, '/documents/change-market-series', {
      ...{ id: series.id, version, action: 'start', confirmed: true, totalCents, totalExternalUsd },
    })
    assert.deepEqual([started.state, dollars(series), dollars(started)], ['active', [], []])
  })
  await suite.test('local rankings', async () => {
    const request = {
      centerConfirmed: true,
      config: {
        ...{ location: 'Berlin Mitte', market: 'DE', language: 'de', engine: 'google' },
        ...{ center: { lat: 52.51, lon: 13.4 }, radiusM: 2000, grid: 'ring9', keywords: ['garden'] },
        ...{ devices: ['mobile'], depth: 10 },
      },
      ...{ cadence: 'daily', maximumRuns: 2, firstAt: Date.parse(tomorrow()) + 432e5 },
      ...{ capPerRunCents: null, capTotalCents: null },
    }
    const change = (body: object) =>
      app.post(AreaScheduleResult, '/documents/change-area-schedule', body)
    const { item } = await change({ action: 'save', ...request })
    const quote = await app.post(AreaQuote, '/documents/preview-area-schedule', request)
    assert.equal(quote.channel, 'connect')
    assert.ok(item && quote.priced && quote.availability?.budget?.maximumCents)
    const { offerId, priceVersion, maximumCents, totalCents, externalUsd, totalExternalUsd } = quote
    const active = await change({
      ...{ action: 'activate', id: item.id, version: item.version, confirmed: true, maximumRuns: 2 },
      ...{ offerId, priceVersion, maximumCents, totalCents, externalUsd, totalExternalUsd },
      firstAt: request.firstAt,
    })
    assert.equal(active.item?.state, 'active')
    assert.deepEqual([dollars(quote), dollars(active)], [[], []])
  })
  await suite.test('keyword research', async () => {
    const seeds = { seeds: ['blumen'], market: 'DE', language: 'de' }
    const { number } = await app.post(RunSummary, '/keyword-discovery/runs', seeds)
    await t.research()
    const run = '/keyword-discovery/runs/' + number
    const rival = await app.post(DiscoveryPrice, run + '/price', { kind: 'competitor' })
    const quote = await app.post(DiscoveryQuote, run + '/quotes', {
      ...{ kind: 'related', modes: ['related'] },
    })
    assert.equal(quote.payer, 'connect')
    assert.ok(rival.maximumCents > 0 && quote.maximumCents > 0)
    const { id, maximumCents, priceVersion } = quote
    const consent = { id, maximumCents, priceVersion, confirmed: true }
    const order = await app.post(DiscoveryOrder, run + '/orders', consent, { 'Idempotency-Key': id })
    await t.research()
    const receipt = await app.get(DiscoveryReceipt, `${run}/orders/${order.id}/receipt`)
    assert.ok(receipt.chargedCents && receipt.items.length)
    assert.deepEqual(
      [rival, quote, receipt].flatMap((answer) => dollars(answer)),
      [],
    )
    assert.deepEqual(Object.keys(receipt.items[0] ?? {}), ['id', 'quantity'])
  })
  await suite.test('the spending of the organization', async () => {
    const report = await app.spending()
    assert.ok(report.totals.jobs >= 3 && report.totals.cents > 0)
    assert.deepEqual(dollars(report), [])
  })
  await suite.test('five orders at once, for the bill of the month', async () => {
    await linked.upkeep()
    const before = await linked.wallet()
    for (const phrase of ['eins', 'zwei', 'drei', 'vier', 'fünf'])
      await t.personal(await t.add([phrase]))
    await linked.upkeep()
    // Each costs its full cents, not the dollars of the supplier behind them.
    assert.equal(before.balance - (await linked.wallet()).balance, 10)
  })
  await suite.test('the funds and the bill of the month name what was paid, each once', async () => {
    const funds = await t.app.read(owner, (tx) => readFunds(tx, org))
    assert.deepEqual(dollars(funds), [])
    const { lines, orders, cents } = await monthlyBill(linked.own)
    assert.equal(cents, 10000 - (await linked.wallet()).balance)
    assert.deepEqual(new Set(lines.map(({ basis }) => basis)), new Set(['platform']))
    // The order of the first case and the five.
    assert.partialDeepStrictEqual(
      lines.filter(({ service }) => service === 'metrics'),
      [{ count: 6, costEur: '0.12' }],
    )
    assert.deepEqual(lines.map(({ service }) => service).sort(), ['discovery', 'market', 'metrics'])
    assert.equal(
      lines.reduce((sum, { count }) => sum + count, 0),
      orders,
    )
  })
  await suite.test('what was confirmed in euros stays in euros with another source', async () => {
    const plans = async () => ({
      grids: await app.post(z.unknown(), '/documents/area-schedules', { page: 1 }),
      series: await app.post(z.unknown(), '/documents/market-series', { page: 1 }),
    })
    const before = await plans()
    assert.match(JSON.stringify(before), /"active"/)
    assert.deepEqual(dollars(before), [])
    const { rows } = await t.admin.query<{ revision: number }>(
      "SELECT revision FROM app.supply_setting WHERE area='data'",
    )
    const choose = (source: string, revision: number) =>
      t.app.write(owner, (tx) =>
        tx.execute(sql`SELECT app.set_supply_source('data',${source},${revision}) AS value`),
      )
    const revision = rows[0]?.revision ?? 0
    assert.equal((await choose('own_key', revision)).rows[0]?.value, 'changed')
    assert.deepEqual(dollars(await plans()), [])
    assert.equal((await choose('connect', revision + 1)).rows[0]?.value, 'changed')
  })
  await suite.test('the service keeps what it paid the supplier to itself', () => {
    assert.ok(costs.length >= 2)
    assert.deepEqual(new Set(costs), new Set(['"0"']))
  })
})

await test('the own account still shows its dollars', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await buying(stack, await selfHosted(stack))
  const { a } = t.fixture
  const app = await desk(t, a)
  const quote = await app.post(KeywordQuote, '/keywords/quotes', wish(await t.add(['blumen', 'rosen'])))
  assert.equal(quote.channel, 'selfhost')
  assert.ok(Number(quote.externalUsd) > 0)
  const { id, priceVersion, maximumCents, externalUsd } = quote
  const consent = { id, priceVersion, maximumCents, confirmed: true }
  const key = { 'Idempotency-Key': id }
  // Leaving the dollars out is no consent here.
  await assert.rejects(
    app.post(KeywordOrder, '/keywords/orders', { ...consent, externalUsd: null }, key),
    /conflict/,
  )
  const order = await app.post(KeywordOrder, '/keywords/orders', { ...consent, externalUsd }, key)
  assert.equal(await t.deliver(order.id), 'completed')
  const { detail } = await app.order(order.id)
  assert.partialDeepStrictEqual(detail, { channel: 'selfhost', externalUsd, actualUsd: '0.01212' })
  const { owner, org } = t.fixture
  const { supplier } = await t.app.read(owner, (tx) => readFunds(tx, org))
  assert.equal(supplier?.billedUsd, '0.01212')
  const { lines } = await monthlyBill(t)
  assert.partialDeepStrictEqual(lines, [{ service: 'metrics', basis: 'direct', count: 1 }])
})
