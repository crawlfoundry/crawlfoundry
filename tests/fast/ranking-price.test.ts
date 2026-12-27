import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Site } from '@crawlfoundry/contracts/access'
import { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { MeasurePrice, MeasureQuotes } from '@crawlfoundry/contracts/rankings'
import {
  matchesOperator,
  matchesPrice,
  offerLines,
  priceKey,
  remainingQuotes,
} from '../../apps/web/src/rankings-price.ts'

const site = Site.parse({
  workspaceId: randomUUID(),
  organizationId: randomUUID(),
  organization: 'Team',
  domain: 'garden.example',
  revision: 1,
  accessRevision: '0'.repeat(64),
  canStart: true,
})
const id = KeywordId.parse(randomUUID())
const now = Date.UTC(2026, 11, 20)
const until = now + 60_000
const scope = ['rankings', 1, site.workspaceId, site.accessRevision]
const request = { depth: 100 as const, selection: { ids: [id] } }
const key = priceKey(scope, site, request, new Map([[id, 1]]))
const data = MeasurePrice.parse({
  workspaceId: site.workspaceId,
  keywords: 1,
  orders: 1,
  depth: 100,
  channel: 'selfhost',
  simulated: false,
  maximumCents: 0,
  operatorCost: { usd: '0.0020', cents: 1 },
  validUntil: until,
})
const preview = { data, key, byCount: false }
const offer = MeasureQuotes.parse({
  workspaceId: site.workspaceId,
  keywords: 1,
  maximumCents: 0,
  operatorCost: { usd: '0.002', cents: 1 },
  quotes: [
    {
      id: randomUUID(),
      workspaceId: site.workspaceId,
      organizationId: site.organizationId,
      kind: 'tracking',
      depth: 100,
      channel: 'selfhost',
      simulated: false,
      priceVersion: 1,
      maximumCents: 0,
      externalUsd: '0.002',
      createdAt: now,
      expiresAt: now + 30_000,
      fresh: true,
      items: [{ id, version: 1, measuredAt: null, unit: id }],
      availability: {
        checkedAt: now,
        budget: { maximumCents: 1, eurPerUsd: '0.90' },
        availableCents: null,
        giftCents: null,
        reason: null,
      },
    },
  ],
})

await test('ranking previews bind to the request, revisions, billed searches and active tariff', () => {
  assert.ok(matchesPrice(preview, key, offer, 1, until, now))
  assert.ok(!matchesPrice(preview, key, offer, 1, until + 1, now))
  assert.ok(!matchesPrice(preview, key, offer, 1, until, until))
  assert.ok(!matchesPrice(preview, key, offer, 0, until, now))
  for (const other of [
    priceKey(scope, site, request, new Map([[id, 2]])),
    priceKey(scope, { ...site, revision: 2 }, request, new Map([[id, 1]])),
    priceKey([...scope, 'changed'], site, request, new Map([[id, 1]])),
    priceKey(scope, site, { ...request, depth: 10 }, new Map([[id, 1]])),
    priceKey(scope, site, { count: 1, depth: 100 }),
  ])
    assert.ok(!matchesPrice(preview, other, offer, 1, until, now))
  for (const change of [{ orders: 2 }, { simulated: true }, { channel: 'cloud' }, { depth: 10 }]) {
    const changed = MeasurePrice.parse({ ...data, ...change })
    assert.ok(!matchesPrice({ ...preview, data: changed }, key, offer, 1, until, now))
  }
})

await test('an agreed maximum allows an offer of less, never of more', () => {
  const agreed = (change: object, billable = 1) =>
    matchesPrice(
      { ...preview, data: MeasurePrice.parse({ ...data, ...change }) },
      ...([key, offer, billable, until, now, true] as const),
    )
  assert.ok(agreed({}))
  // Keywords being measured already leave the offer.
  assert.ok(agreed({ keywords: 3, orders: 2, operatorCost: { usd: '0.006', cents: 3 } }))
  assert.ok(agreed({ keywords: 3 }, 0))
  for (const change of [
    { operatorCost: { usd: '0.001999999999999999', cents: 1 } },
    { operatorCost: { usd: '0.002', cents: 0 } },
    { operatorCost: null },
    { orders: 0 },
    { depth: 10 },
    { channel: 'cloud' },
    { simulated: true },
  ])
    assert.ok(!agreed(change), JSON.stringify(change))
  assert.ok(!agreed({}, 2))
  // Without that agreement the same smaller offer is still another price.
  const more = MeasurePrice.parse({ ...data, operatorCost: { usd: '0.006', cents: 3 } })
  assert.ok(!matchesPrice({ ...preview, data: more }, key, offer, 1, until, now))
  // Euro from a balance follow the same rule.
  const cloud = MeasureQuotes.parse({
    ...offer,
    maximumCents: 3,
    operatorCost: null,
    quotes: offer.quotes.map((q) => ({
      ...q,
      availability: undefined,
      channel: 'cloud',
      externalUsd: null,
      maximumCents: 3,
    })),
  })
  const euros = (maximumCents: number) =>
    matchesPrice(
      {
        ...preview,
        data: MeasurePrice.parse({ ...data, channel: 'cloud', operatorCost: null, maximumCents }),
      },
      ...([key, cloud, 1, until, now, true] as const),
    )
  assert.deepEqual([euros(4), euros(3), euros(2)], [true, true, false])
})

await test('ranking batches compare exact USD totals and sum the individual EUR ceilings', () => {
  const quotes = [...offer.quotes, ...offer.quotes]
  assert.ok(matchesOperator(quotes, { usd: '0.0040', cents: 2 }))
  assert.ok(!matchesOperator(quotes, { usd: '0.004000000000000001', cents: 2 }))
  assert.ok(!matchesOperator(quotes, { usd: '0.004', cents: 1 }))
  assert.ok(!matchesOperator(quotes, null))
  assert.deepEqual(remainingQuotes(quotes.slice(1)), {
    quotes: offer.quotes,
    keywords: 1,
    maximumCents: 0,
    operatorCost: { usd: '0.002', cents: 1 },
  })
})

await test('the items of several quotes add up their finished amounts', () => {
  const [quote] = offer.quotes
  assert.ok(quote)
  const priced = { ...quote, breakdown: { request: '0', lookup: '0.002' } }
  assert.deepEqual(offerLines([priced, priced]), [
    { id: 'measurement', quantity: 2, unit: '0.002', cents: 2, usd: '0.004' },
  ])
  const cloud = KeywordQuote.parse({
    ...priced,
    channel: 'cloud',
    externalUsd: null,
    maximumCents: 3,
    availability: undefined,
  })
  assert.deepEqual(offerLines([cloud, cloud]), [
    { id: 'measurement', quantity: 2, unit: '0.002', cents: 6, usd: null },
  ])
})
