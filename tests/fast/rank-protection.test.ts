import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrderId, type OrderPlan, type RankDepth } from '@crawlfoundry/contracts/keyword-orders'
import { Keyword, KeywordId } from '@crawlfoundry/contracts/keywords'
import { ProfileEntity } from '@crawlfoundry/contracts/domain-profile'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { checkRequest } from '../../packages/core/src/connect-relay/catalogue.ts'
import {
  batch,
  orderedExposure,
  orderedUsd,
  preparePlan,
  validatePlan,
} from '../../packages/core/src/keyword-quote.ts'
import { recheckPlan } from '../../packages/core/src/keyword-recheck.ts'
import { products } from '../../packages/core/src/providers/dataforseo-products.ts'
import { suggestionsOf } from '../../apps/web/src/rankings-suggestions-data.ts'
import { exampleRates } from '../keyword-orders.ts'

const now = Date.now()
const scope = { site: WorkspaceId.parse(randomUUID()), org: OrganizationId.parse(randomUUID()) }
const own = (options = {}) =>
  exampleRates({ channel: 'selfhost', serp10: '0.0006', serp100: '0.006', ...options })
const words = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    Keyword.parse({
      id: KeywordId.parse(randomUUID()),
      version: 0,
      phrase: 'garten ' + String(i),
      market: 'DE',
      language: 'de',
      device: 'desktop',
      engine: 'google',
      location: null,
      topic: null,
      lists: [],
      tracked: true,
      source: 'manual',
      createdAt: now,
      updatedAt: now,
    }),
  )
function plan(
  rows: Keyword[],
  known: Keyword[],
  {
    rates = own(),
    depth = 10,
    kind = 'tracking',
  }: { rates?: ReturnType<typeof own>; depth?: RankDepth | null; kind?: 'tracking' | 'metrics' } = {},
) {
  return preparePlan(
    scope,
    OrderId.parse(randomUUID()),
    rates,
    { kind, depth, fresh: true, targets: rows.map(({ id, version }) => ({ id, version })) },
    rows,
    new Map(),
    now,
    undefined,
    { protect: true, rechecks: new Set(known.map((k) => k.id)) },
  )
}
const amounts = ({ quote }: OrderPlan) => quote.lines?.map((l) => [l.id, l.quantity, l.externalUsd])

await test('an offer lists measurement, protection and the possible second measurement', () => {
  const rows = words(100)
  const all = plan(rows, rows)
  assert.deepEqual(amounts(all), [
    ['measurement', 100, '0.06'],
    ['protection', 100, '0.06'],
    ['recheck', 100, '0.12'],
  ])
  assert.equal(all.quote.externalUsd, '0.24')
  assert.equal(orderedUsd(all), '0.12')
  assert.equal(orderedExposure(all), all.exposureCents - (all.quote.recheck?.exposureCents ?? 0))
  // New keywords have no position that could be lost.
  const fresh = plan(rows, [])
  assert.deepEqual(amounts(fresh), [
    ['measurement', 100, '0.06'],
    ['protection', 100, '0.06'],
  ])
  assert.equal(fresh.quote.recheck, undefined)
  assert.equal(fresh.quote.externalUsd, '0.12')
  // The customer price: whole cents per line that add up to the maximum.
  const paid = plan(rows, rows.slice(0, 43), { rates: exampleRates() })
  assert.equal(paid.quote.externalUsd, null)
  assert.equal(
    paid.quote.lines?.reduce((sum, line) => sum + line.cents, 0),
    paid.quote.maximumCents,
  )
  const metrics = plan(rows, rows, { kind: 'metrics', depth: null })
  assert.deepEqual(
    [metrics.quote.protect, metrics.quote.lines, metrics.quote.recheck],
    [undefined, undefined, undefined],
  )
})

await test('a changed second measurement in a stored plan is refused', () => {
  const rows = words(3)
  const rates = own()
  const good = plan(rows, rows.slice(0, 2), { rates })
  validatePlan(good, rates, rows, new Map(), now)
  const recheck = good.quote.recheck
  assert.ok(recheck)
  for (const change of [{ exposureCents: recheck.exposureCents + 1 }, { quantity: 3 }, { quantity: 4 }])
    assert.throws(
      () =>
        validatePlan(
          { ...good, quote: { ...good.quote, recheck: { ...recheck, ...change } } } as OrderPlan,
          rates,
          rows,
          new Map(),
          now,
        ),
      { code: 'conflict' },
    )
})

await test('the second measurement keeps kind, depth and tariff and never exceeds the confirmed number', () => {
  const rows = words(5)
  const first = plan(rows, rows.slice(0, 2), { depth: 30 })
  const second = recheckPlan(
    first,
    rows.map((k) => ({ ...k, version: 4 })),
    now,
  )
  assert.ok(second)
  assert.deepEqual(
    second.quote.items.map((i) => [i.id, i.version]),
    rows.slice(0, 2).map((k) => [k.id, 4]),
  )
  assert.deepEqual([second.quote.kind, second.quote.depth, second.quote.protect], ['tracking', 30, true])
  assert.equal(second.quote.recheck, undefined)
  assert.equal(second.exposureCents, first.quote.recheck?.exposureCents)
  assert.equal(second.quote.externalUsd, first.quote.recheck?.externalUsd)
  assert.equal(recheckPlan(first, [], now), null)
})

await test('protected requests carry the flag and the relay counts one more page', async () => {
  const rows = words(1)
  const sent = async (order: OrderPlan) => {
    let body: unknown
    await batch(order, rows).submit((request) => {
      body = JSON.parse(request.body ?? 'null')
      return Promise.reject(new Error('only listening'))
    })
    return body as Record<string, unknown>[]
  }
  for (const [depth, usd] of [
    [10, '0.0012'],
    [30, '0.0024'],
    [100, '0.0066'],
  ] as const) {
    const body = await sent(plan(rows, [], { depth }))
    assert.equal(body[0]?.resolve_poisoned_results, true)
    assert.equal(checkRequest('organic', 'dataforseo', products.serp.path, body)?.maximumUsd, usd)
    assert.equal(checkRequest('area', 'dataforseo', products.serp.path, body), null)
  }
  const old = plan(rows, [])
  delete old.quote.protect
  const body = await sent(old)
  assert.equal(body[0]?.resolve_poisoned_results, false)
  assert.equal(checkRequest('organic', 'dataforseo', products.serp.path, body)?.maximumUsd, '0.0006')
})

await test('suggestions take one entry per phrase, the one with the most traffic, strongest first', () => {
  const entity = (key: string, phrase: string, traffic: number | null, position = 4) =>
    ProfileEntity.parse({
      market: 'de-de',
      scope: '',
      key,
      firstSeen: '2026-12-01',
      lastSeen: '2026-12-18',
      seen: 1,
      state: 'current',
      lostDay: null,
      value: { phrase, position, url: 'https://garten.example/' + key, traffic },
    })
  const found = suggestionsOf([
    entity('a', 'Rosen schneiden', 10),
    entity('b', 'rosen schneiden', 90, 2),
    entity('c', 'Kompost', null),
    entity('d', 'Hecke', 40),
  ])
  assert.deepEqual(
    found.map((s) => [s.key, s.position, s.traffic]),
    [
      ['rosen schneiden', 2, 90],
      ['hecke', 4, 40],
      ['kompost', 4, null],
    ],
  )
})
