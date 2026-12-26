import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  BatchOrders,
  BatchQuote,
  ConfirmBatch,
  type BatchQuote as Batch,
} from '@crawlfoundry/contracts/keyword-orders'
import { BulkResult, Library } from '@crawlfoundry/contracts/keywords'
import { confirmation, exampleRates, orderFixture } from '../keyword-orders.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'

const words = (count: number, name = 'wort') =>
  Array.from({ length: count }, (_, i) => `${name} ${String(i).padStart(4, '0')}`)
const consent = (batch: Batch) => ({
  orders: batch.quotes.map(confirmation),
  maximumCents: batch.maximumCents,
  externalUsd: batch.externalUsd,
  confirmed: true as const,
})
type Fixture = Awaited<ReturnType<typeof orderFixture>>
// One import request takes 200 keywords.
async function save(t: Fixture, phrases: string[]) {
  const saved: Awaited<ReturnType<Fixture['add']>> = []
  for (let at = 0; at < phrases.length; at += 200)
    saved.push(...(await t.add(phrases.slice(at, at + 200))))
  return saved
}
const everything = { kind: 'filter', filter: {} }
const request = (selection: unknown = everything) => ({
  kind: 'metrics',
  depth: null,
  fresh: false,
  selection,
})
const batchOf = async (t: Fixture, selection?: unknown) =>
  BatchQuote.parse(await ok(await t.user.call('keywords/quotes/batch', request(selection))))
const buy = (t: Fixture, body: unknown, key: string, site = t.site.fixture.a) =>
  t.user.call('keywords/orders/batch', body, site, { 'Idempotency-Key': key })
async function accepted(response: Response) {
  const body: unknown = await response.json()
  assert.equal(response.status, 202, JSON.stringify(body).slice(0, 200))
  return BatchOrders.parse(body)
}
// Stored price previews are no purchases.
const bought = async (t: Fixture) =>
  (await t.db.query("SELECT FROM jobs.keyword_order WHERE state<>'quoted'")).rowCount

await test('250 keywords are bought with one binding price and one confirmation, never twice', async () => {
  await using t = await orderFixture()
  await save(t, words(250))
  const batch = await batchOf(t)
  assert.deepEqual(
    batch.quotes.map((quote) => quote.items.length),
    [100, 100, 50],
  )
  assert.equal(batch.keywords, 250)
  assert.deepEqual([batch.reused, batch.pending, batch.unsuited, batch.left], [0, 0, 0, 0])
  assert.equal(
    batch.maximumCents,
    batch.quotes.reduce((sum, quote) => sum + quote.maximumCents, 0),
  )
  assert.equal(batch.expiresAt, Math.min(...batch.quotes.map((quote) => quote.expiresAt)))
  // A price preview holds no money and orders nothing.
  assert.equal(await bought(t), 0)

  // The total is part of the consent and must match the orders.
  const body = consent(batch)
  await expectProblem(await buy(t, { ...body, maximumCents: body.maximumCents + 1 }, randomUUID()), 400)
  await expectProblem(await t.user.call('keywords/orders/batch', body, t.site.fixture.a), 400)

  // The same confirmation twice at once and once again later: three orders in total.
  const key = randomUUID()
  const twice = await Promise.all([buy(t, body, key), buy(t, body, key)])
  const results = await Promise.all(twice.map(accepted))
  results.push(await accepted(await buy(t, body, key)))
  const ids = results.map((result) => result.orders.map((order) => order.id))
  assert.equal(results[0]?.state, 'accepted')
  assert.equal(new Set(ids[0]).size, 3)
  assert.deepEqual(ids[1], ids[0])
  assert.deepEqual(ids[2], ids[0])
  // A new key for the same prices buys nothing.
  await expectProblem(await buy(t, body, randomUUID()), 409)
  assert.equal(await bought(t), 3)

  // Everything is on its way, so the next preview has nothing to sell.
  const again = await batchOf(t)
  assert.deepEqual([again.keywords, again.pending, again.maximumCents], [0, 250, 0])
  assert.equal(again.quotes.length, 0)
  assert.equal(again.expiresAt, null)
})

await test('a purchase that the daily limit covers only in part names what stays open', async () => {
  await using t = await orderFixture()
  await save(t, words(250))
  const batch = await batchOf(t)
  const [first] = batch.quotes
  assert.ok(first)
  const limit = (cents: number) =>
    t.db.query("UPDATE billing.budget SET maximum=$2 WHERE subject=$1 AND unit='cents'", [
      t.site.fixture.org,
      cents,
    ])
  await t.db.query(
    "INSERT INTO billing.budget VALUES(gen_random_uuid(),'organization',$1,'cents','daily',$2)",
    [t.site.fixture.org, first.maximumCents],
  )
  const key = randomUUID()
  const result = await accepted(await buy(t, consent(batch), key))
  assert.equal(result.state, 'partial')
  assert.equal(result.reason, 'limit_reached')
  assert.equal(result.orders.length, 1)
  assert.deepEqual(
    result.open,
    batch.quotes.slice(1).map((quote) => quote.id),
  )
  assert.equal(await bought(t), 1)
  // A refusal is final for this confirmation: the repetition gives the same answer
  // and never buys later, even when the limit has been raised since.
  await limit(batch.maximumCents)
  const repeated = await accepted(await buy(t, consent(batch), key))
  assert.equal(repeated.state, 'partial')
  assert.deepEqual(repeated.open, result.open)
  assert.equal(await bought(t), 1)
  // The rest gets a new preview without what is already on its way.
  const rest = await batchOf(t)
  assert.deepEqual([rest.keywords, rest.pending], [150, 100])
  assert.equal((await accepted(await buy(t, consent(rest), randomUUID()))).state, 'accepted')
  assert.equal(await bought(t), 3)
  const spent = await t.db.query<{ reserved: number }>(
    'SELECT reserved FROM billing.wallet WHERE organization_id=$1',
    [t.site.fixture.org],
  )
  assert.equal(spent.rows[0]?.reserved, batch.maximumCents)
  // Nothing fits any more, so the first order already refuses and nothing is half done.
  await save(t, words(120, 'neu'))
  const poor = await batchOf(t)
  assert.equal(poor.pending, 250)
  await expectProblem(await buy(t, consent(poor), randomUUID()), 409, 'limit_reached')
  assert.equal(await bought(t), 3)
})

