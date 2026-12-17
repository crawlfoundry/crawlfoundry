import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import { Comparison, rivalLimit } from '@crawlfoundry/contracts/keywords'
import { matrixRows } from '../../apps/web/src/domains-matrix-data.ts'
import { comparisonGroup, overviewRivals } from '../../apps/web/src/domains-rival-data.ts'
import { snapshotComparison } from '../../apps/web/src/domains-snapshot-data.ts'

const own = 'garten.example'
const shop = 'shop.example'
const guide = 'ratgeber.example'
const domains = [own, shop, guide]
const current = DomainSnapshot.parse({
  kind: 'domainSnapshot',
  domain: shop,
  market: { engine: 'google', market: 'AT', language: 'de', device: 'mobile', location: 'Wien' },
  date: '2026-03-05',
  source: 'Testindex',
  origin: 'snapshot',
  partial: false,
  depth: 4,
  rows: [
    {
      phrase: 'Rosen',
      organic: [
        { position: 1, url: 'https://shop.example/neu' },
        { position: 2, url: 'https://garten.example/' },
        { position: 3, url: 'https://ratgeber.example/a' },
        { position: 4, url: 'https://ratgeber.example/b' },
      ],
    },
    { phrase: 'Tulpen', organic: [{ position: 2, url: 'https://shop.example/tulpen' }] },
    { phrase: 'Ohne Treffer', organic: [] },
    { phrase: 'Anzeige', paid: [{ position: 1, url: 'https://anzeigen.example/' }] },
  ],
})
const previous = DomainSnapshot.parse({
  ...current,
  date: '2026-03-01',
  rows: [
    {
      phrase: 'ROSEN',
      organic: [
        { position: 1, url: 'https://garten.example' },
        { position: 3, url: 'https://shop.example/alt' },
      ],
    },
    {
      phrase: 'Tulpen',
      organic: [
        { position: 1, url: 'https://garten.example/tulpen' },
        { position: 2, url: 'https://shop.example/tulpen' },
      ],
    },
    { phrase: 'Ohne Treffer', organic: [{ position: 1, url: 'https://ratgeber.example/' }] },
  ],
})

// A comparison link holds as many competitors as the page can show (rivalLimit).
await test('comparison links contain at most rivalLimit distinct public hosts without nested scopes', () => {
  const selection = [
    shop,
    guide,
    ...Array.from({ length: rivalLimit - 2 }, (_, i) => 'rival' + i + '.example'),
  ]
  assert.deepEqual(comparisonGroup(selection.join(',').toUpperCase(), own), selection)
  for (const invalid of [
    '',
    own,
    'blog.garten.example',
    shop + ',' + shop,
    shop + ',blog.' + shop,
    selection.join(',') + ',extra.example',
    '127.0.0.1',
    'intranet.internal',
    'https://shop.example/',
    'user@example.net',
    'example.org/de',
    'example.org?q=privat',
    'example.org,',
  ])
    assert.equal(comparisonGroup(invalid, own), null)
})

await test('organic coverage, shared keywords and comparable pairs use distinct denominators', () => {
  const result = overviewRivals(current, own)
  assert.equal(result.reference, own)
  assert.equal(result.total, 3)
  assert.deepEqual(
    result.points.map((row) => row.domain),
    [shop, guide],
  )
  const [first, second] = result.points
  assert.ok(first && second)
  assert.deepEqual(
    [first.found, first.checked, first.shared, first.union, first.pairSize],
    [2, 3, 1, 1, 2],
  )
  assert.deepEqual([second.found, second.checked, second.shared, second.union], [1, 2, 1, 1])
  const sparse = overviewRivals({ ...current, rows: current.rows.slice(1, 2) }, own)
  assert.equal(sparse.points[0]?.shared, null)
  assert.equal(sparse.points[0]?.pairSize, 0)
  assert.equal(sparse.points[0]?.found, 1)
  assert.equal(overviewRivals(current, shop).reference, shop)
})

await test('a rank matrix only claims URL changes between two scoped observations of the same host', () => {
  const data = snapshotComparison(current, previous, domains, 'organic')
  const [first, sparse, absent] = matrixRows(data)
  assert.ok(first && sparse && absent)
  assert.deepEqual(first.cells[1]?.change, {
    from: 'https://shop.example/alt',
    to: 'https://shop.example/neu',
  })
  assert.equal(first.cells[0]?.change, null)
  assert.equal(first.cells[2]?.before, undefined)
  assert.equal(sparse.cells[0]?.now, undefined)
  assert.equal(sparse.cells[0]?.change, null)
  assert.equal(absent.cells[2]?.now, null)
  assert.equal(absent.cells[2]?.change, null)
  assert.deepEqual(
    matrixRows(snapshotComparison(current, { ...previous, partial: true }, domains, 'organic')),
    [],
  )
  assert.deepEqual(
    matrixRows(snapshotComparison(current, { ...previous, source: 'Andere' }, domains, 'organic')),
    [],
  )
  const row = data.rows[0]
  assert.ok(row?.prior)
  row.prior.urls[1] = 'https://notshop.example/falsch'
  assert.equal(matrixRows(data)[0]?.cells[1]?.change, null)
})

await test('suggestions count the current page and never assign a shared keyword to an unmeasured domain', () => {
  const data = Comparison.parse({
    workspaceId: crypto.randomUUID(),
    total: 250,
    domains: [own],
    rows: [
      {
        id: crypto.randomUUID(),
        phrase: 'Rosen',
        version: 1,
        volume: null,
        tracked: true,
        latest: { source: 'manual', observedAt: Date.now(), depth: 10, ranks: [2] },
        prior: null,
      },
    ],
    suggestions: [
      { domain: shop, shared: 1, keywords: 1, ahead: 1, behind: 0 },
      { domain: 'blog.shop.example', shared: 1, keywords: 1 },
      { domain: guide, keywords: 1 },
      { domain: 'invalid.example', keywords: 2 },
    ],
  })
  const { points, total } = overviewRivals(data, own)
  assert.equal(total, 1)
  assert.deepEqual(
    points.map((point) => point.domain),
    [shop, guide],
  )
  assert.equal(points[0]?.union, 1)
  assert.equal(points[0]?.pairSize, 1)
  assert.equal(points[1]?.shared, null)
})
