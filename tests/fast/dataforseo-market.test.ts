import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { nativeMarket } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { Transport } from '@crawlfoundry/core/providers'
import { priceReply } from '../dataforseo-rates.ts'

const sentAt = Date.UTC(2026, 11, 30, 12)
const day = new Date(sentAt).toISOString().slice(0, 10)
// Separate the cases because id_list allows ten reads per API per minute.
let nextStart = sentAt + 15_000
beforeEach(() => {
  mock.timers.enable({ apis: ['Date'], now: nextStart })
  nextStart += 120_000
})
afterEach(() => mock.timers.reset())
const tag = randomUUID()
const taskId = randomUUID()
const target = 'shop.example'
const config = productionSupplier.parse({
  provider: 'dataforseo',
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  customerId: randomUUID(),
  grantId: randomUUID(),
  keepCopy: true,
  validUntil: sentAt + 3600000,
  priceVersion: 1,
  dailyBudgetCents: 500,
  eurPerUsd: '0.95',
  login: 'test@example.org',
  password: 'simulation-only',
  domainSnapshot: { rows: 50 },
  marketLinks: { rows: 50 },
})
type Plan = Parameters<typeof nativeMarket>[2]
type Kind = Plan['selection']['kind']
function plan(kind: Kind): Plan {
  return {
    selection: {
      kind,
      domain: target,
      page: 1,
      from: day,
      to: new Date().toISOString().slice(0, 10),
      market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
    },
    rows: 50,
    grantId: config.grantId,
    host: new URL(config.origin).hostname,
    scope: 'a'.repeat(64),
    key: 'b'.repeat(64),
    priceVersion: 1,
    validUntil: config.validUntil,
    dailyBudgetCents: 500,
    simulated: false,
    refresh: false,
    maximumCents: kind === 'marketLinks' ? 3 : 2,
    pricing:
      kind === 'marketLinks'
        ? { baseUsd: '0.024', rowUsd: '0.000036', externalUsd: '0.0258', eurPerUsd: '0.95' }
        : { baseUsd: '0.012', rowUsd: '0.00012', externalUsd: '0.018', eurPerUsd: '0.95' },
  }
}
const common = { tag, target, limit: 50 }
const ranked = {
  ...common,
  api: 'dataforseo_labs',
  function: 'ranked_keywords',
  se_type: 'google',
  language_code: 'de',
  location_code: 2276,
  item_types: ['organic'],
  filters: ['ranked_serp_element.serp_item.rank_group', '<=', 100],
  order_by: ['ranked_serp_element.serp_item.rank_group,asc'],
}
const links = { ...common, api: 'backlinks', function: 'backlinks' }
const ok = { status_code: 20000, cost: 0 }
const envelope = { ...ok, tasks_count: 1, tasks_error: 0 }
const allow = () => Promise.resolve(true)

await test('a valid result cannot override a conflicting live task echo', async () => {
  const live = (change: Record<string, unknown>) => {
    const transport: Transport = (req) => {
      if (req.method === 'GET') return Promise.resolve(priceReply())
      const [body] = JSON.parse(req.body ?? '[]') as [Record<string, unknown>]
      const cost = 0.012
      const result = {
        target,
        language_code: 'de',
        location_code: 2276,
        se_type: 'google',
        total_count: 0,
        items_count: 0,
        items: null,
      }
      const task = {
        ...ok,
        cost,
        id: taskId,
        path: ['v3', 'dataforseo_labs', 'google', 'ranked_keywords', 'live'],
        data: { ...ranked, ...body, ...change },
        result_count: 1,
        result: [result],
      }
      return Promise.resolve(JSON.stringify({ ...envelope, cost, tasks: [task] }))
    }
    return nativeMarket(config, tag, plan('domainSnapshot'), null, false, allow, transport)
  }
  assert.equal((await live({})).state, 'complete')
  for (const change of [
    { location_code: 2040 },
    { include_clickstream_data: true },
    { filters: [] },
    { offset: 1 },
    { api: 'serp' },
  ])
    assert.deepEqual(await live(change), { state: 'pending' })
})

await test('a purchase leaves only while its lease can still take the answer', async () => {
  const attempt = async (checkMs: number) => {
    let bought = 0
    const transport: Transport = ({ method }) => {
      if (method === 'GET') {
        mock.timers.tick(checkMs)
        return Promise.resolve(priceReply())
      }
      bought++
      return Promise.reject(new Error('lost response'))
    }
    const order = plan('domainSnapshot')
    const outcome = await nativeMarket(config, tag, order, null, false, allow, transport)
    return { bought, outcome }
  }
  // 50 seconds to send and 35 to wait stay below the lease of 90.
  assert.deepEqual(await attempt(49000), { bought: 1, outcome: { state: 'pending' } })
  assert.deepEqual(await attempt(51000), { bought: 0, outcome: { state: 'pending' } })
})

