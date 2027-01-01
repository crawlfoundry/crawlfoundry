import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { ProviderRequest, Transport } from '@crawlfoundry/core/providers'
import {
  displayRate,
  MarketSupplier,
  purchaseMarket,
  simulatedMarket,
  supplierScope,
} from '@crawlfoundry/core/market-supplier'

const config = MarketSupplier.parse({
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  customerId: randomUUID(),
  grantId: randomUUID(),
  origin: 'https://market.example',
  bearer: randomUUID(),
  keepCopy: true,
  simulated: true,
  validUntil: Date.now() + 60_000,
  priceVersion: 4,
  dailyBudgetCents: 500,
  domainSnapshot: { maximumCents: 75, rows: 2 },
  marketLinks: { maximumCents: 52, rows: 3 },
})
const query = MarketSelection.parse({
  domain: 'shop.example',
  market: { market: 'AT', language: 'de', engine: 'google', location: 'Wien', device: 'mobile' },
  from: '2025-03-01',
  to: '2025-03-31',
  kind: 'domainSnapshot',
  page: 2,
})
const allow = () => Promise.resolve(true)
const pending = { state: 'pending' }

await test('the display rate belongs to the authorized workspace and its current account', () => {
  const account = { ...config, eurPerUsd: '0.91', validUntil: Date.now() + 60_000 }
  const scope = { org: account.organizationId, site: account.workspaceId, customer: account.customerId }
  assert.equal(displayRate(account, scope), '0.91')
  assert.equal(displayRate(undefined, scope), undefined)
  assert.equal(displayRate({ ...account, validUntil: 1 }, scope), undefined)
  for (const key of ['org', 'site', 'customer'])
    assert.equal(displayRate(account, { ...scope, [key]: randomUUID() }), undefined)
})

await test('supplier scope binds grant, market rates, budget and mode across bearer rotation', () => {
  const hash = supplierScope(config)
  assert.match(hash, /^[a-f0-9]{64}$/)
  assert.equal(hash, supplierScope({ ...config, bearer: randomUUID() }))
  for (const change of [
    { grantId: randomUUID() },
    { workspaceId: randomUUID() },
    { origin: 'https://other.example' },
    { priceVersion: 5 },
    { dailyBudgetCents: 450 },
    { marketLinks: { maximumCents: 53, rows: 3 } },
    { simulated: false },
  ])
    assert.notEqual(hash, supplierScope(MarketSupplier.parse({ ...config, ...change })))
  for (const change of [
    { bearer: 'short' },
    { origin: 'http://market.example' },
    { keepCopy: false },
    { dailyBudgetCents: 100_000_001 },
    { priceVersion: 0 },
    { domainSnapshot: { maximumCents: 1_000_001, rows: 3 } },
    { marketLinks: { maximumCents: 1, rows: 2001 } },
    { domainSnapshot: undefined, marketLinks: undefined },
  ])
    assert.equal(MarketSupplier.safeParse({ ...config, ...change }).success, false)
})

await test('lost POST acknowledgement recovers by authorized GET without transmitting tenant identifiers', async () => {
  const id = randomUUID()
  const requests: ProviderRequest[] = []
  const fixture = simulatedMarket(config)
  const send: Transport = async (input) => {
    requests.push(input)
    const raw = await fixture(input)
    if (input.method === 'POST') throw new Error('Lost acknowledgement')
    return raw
  }
  assert.deepEqual(await purchaseMarket(config, id, query, false, allow, send), pending)
  const result = await purchaseMarket({ ...config, validUntil: 1 }, id, query, true, allow, send)
  assert.ok(result.state === 'complete' && result.body.kind === 'domainSnapshot')
  assert.equal(result.chargedCents, 75)
  assert.equal(result.body.rows.length, 2)
  assert.equal(result.body.partial, true)
  const url = config.origin + '/v1/market/orders'
  const authorization = 'Bearer ' + config.bearer
  const { kind, market, domain, from, to } = query
  assert.deepEqual(requests, [
    {
      method: 'POST',
      url,
      headers: { authorization, 'content-type': 'application/json', 'idempotency-key': id },
      body: requests[0]?.body,
    },
    { method: 'GET', url: url + '/' + id, headers: { authorization } },
  ])
  assert.deepEqual(JSON.parse(requests[0]?.body ?? ''), {
    id,
    kind,
    market,
    domain,
    from,
    to,
    priceVersion: 4,
    keepCopy: true,
    maximumCents: 75,
    rows: 2,
  })
})

