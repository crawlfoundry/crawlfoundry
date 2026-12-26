// Renewing outdated figures: only what is due, the oldest first, within the maximum. The
// preview buys nothing, the order follows with the shared confirmation.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  addReading,
  affordable,
  keywordBatches,
  keywordOrderService,
  keywordRefresh,
} from '@crawlfoundry/core'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { confirmation, exampleRates, orderFixture } from '../keyword-orders.ts'

const day = 86400000
const code = (code: string) => ({ code })
async function garden(rates = exampleRates()) {
  const t = await orderFixture(rates)
  const { a, owner } = t.site.fixture
  const names = ['alt', 'sehr alt', 'frisch', 'ohne', 'ort']
  const ids = (await t.add(names)).map(({ id }) => KeywordId.parse(id))
  const [old, older, fresh, empty, place] = ids as [
    KeywordId,
    KeywordId,
    KeywordId,
    KeywordId,
    KeywordId,
  ]
  for (const [id, days] of [
    [old, 40],
    [older, 90],
    [fresh, 5],
  ] as const)
    await addReading(t.site.db, owner, a, {
      id,
      reading: {
        kind: 'metrics',
        source: 'manual',
        costCents: 0,
        observedAt: Date.now() - days * day,
        value: { volume: 10, difficulty: 5, competition: null, cpc: null, intent: null, trend: [] },
      },
    })
  await t.db.query("UPDATE data.keyword SET location='Berlin' WHERE id=$1", [place])
  const orders = keywordOrderService(t.site.db, rates)
  const batches = keywordBatches(orders)
  return {
    t,
    a,
    owner,
    old,
    older,
    empty,
    batches,
    refresh: keywordRefresh(orders, batches),
    [Symbol.asyncDispose]: () => t[Symbol.asyncDispose](),
  }
}

await test('only outdated and missing figures are priced, the oldest first', async () => {
  await using w = await garden()
  const { t, a, owner, old, older, empty, batches, refresh } = w
  const words = (preview: Awaited<ReturnType<typeof refresh.preview>>) =>
    new Set(preview.batch?.quotes.flatMap((quote) => quote.items.map((item) => item.id)))
  const all = await refresh.preview(owner, a, {})
  assert.deepEqual([all.total, all.due, all.unsuited, all.waiting, all.limit], [5, 3, 1, 0, null])
  assert.deepEqual(words(all), new Set([old, older, empty]))
  const measured = await refresh.preview(owner, a, { missing: false })
  assert.deepEqual(words(measured), new Set([old, older]))
  const oldest = await refresh.preview(owner, a, { missing: false, keywords: 1 })
  assert.deepEqual(words(oldest), new Set([older]))
  assert.deepEqual([oldest.waiting, oldest.limit], [1, 'keywords'])
  assert.deepEqual(
    words(await refresh.preview(owner, a, { olderThanDays: 60, missing: false })),
    new Set([older]),
  )
  const none = await refresh.preview(owner, a, { filter: { text: 'frisch' } })
  assert.deepEqual([none.total, none.due, none.batch], [1, 0, null])
  // Previews reserve and order nothing.
  const bought = () => t.db.query("SELECT FROM jobs.keyword_order WHERE state<>'quoted'")
  assert.equal((await bought()).rowCount, 0)

  // Confirmed like any other batch, after which nothing is due twice.
  const batch = all.batch!
  const done = await batches.admit(owner, a, randomUUID(), {
    orders: batch.quotes.map(confirmation),
    maximumCents: batch.maximumCents,
    externalUsd: batch.externalUsd,
    confirmed: true,
  })
  assert.equal(done.state, 'accepted')
  const again = await refresh.preview(owner, a, {})
  assert.equal(again.batch?.keywords ?? 0, 0)
  assert.equal((await bought()).rowCount, 1)
})

await test('the maximum of one run is never exceeded and names what waits', async () => {
  const rates = exampleRates({ metricsBase: '0', metricsEach: '0.01' })
  await using w = await garden(rates)
  const { a, owner, older, empty, refresh } = w
  const whole = await refresh.preview(owner, a, {})
  const full = whole.batch!.maximumCents
  assert.ok(full > 1)
  const part = await refresh.preview(owner, a, { maximumCents: full - 1 })
  assert.ok(part.batch && part.batch.maximumCents <= full - 1)
  assert.deepEqual([part.due, part.limit], [3, 'maximum'])
  assert.equal(part.waiting, 3 - part.batch.keywords)
  const same = await refresh.preview(owner, a, { maximumCents: full })
  assert.deepEqual([same.waiting, same.limit], [0, null])
  assert.ok(part.batch.quotes[0]!.items.some((item) => item.id === empty || item.id === older))
  await assert.rejects(refresh.preview(owner, a, { olderThanDays: 5 }))
  // An own account at the supplier counts with its exposure, although nothing is charged here.
  const site = WorkspaceId.parse(a)
  assert.deepEqual(affordable(site, { ...rates, channel: 'selfhost' }, [], 5), [])
})

await test('only who may buy gets a preview, and never for a foreign website', async () => {
  await using w = await garden()
  const { t, a, refresh } = w
  const { b, reader, other, owner } = t.site.fixture
  await assert.rejects(refresh.preview(reader, a, {}), code('forbidden'))
  await assert.rejects(refresh.preview(other, a, {}), code('not_found'))
  assert.equal((await refresh.preview(owner, b, {})).total, 0)
})
