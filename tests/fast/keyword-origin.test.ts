import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  AddReading,
  ComparisonRow,
  Detail,
  Filter,
  ImportKeywords,
  Origin,
  KeywordRow,
  Position,
  Reading,
  ReadingInput,
} from '@crawlfoundry/contracts/keywords'
import { previousRank } from '@crawlfoundry/contracts/content-signals'
import { comparable } from '../../apps/web/src/domains-data.ts'
import {
  comparableRanks,
  originLabel,
  rankChange,
  readingLabel,
} from '../../apps/web/src/keyword-library-data.ts'
import { translator } from '../../apps/web/src/messages.ts'

const id = randomUUID()
const observedAt = Date.UTC(2026, 9, 14)
const hit = { absolute: 2, organic: 1, url: 'https://garten.example/' }
const metrics = {
  kind: 'metrics',
  observedAt,
  value: { volume: 0, difficulty: null, competition: null, intent: null, cpc: null, trend: [] },
}
const serp = { kind: 'serp', observedAt, value: { depth: 1, results: [{ ...hit, title: null }] } }
const fetched = { source: 'provider', costCents: null }
const market = { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null }
const term = { phrase: 'Rosen', topic: null }

await test('only read models can represent a provider result, with no attributed per-keyword price', () => {
  for (const data of [metrics, serp]) {
    for (const source of ['manual', 'file', 'provider']) {
      for (const costCents of [0, null, 2, undefined]) {
        const reading = { ...data, source, costCents }
        const writable = source !== 'provider' && costCents === 0
        const readable = writable || (source === 'provider' && costCents === null)
        assert.equal(Reading.safeParse(reading).success, readable)
        assert.equal(ReadingInput.safeParse(reading).success, writable)
        assert.equal(AddReading.safeParse({ id, reading }).success, writable)
        if (data.kind === 'metrics') {
          const batch = {
            ...market,
            list: null,
            source: 'csv',
            maximumCents: 0,
            tracked: true,
            entries: [{ ...term, metrics: reading }],
          }
          assert.equal(ImportKeywords.safeParse(batch).success, writable)
          assert.equal(ImportKeywords.safeParse({ ...batch, source: 'provider' }).success, false)
        }
      }
    }
  }
})

await test('provider measurements retain their origin in detail, history and comparison without changing the saved term', () => {
  const position = Position.parse({
    ...hit,
    source: 'provider',
    depth: 1,
    observedAt,
  })
  const previous = { ...position, source: 'manual' as const, observedAt: observedAt - 1000 }
  const entry = KeywordRow.parse({
    ...market,
    ...term,
    id,
    tracked: true,
    source: 'manual',
    version: 1,
    lists: [],
    createdAt: observedAt,
    updatedAt: observedAt,
    metrics: { ...metrics, ...fetched },
    position,
    previous,
    history: [position, previous],
  })
  const detail = Detail.parse({
    workspaceId: randomUUID(),
    revision: 1,
    entry,
    history: entry.history,
    results: { ...serp, ...fetched },
    metricsHistory: [entry.metrics],
    costCents: 0,
  })
  assert.equal(detail.entry.source, 'manual')
  assert.equal(detail.metricsHistory[0]?.costCents, null)
  assert.equal(detail.results?.costCents, null)
  assert.equal(previousRank(entry), null)
  assert.equal(rankChange(entry), null)
  assert.deepEqual(comparableRanks(detail.history), [1])
  const latest = { source: 'provider', observedAt, depth: 1, ranks: [1, null] }
  const prior = { ...latest, observedAt: previous.observedAt }
  const row = ComparisonRow.parse({
    id,
    phrase: term.phrase,
    version: 1,
    tracked: true,
    volume: 0,
    latest,
    prior,
  })
  assert.deepEqual(comparable(row), prior)
  assert.equal(
    comparable({ ...row, prior: { ...row.latest, observedAt: prior.observedAt, source: 'file' } }),
    null,
  )
  assert.equal(translator('de')(readingLabel(position.source)), 'Datenabruf')
  assert.equal(translator('en')(readingLabel(position.source)), 'Data retrieval')
})

await test('a saved keyword states where it was adopted while a previous row stays valid', () => {
  const saved = {
    ...market,
    ...term,
    id,
    tracked: false,
    source: 'manual',
    version: 0,
    lists: [],
    createdAt: observedAt,
    updatedAt: observedAt,
    metrics: null,
    position: null,
    previous: null,
  }
  for (const previous of [saved, { ...saved, adoptedAt: null }])
    assert.equal(KeywordRow.parse(previous).adoptedAt ?? null, null)
  const adopted = { ...saved, source: 'autocomplete', adoptedAt: observedAt }
  assert.equal(KeywordRow.parse(adopted).adoptedAt, observedAt)
  assert.equal(KeywordRow.safeParse({ ...adopted, normalized: 'rosen' }).success, false)
  assert.equal(KeywordRow.safeParse({ ...adopted, source: 'provider' }).success, false)
  const filter = { page: 1, order: 'phrase', desc: false }
  for (const origin of Origin.options) {
    assert.equal(Filter.safeParse({ ...filter, origin }).success, true)
    const batch = { ...market, list: null, source: origin, maximumCents: 0, tracked: false }
    assert.equal(
      ImportKeywords.safeParse({ ...batch, entries: [term] }).success,
      origin !== 'ideas',
      origin,
    )
    const [de, en] = (['de', 'en'] as const).map((locale) => translator(locale)(originLabel(origin)))
    assert.ok(de && en && de !== originLabel(origin) && en !== originLabel(origin), origin)
  }
  assert.equal(Filter.safeParse({ ...filter, origin: 'provider' }).success, false)
})
