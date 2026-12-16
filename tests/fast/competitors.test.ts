import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Comparison, ComparisonRow, Detail, Market } from '@crawlfoundry/contracts/keywords'
import {
  leadChange,
  matchesComparison,
  opportunities,
  rankedPages,
} from '../../apps/web/src/domains-data.ts'

const market = Market.parse({
  market: 'DE',
  language: 'de',
  device: 'desktop',
  engine: 'google',
  location: null,
})
const id = crypto.randomUUID()
const workspaceId = crypto.randomUUID()
const observedAt = 1700000000000
const phrase = 'Winterrosen'
const domains = ['garten.example', 'shop.example', 'wald.example']
const row = ComparisonRow.parse({
  id,
  phrase,
  version: 3,
  volume: null,
  tracked: false,
  latest: { observedAt, source: 'manual', depth: 4, ranks: [3, 2, null] },
  prior: { observedAt: observedAt - 1000, source: 'manual', depth: 4, ranks: [1, 3, null] },
})
const comparison = Comparison.parse({ workspaceId, domains, total: 1, rows: [row], suggestions: [] })
const results = [
  { url: 'https://shop.example/anzeige', organic: null },
  { url: 'https://keinshop.example/ratgeber', organic: 1 },
  { url: 'https://blog.shop.example/rosen', organic: 2 },
  { url: 'https://garten.example/rosen', organic: 3 },
  { url: 'https://shop.example/weitere', organic: 4 },
].map((hit, index) => ({ ...hit, absolute: index + 1, title: null }))
const detail = Detail.parse({
  workspaceId,
  revision: 7,
  costCents: 0,
  history: [],
  metricsHistory: [],
  entry: {
    ...market,
    id,
    phrase,
    source: 'manual',
    topic: null,
    lists: [],
    tracked: false,
    createdAt: observedAt,
    updatedAt: observedAt,
    version: 3,
    metrics: null,
    position: null,
    previous: null,
  },
  results: { kind: 'serp', source: 'manual', costCents: 0, observedAt, value: { depth: 4, results } },
})

await test('ranking pages show the best organic match for each domain and ignore ads or deceptive suffixes', () => {
  const projection = rankedPages(detail, comparison, row, market)
  assert.deepEqual(
    projection?.map((page) => page.hit?.url ?? null),
    [results[3]?.url, results[2]?.url, null],
  )
  assert.equal(projection?.[1]?.hit?.absolute, 3)
  assert.equal(projection?.[1]?.hit?.organic, 2)
  const duplicate = { ...comparison, rows: [row, row], total: 2 }
  assert.equal(
    matchesComparison(duplicate, { workspaceId, domain: 'garten.example' }, domains.slice(1)),
    false,
  )
})

await test('delayed or unrelated keyword evidence never enters a comparison', () => {
  for (const mismatch of [
    { version: 4 },
    { market: 'AT' },
    { language: 'en' },
    { device: 'mobile' },
    { location: 'Wien' },
    { id: crypto.randomUUID() },
    { phrase: 'Sommerrosen' },
  ]) {
    const variant = Detail.parse({ ...detail, entry: { ...detail.entry, ...mismatch } })
    assert.equal(rankedPages(variant, comparison, row, market), null)
  }
  for (const latest of [
    { ...row.latest, observedAt: observedAt + 1000 },
    { ...row.latest, source: 'file' as const },
    { ...row.latest, depth: 3 },
    { ...row.latest, ranks: [2, 3, null] },
    { ...row.latest, ranks: [3, null, null] },
  ])
    assert.equal(rankedPages(detail, comparison, { ...row, latest }, market), null)
  assert.equal(rankedPages({ ...detail, results: null }, comparison, row, market), null)
  assert.equal(
    rankedPages(
      { ...detail, workspaceId: crypto.randomUUID() as Detail['workspaceId'] },
      comparison,
      row,
      market,
    ),
    null,
  )
})

await test('opportunities use observed top-ten gaps, and changes of lead require two comparable rankings', () => {
  function term(own: number | null, other: number | null, volume: number | null) {
    return { ...row, volume, latest: { ...row.latest, depth: 20, ranks: [own, other] } }
  }
  const input = [
    term(null, 4, null),
    term(2, 7, 5000),
    term(18, 11, 1000),
    term(8, 3, 200),
    term(null, null, 7000),
    term(null, 10, 0),
    term(1, null, 500),
  ]
  assert.deepEqual(
    opportunities(input, 1).map((item) => item.volume),
    [200, 0, null],
  )
  assert.equal(leadChange(row, 1), 'dmLost')
  assert.ok(row.prior)
  assert.equal(
    leadChange(
      {
        ...row,
        prior: { ...row.prior, ranks: [3, 2, null] },
        latest: { ...row.latest, ranks: [1, 2, null] },
      },
      1,
    ),
    'dmWon',
  )
  assert.equal(leadChange({ ...row, prior: { ...row.prior, ranks: [null, 2, null] } }, 1), null)
  assert.equal(leadChange({ ...row, prior: { ...row.prior, source: 'file' } }, 1), null)
  assert.equal(leadChange({ ...row, prior: { ...row.prior, depth: 100 } }, 1), null)
})
