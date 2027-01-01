// Both suppliers of keyword figures behind one interface: price, request, receipt and values.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Keyword, KeywordId } from '@crawlfoundry/contracts/keywords'
import {
  keywordMetricSupplies,
  seRankingSource,
} from '../../packages/core/src/providers/keyword-supplies.ts'
import { readDomain } from '../../packages/core/src/providers/domain-supplies.ts'
import { readIdeas } from '../../packages/core/src/providers/keyword-idea-supplies.ts'
import { readLinks } from '../../packages/core/src/providers/link-supplies.ts'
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

await test('SE Ranking distinguishes explicit null lists from a broken envelope', () => {
  const links = { domain: 'shop.example', part: 'anchors', day: '2026-01-01', limit: 5 } as const
  const ideas = { product: 'relatedKeywords', keyword: 'Rose', limit: 5 } as const
  assert.deepEqual(readDomain('keywords', answered(null)), { value: [], skipped: 0 })
  const hit = { keyword: 'Rose', position: 1, volume: null }
  const domain = readDomain('keywords', answered([hit]))
  assert.ok(Array.isArray(domain?.value) && domain.value.length === 1)
  assert.deepEqual(readLinks(links, answered({ anchors: null })), { rows: [], skipped: 0 })
  const anchors = [{ anchor: 'Rose', backlinks: 1 }]
  assert.deepEqual(readLinks(links, answered({ total_count: null, anchors }))?.rows, anchors)
  assert.deepEqual(readIdeas(ideas, answered({ keywords: null })), { ideas: [], unreadable: 0 })
  const keywords = [{ keyword: 'Rose', volume: 5 }]
  assert.equal(readIdeas(ideas, answered({ total_count: null, keywords }))?.ideas.length, 1)
  for (const invalid of [{}, { error: 1 }]) {
    assert.equal(readLinks(links, answered(invalid)), null)
    assert.equal(readIdeas(ideas, answered(invalid)), null)
    assert.equal(readDomain('keywords', answered(invalid)), null)
  }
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
  const absent = { is_data_found: false, keyword: 'hochbeet', volume: null }
  assert.equal(seranking.read(request, answered([absent]))?.[0]?.state, 'empty')
  assert.equal(seranking.read(request, answered([]))?.[0]?.state, 'failed')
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
