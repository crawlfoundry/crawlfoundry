// Both suppliers of keyword figures behind one interface: price, request, receipt and values.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Keyword, KeywordId } from '@crawlfoundry/contracts/keywords'
import {
  keywordMetricSupplies,
  seRankingSource,
} from '../../packages/core/src/providers/keyword-supplies.ts'
import { prepareKeywordData } from '../../packages/core/src/providers/keyword-data.ts'
import { exampleRates } from '../keyword-orders.ts'
import { metrics } from '../keyword-supplier.ts'
import { seRankingKey, seRankingStub } from '../seranking.ts'

const { dataforseo, seranking } = keywordMetricSupplies
const target = (phrase: string) => ({ id: KeywordId.parse(randomUUID()), phrase })
const answered = (rows: unknown) => ({ state: 'answered' as const, raw: JSON.stringify(rows) })

await test('the first supplier stays what it was behind the interface', async () => {
  const keyword = Keyword.parse({
    ...{ ...target('hochbeet'), topic: null, source: 'manual', lists: [], tracked: false, version: 1 },
    ...{ market: 'DE', language: 'de', device: 'desktop', location: null, engine: 'google' },
    ...{ createdAt: 1700000000000, updatedAt: 1700000000000 },
  })
  const request = { kind: 'metrics' as const, tag: randomUUID(), keywords: [keyword] }
  assert.deepEqual(dataforseo.quote({ count: 100 }, exampleRates()), { unit: 'USD', maximum: '0.51' })
  let raw = ''
  const batch = await dataforseo.submit((r) => Promise.resolve((raw = metrics(r))), request)
  assert.deepEqual(dataforseo.recover(request, raw), prepareKeywordData(request).recover(raw))
  assert.equal(dataforseo.read(request, batch)?.[0]?.metrics?.volume, 40)
  assert.equal(dataforseo.poll, null)
})

await test('the second supplier: credits, the balance as receipt and strict reading', async () => {
  assert.deepEqual(
    [1, 10, 11].map((count) => seranking.quote({ count }).maximum),
    ['100', '100', '110'],
  )
  assert.equal(seRankingSource('GB'), 'uk')
  assert.equal(seRankingSource('AT'), 'at')
  const request = { source: 'de', targets: [target('Hochbeet'), target('Kompost')] }
  const receipt = (before: number, after: number) => seranking.recover(request, { before, after })
  assert.deepEqual(receipt(500, 480), { carriedOut: true, units: 20 })
  assert.deepEqual(receipt(500, 500), { carriedOut: false, units: 0 })
  // Other work with the same account never raises what a request costs.
  assert.deepEqual(receipt(500, 100), { carriedOut: true, units: 100 })
  assert.deepEqual(receipt(500, 900), { carriedOut: false, units: 0 })

  const stub = seRankingStub(['Kompost'])
  const terms = { key: seRankingKey }
  const read = seranking.read(request, await seranking.submit(stub.send, request, terms))
  assert.deepEqual(
    read?.map(({ state, metrics: value }) => [state, value?.volume]),
    [
      ['complete', 900],
      ['empty', undefined],
    ],
  )
  // Months in order, no click price because its currency is not documented.
  assert.deepEqual(
    read?.[0]?.metrics?.trend.map(({ month }) => month),
    ['2026-10-01', '2026-11-01'],
  )
  assert.equal(read[0].metrics.cpc, null)
  assert.equal(read[0].metrics.intent, 'commercial')
  assert.deepEqual(read[0].metrics.additionalIntents, ['local'])
  const row = { is_data_found: true, keyword: 'hochbeet', volume: 0 }
  assert.equal(seranking.read(request, answered([row]))?.[0]?.metrics?.volume, 0)
  const figures = (intents?: unknown) =>
    seranking.read(request, answered([{ ...row, intents }]))?.[0]?.metrics
  for (const invalid of [undefined, null, 2, ['unknown', {}, 'constructor']]) {
    assert.equal(figures(invalid)?.volume, 0)
    assert.equal(figures(invalid)?.additionalIntents, undefined)
  }
  assert.deepEqual(figures(['I', 'N', 'I', 'L', 'N', 7])?.additionalIntents, ['navigational', 'local'])
  const localOnly = { is_data_found: true, keyword: row.keyword, intents: ['L'] }
  assert.equal(seranking.read(request, answered([localOnly]))?.[0]?.state, 'empty')
  // A term that is missing or unreadable stays open, a foreign one makes the answer worthless.
  assert.deepEqual(
    seranking.read(request, answered([{ ...row, difficulty: 400 }]))?.map(({ state }) => state),
    ['failed', 'failed'],
  )
  assert.equal(seranking.read(request, answered([{ ...row, keyword: 'fremd' }])), null)
  assert.equal(seranking.read(request, answered([row, row])), null)
  assert.equal(seranking.read(request, answered({ error: 1 })), null)
  for (const [next, state] of [
    [403, 'refused'],
    [500, 'lost'],
    ['lose', 'lost'],
  ] as const) {
    stub.next = next
    assert.equal((await seranking.submit(stub.send, request, terms)).state, state)
  }
})