async function lookup(
  kind: Kind,
  status: string,
  cost: number | null,
  change: Record<string, unknown> = {},
  order: Plan = plan(kind),
) {
  const domain = kind === 'domainSnapshot'
  const metadata = domain ? ranked : links
  const path = domain ? 'dataforseo_labs/google/ranked_keywords/live' : 'backlinks/backlinks/live'
  const requests: string[] = []
  const transport: Transport = (req) => {
    requests.push(req.method + ' ' + req.url)
    const result = [
      {
        id: taskId,
        url: 'v3/' + path,
        status,
        cost,
        metadata: { ...metadata, ...change },
        datetime_posted: new Date(sentAt).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
      },
    ]
    return Promise.resolve(
      JSON.stringify({
        ...envelope,
        tasks: [{ ...ok, path: ['v3', metadata.api, 'id_list'], result_count: 1, result }],
      }),
    )
  }
  const outcome = await nativeMarket(config, tag, order, sentAt, true, allow, transport)
  assert.deepEqual(requests, ['POST https://api.dataforseo.com/v3/' + metadata.api + '/id_list'])
  return outcome
}

await test('a terminal receipt proves only the actual expense, even for empty or partial Live data', async () => {
  assert.deepEqual(await lookup('domainSnapshot', '40102', 0.012), {
    state: 'failed',
    reason: 'late',
    taskId,
    externalUsd: '0.012',
    chargedCents: 2,
  })
  assert.deepEqual(await lookup('marketLinks', '40106', 0.024036), {
    state: 'failed',
    reason: 'late',
    taskId,
    externalUsd: '0.024036',
    chargedCents: 3,
  })
  assert.deepEqual(await lookup('marketLinks', '40102', null), { state: 'pending' })
  assert.deepEqual(await lookup('marketLinks', '40106', 0.026), { state: 'pending' })
  assert.deepEqual(await lookup('marketLinks', '40601', 0), { state: 'pending' })
})
await test('receipt lookup follows the sort of the order and never the one of today', async () => {
  const byPosition = plan('domainSnapshot')
  const byTraffic = { ...byPosition, order: 'traffic' as const }
  const traffic = {
    order_by: ['ranked_serp_element.serp_item.etv,desc', 'ranked_serp_element.serp_item.rank_group,asc'],
  }
  const state = async (order: Plan, change = {}) =>
    (await lookup('domainSnapshot', '40102', 0.012, change, order)).state
  assert.equal(await state(byPosition), 'failed')
  assert.equal(await state(byTraffic, traffic), 'failed')
  assert.equal(await state(byPosition, traffic), 'pending')
  assert.equal(await state(byTraffic), 'pending')
})
await test('lost receipts allow supplier defaults but bind rank filter, sort and history', async () => {
  const order: Plan = { ...plan('domainSnapshot'), report: { type: 'lostKeywords' } }
  const receipt = (change = {}) =>
    lookup('domainSnapshot', '20000', 0.012, { historical_serp_mode: 'lost', ...change }, order)
  const expected = { state: 'failed', reason: 'late', taskId, externalUsd: '0.012', chargedCents: 2 }
  assert.deepEqual(await receipt(), expected)
  assert.deepEqual(
    await receipt({
      offset: 0,
      include_clickstream_data: false,
      ignore_synonyms: false,
      load_rank_absolute: false,
    }),
    expected,
  )
  for (const change of [
    { order_by: null },
    { filters: null },
    { historical_serp_mode: 'live' },
    { load_rank_absolute: true },
  ])
    assert.deepEqual(await receipt(change), { state: 'pending' })
})

await test('receipt lookup binds both products to the original search and coverage', async () => {
  for (const change of [
    { location_code: 2040 },
    { language_code: 'en' },
    { historical_serp_mode: 'lost' },
    { item_types: ['paid'] },
    { order_by: [] },
  ])
    assert.deepEqual(await lookup('domainSnapshot', '20000', 0.012, change), { state: 'pending' })
  for (const change of [
    { include_subdomains: false },
    { exclude_internal_backlinks: false },
    { rank_scale: 'one_hundred' },
    { mode: 'one_per_domain' },
    { backlinks_status_type: 'lost' },
  ])
    assert.deepEqual(await lookup('marketLinks', '20000', 0.024, change), { state: 'pending' })
})
