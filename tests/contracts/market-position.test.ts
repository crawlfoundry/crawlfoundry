import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { ListPosition } from '@crawlfoundry/contracts/market-library'
import { nativeMarket } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { Transport } from '@crawlfoundry/core/providers'
import { terms } from '../../packages/core/src/market-plan.ts'
import { priceReply } from '../dataforseo-rates.ts'

const day = new Date().toISOString().slice(0, 10)
const target = 'shop.example'
const config = productionSupplier.parse({
  provider: 'dataforseo',
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  customerId: randomUUID(),
  grantId: randomUUID(),
  keepCopy: true,
  validUntil: Date.now() + 3600000,
  priceVersion: 1,
  dailyBudgetCents: 500,
  eurPerUsd: '0.95',
  login: 'test@example.org',
  password: 'simulation-only',
  domainSnapshot: { rows: 50 },
  marketLinks: { rows: 50 },
})
type Plan = Parameters<typeof nativeMarket>[2]
const sent: Record<string, unknown>[] = []
// Every answer is simulated. The transport never opens a connection.
function ask(
  position?: ListPosition,
  reply: Record<string, unknown> = {},
  report?: 'referrers',
  lost?: true,
) {
  const id = randomUUID()
  const plan = {
    selection: {
      kind: 'marketLinks',
      domain: target,
      page: 1,
      from: day,
      to: day,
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
    maximumCents: 3,
    pricing: { baseUsd: '0.024', rowUsd: '0.000036', externalUsd: '0.0258', eurPerUsd: '0.95' },
    ...(report && { report: { type: report } }),
    ...(position && { position }),
    ...(lost && { lost }),
  } as Plan
  const transport: Transport = (req) => {
    if (req.method === 'GET') return Promise.resolve(priceReply())
    const [body] = JSON.parse(req.body ?? '[]') as [Record<string, unknown>]
    sent.push(body)
    // The supplier charges the base price and every delivered row.
    const cost = reply.items_count === 0 ? 0.024 : 0.024036
    const name = report ? 'referring_domains' : 'backlinks'
    const item = report
      ? { type: 'backlinks_referring_domain', domain: 'ref.example', backlinks: 3 }
      : {
          type: 'backlink',
          domain_from: 'ref.example',
          domain_to: target,
          url_from: 'https://ref.example/a',
          url_to: 'https://shop.example/',
          is_lost: false,
        }
    const result = {
      target,
      total_count: 48200,
      items_count: 1,
      ...(!report && { mode: 'as_is' }),
      items: [item],
      ...reply,
    }
    const task = {
      id: randomUUID(),
      cost,
      status_code: 20000,
      path: ['v3', 'backlinks', name, 'live'],
      data: { api: 'backlinks', function: name, ...body },
      result_count: 1,
      result: [result],
    }
    return Promise.resolve(
      JSON.stringify({ status_code: 20000, cost, tasks_count: 1, tasks_error: 0, tasks: [task] }),
    )
  }
  return nativeMarket(config, id, plan, null, false, () => Promise.resolve(true), transport)
}
const list = (outcome: Awaited<ReturnType<typeof nativeMarket>>) =>
  outcome.state === 'complete' ? outcome.list : outcome.state

await test('a list continues by offset and then by the token of the supplier', async () => {
  const first = await ask(undefined, { search_after_token: 'weiter' })
  assert.deepEqual(list(first), { received: 1, total: 48200, token: 'weiter' })
  assert.equal(sent.at(-1)!.search_after_token, undefined)
  assert.deepEqual(list(await ask({ offset: 1000 }, { offset: 1000 })), { received: 1, total: 48200 })
  assert.equal(sent.at(-1)!.offset, 1000)
  await ask({ offset: 21000, token: 'weiter' })
  assert.equal(sent.at(-1)!.search_after_token, 'weiter')
  assert.ok(!sent.at(-1)!.offset)
})
await test('an answer from another place of the list is never accepted', async () => {
  assert.equal(list(await ask({ offset: 1000 }, { offset: 0 })), 'failed')
  assert.equal(list(await ask(undefined, { offset: 1000 })), 'failed')
  assert.equal(list(await ask({ offset: 1000 }, { offset: 0 }, 'referrers')), 'failed')
})
const gone = {
  type: 'backlink',
  domain_from: 'ref.example',
  domain_to: target,
  url_from: 'https://ref.example/a',
  url_to: 'https://shop.example/',
}
await test('lost links are asked for on their own and never mix with live ones', async () => {
  const items = [
    {
      ...gone,
      is_lost: true,
      first_seen: '2025-01-02 00:00:00 +00:00',
      last_seen: '2026-03-04 00:00:00 +00:00',
    },
  ]
  const found = await ask(undefined, { items }, undefined, true)
  assert.equal(sent.at(-1)!.backlinks_status_type, 'lost')
  assert.equal(found.state, 'complete')
  const links = found.state === 'complete' && 'links' in found.body ? found.body.links : []
  assert.deepEqual(
    links.map((link) => [link.first, link.lost]),
    [['2025-01-02', '2026-03-04']],
  )
  // None lost is a real answer, a missing or live row is not.
  assert.equal(
    (await ask(undefined, { items: null, items_count: 0, total_count: 0 }, undefined, true)).state,
    'complete',
  )
  assert.equal(list(await ask(undefined, {}, undefined, true)), 'failed')
  assert.equal(list(await ask(undefined, { items })), 'failed')
  await ask()
  assert.equal(sent.at(-1)!.backlinks_status_type, 'live')
})
await test('every page and the lost links are purchases of their own', () => {
  const selection = {
    kind: 'marketLinks',
    domain: target,
    page: 1,
    from: day,
    to: day,
    market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
  } as const
  const key = (part: object) => terms({ selection, refresh: false, rows: 50, ...part }, config).key
  const parts = [
    {},
    { position: { offset: 50 } },
    { position: { offset: 100 } },
    { lost: true },
    { lost: true, position: { offset: 50 } },
  ]
  assert.equal(new Set(parts.map(key)).size, parts.length)
  assert.throws(() => key({ lost: true, report: { type: 'referrers' } }))
})
await test('linking domains continue by offset', async () => {
  assert.notEqual(list(await ask({ offset: 1000 }, { offset: 1000 }, 'referrers')), 'pending')
  assert.equal(sent.at(-1)!.offset, 1000)
})