await test('simulation supports scoped link evidence, unknown orders and definitive rejection by id', async () => {
  const rejected = randomUUID()
  const send = simulatedMarket(config, (id) => (id === rejected ? 'failed' : 'complete'))
  const links = MarketSelection.parse({
    ...query,
    kind: 'marketLinks',
    market: { ...query.market, market: 'DE', location: null },
  })
  assert.deepEqual(await purchaseMarket(config, rejected, links, true, allow, send), pending)
  assert.deepEqual(await purchaseMarket(config, rejected, links, false, allow, send), {
    state: 'failed',
  })
  const result = await purchaseMarket(config, randomUUID(), links, false, allow, send)
  assert.ok(result.state === 'complete' && result.body.kind === 'marketLinks')
  assert.equal(result.chargedCents, 52)
  assert.equal(result.body.links.length, 3)
  assert.deepEqual(result.body.market, links.market)
})

await test('a snapshot receipt cannot complete a backlink order', async () => {
  const send = simulatedMarket(config)
  const id = randomUUID()
  const result = await purchaseMarket(config, id, query, false, allow, send)
  assert.equal(result.state, 'complete')
  const links = MarketSelection.parse({ ...query, kind: 'marketLinks' })
  assert.deepEqual(await purchaseMarket(config, id, links, true, allow, send), pending)
})

await test('invalid, unapproved, expired or unconfigured dispatch cannot reach a transport', async () => {
  let calls = 0
  const send = () => {
    calls++
    return Promise.resolve('')
  }
  const id = randomUUID()
  assert.deepEqual(await purchaseMarket(config, id, query, false, allow), pending)
  assert.deepEqual(
    await purchaseMarket(config, id, query, false, () => Promise.resolve(false), send),
    pending,
  )
  assert.deepEqual(
    await purchaseMarket(config, id, query, true, () => Promise.resolve(false), send),
    pending,
  )
  assert.deepEqual(await purchaseMarket(config, '../orders', query, true, allow, send), pending)
  assert.deepEqual(
    await purchaseMarket({ ...config, validUntil: 1 }, id, query, false, allow, send),
    pending,
  )
  assert.deepEqual(
    await purchaseMarket({ ...config, domainSnapshot: undefined }, id, query, false, allow, send),
    pending,
  )
  assert.equal(calls, 0)
  assert.throws(() => simulatedMarket({ ...config, simulated: false }))
})

await test('malformed, over-cap, unlicensed and mismatched receipts remain unresolved', async () => {
  const id = randomUUID()
  const body = {
    kind: query.kind,
    domain: query.domain,
    market: query.market,
    date: query.to,
    source: 'Sample',
    origin: 'snapshot',
    partial: false,
    depth: 10,
    rows: [{ phrase: 'Rose', organic: [] }],
  }
  const complete = { id, state: 'complete', chargedCents: 57, keepCopy: true, priceVersion: 4, body }
  const read = (raw: string) =>
    purchaseMarket({ ...config, simulated: false }, id, query, true, allow, () => Promise.resolve(raw))
  assert.deepEqual(await read(JSON.stringify(complete)), { state: 'complete', chargedCents: 57, body })
  const invalid = [
    { id: randomUUID(), state: 'failed', chargedCents: 0 },
    { id, state: 'failed' },
    { id, state: 'failed', chargedCents: 1 },
    ...[
      { id: randomUUID() },
      { priceVersion: 3 },
      { chargedCents: 76 },
      { chargedCents: -1 },
      { chargedCents: 1.5 },
      { keepCopy: false },
    ].map((fields) => ({ ...complete, ...fields })),
    ...[
      { date: '2025-04-01' },
      { delivery: 'library' },
      { domain: 'other.example' },
      { market: { ...query.market, device: 'desktop' } },
      { rows: ['a', 'b', 'c'].map((phrase) => ({ phrase, organic: [] })) },
    ].map((fields) => ({ ...complete, body: { ...body, ...fields } })),
  ]
  for (const raw of [
    '',
    '{}',
    JSON.stringify(complete).replace(':57,', ':95,"chargedCents":57,'),
    JSON.stringify({ id, state: 'failed', chargedCents: 0 }).replace('{"id"', '{"state":"pending","id"'),
    JSON.stringify(complete).replace(':57,', ':57.000000000000000001,'),
    ...invalid.map((value) => JSON.stringify(value)),
  ])
    assert.deepEqual(await read(raw), pending)
})