await test('at most ten orders at once, the rest is named and follows with the next purchase', async () => {
  await using t = await orderFixture()
  await save(t, words(1030))
  const batch = await batchOf(t)
  assert.equal(batch.quotes.length, 10)
  assert.deepEqual([batch.keywords, batch.left], [1000, 30])
})

await test('own accounts confirm the sum in dollars and nothing is charged here', async () => {
  await using t = await orderFixture(exampleRates({ channel: 'selfhost' }))
  await save(t, words(101))
  const batch = await batchOf(t)
  assert.equal(batch.quotes.length, 2)
  assert.equal(batch.maximumCents, 0)
  assert.ok(batch.externalUsd)
  const body = consent(batch)
  assert.equal(ConfirmBatch.safeParse({ ...body, externalUsd: null }).success, false)
  await expectProblem(await buy(t, { ...body, externalUsd: '0.000001' }, randomUUID()), 400)
  assert.equal(await bought(t), 0)
  assert.equal((await accepted(await buy(t, body, randomUUID()))).state, 'accepted')
})

await test('ranking checks of more than 100 keywords share one confirmation as well', async () => {
  await using t = await orderFixture()
  await t.add(words(60), 'desktop')
  await t.add(words(60), 'mobile')
  const checks = { kind: 'tracking', depth: 10, fresh: true, selection: everything }
  const preview = async () =>
    BatchQuote.parse(await ok(await t.user.call('keywords/quotes/batch', checks)))
  await expectProblem(await t.user.call('keywords/quotes/batch', { ...checks, fresh: false }), 400)
  const batch = await preview()
  // Every device is measured on its own.
  assert.deepEqual(
    batch.quotes.map((quote) => [quote.kind, quote.depth, quote.items.length]),
    [
      ['tracking', 10, 100],
      ['tracking', 10, 20],
    ],
  )
  assert.equal((await accepted(await buy(t, consent(batch), randomUUID()))).state, 'accepted')
  const again = await preview()
  assert.deepEqual([again.keywords, again.pending], [0, 120])
})

await test('only people who may buy get prices, and never for another website', async () => {
  await using t = await orderFixture()
  const { fixture } = t.site
  const targets = await save(t, words(101))
  const ids = targets.map(({ id }) => id)
  const batch = await batchOf(t, { kind: 'ids', ids })
  const viewer = await featureClient(t.site, 'reader')
  const headers = { 'Idempotency-Key': randomUUID() }
  await expectProblem(await viewer.call('keywords/quotes/batch', request()), 403)
  await expectProblem(
    await viewer.call('keywords/orders/batch', consent(batch), fixture.a, headers),
    403,
  )
  // The other website knows neither the keywords nor the prices.
  await expectProblem(
    await t.user.call('keywords/quotes/batch', request({ kind: 'ids', ids }), fixture.b),
    404,
  )
  const foreign = await buy(t, consent(batch), randomUUID(), fixture.b)
  assert.ok([403, 404, 409].includes(foreign.status))
  assert.equal(await bought(t), 0)
})

await test('several plan fields change in one step, for one keyword and for a selection', async () => {
  await using t = await orderFixture()
  const [target, ...others] = await save(t, words(3))
  assert.ok(target)
  const plan = {
    type: 'plan',
    topic: 'Beete',
    priority: 'high',
    targetPage: 'https://garten.example/beete/',
  }
  await ok(await t.user.call('keywords/modify', { targets: [target], change: plan }))
  const rows = async () =>
    Library.parse(
      await ok(await t.user.call('keywords/search', { page: 1, order: 'phrase', desc: false })),
    ).items
  const row = (await rows()).find(({ id }) => id === target.id)
  assert.deepEqual(
    [row?.topic, row?.priority, row?.targetPage, row?.version],
    ['Beete', 'high', 'https://garten.example/beete/', 1],
  )
  // What is left out stays, null clears.
  const changed = BulkResult.parse(
    await ok(
      await t.user.call('keywords/bulk', {
        selection: { kind: 'ids', ids: [target, ...others].map(({ id }) => id) },
        change: { type: 'plan', priority: null },
      }),
    ),
  )
  assert.equal(changed.changed, 1)
  const after = (await rows()).find(({ id }) => id === target.id)
  assert.deepEqual([after?.topic, after?.priority], ['Beete', null])
  for (const change of [{ type: 'plan' }, { type: 'plan', status: 'unbekannt' }])
    assert.ok(
      (await t.user.call('keywords/bulk', { selection: { kind: 'ids', ids: [target.id] }, change }))
        .status >= 400,
    )
})
