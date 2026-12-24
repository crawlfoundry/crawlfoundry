import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/documents'
import {
  distribution,
  domainComparison,
  gapRivals,
  inScope,
  movement,
  standing,
} from '../../apps/web/src/domains-data.ts'
import { snapshotComparison, weakerPage } from '../../apps/web/src/domains-snapshot-data.ts'

const domains = ['garten.example', 'shop.example', 'magazin.example']
const authority = { name: 'Seitenwert', value: 50, max: 100 }
const shop = { position: 2, absolute: 4, url: 'https://blog.shop.example/rosen', authority }
const own = { position: 12, url: 'https://garten.example/rosen', authority: { ...authority, value: 20 } }
const stats = {
  volume: 0,
  intent: 'commercial',
  cpc: null,
  competition: null,
  difficulty: null,
  trend: [],
}
const snapshot = DomainSnapshot.parse({
  kind: 'domainSnapshot',
  domain: domains[1],
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
  date: '2026-03-05',
  source: 'Fachindex',
  sourceVersion: '1',
  origin: 'snapshot',
  partial: false,
  depth: 20,
  rows: [
    {
      phrase: 'Rosen schneiden',
      branded: false,
      stats,
      traffic: 0,
      organic: [shop, { ...shop, position: 5, absolute: 6 }, own],
    },
    { phrase: 'Markenrosen', branded: true, traffic: 12, organic: [shop], paid: [] },
    { phrase: 'Rosen kaufen', paid: [{ position: 1, url: 'https://shop.example/angebot' }] },
    {
      phrase: 'Rosen gießen',
      organic: [
        { position: 1, url: 'https://ratgeber.example/a' },
        { position: 4, url: 'https://ratgeber.example/b' },
      ],
    },
  ],
})
const previous = DomainSnapshot.parse({
  ...snapshot,
  date: '2026-02-25',
  rows: [
    { phrase: 'ROSEN schneiden', organic: [{ ...shop, position: 8, absolute: 9 }, own] },
    { phrase: 'Markenrosen', paid: [shop] },
    { phrase: 'Rosen kaufen', organic: [] },
  ],
})

await test('imports keep paid results, checked absences, unmeasured channels and domain traffic separate', () => {
  const organic = snapshotComparison(snapshot, previous, domains, 'organic')
  assert.equal(organic.total, 4)
  assert.equal(organic.rows.length, 3)
  assert.deepEqual(
    organic.rows.map((row) => row.latest.ranks),
    [
      [12, 2, null],
      [null, 2, null],
      [null, null, null],
    ],
  )
  assert.deepEqual(
    organic.rows.map((row) => row.traffic),
    [0, 12, undefined],
  )
  assert.deepEqual(organic.paid, [
    { checked: 1, found: 0 },
    { checked: 2, found: 1 },
    { checked: 1, found: 0 },
  ])
  assert.deepEqual(organic.suggestions, [{ domain: 'ratgeber.example', keywords: 1 }])
  assert.equal(domainComparison(organic).matches, 3)
  assert.equal(domainComparison(organic).paired, 1)
  const [first, second] = organic.rows
  assert.ok(first && second)
  assert.equal(movement(first, 1), 6)
  assert.equal(first.latest.hits[1]?.absolute, 4)
  assert.equal(weakerPage(first.latest.hits[0], first.latest.hits[1]), true)
  assert.equal(movement(second, 1), null)
  assert.equal(inScope(second, 'dmRivalExclusive', 1), false)
  const paid = snapshotComparison(snapshot, previous, domains, 'paid')
  assert.deepEqual(
    paid.rows.map((row) => row.latest.ranks),
    [
      [null, null, null],
      [null, 1, null],
    ],
  )
  assert.deepEqual(
    paid.rows.map((row) => movement(row, 1)),
    ['lost', null],
  )
  assert.ok(paid.rows.every((row) => row.traffic === undefined))
  assert.equal(domainComparison(paid).matches, 1)
  const branded = snapshotComparison(snapshot, null, domains, 'organic', 'brand')
  assert.deepEqual(
    branded.rows.map((row) => row.phrase),
    ['Markenrosen'],
  )
  assert.deepEqual(
    snapshotComparison(snapshot, null, domains, 'organic', 'generic', 'commercial').rows.map(
      (row) => row.phrase,
    ),
    ['Rosen schneiden'],
  )
  assert.deepEqual(
    snapshotComparison(snapshot, null, domains, 'organic', 'unknown').rows.map((row) => row.phrase),
    ['Rosen gießen'],
  )
  assert.equal(snapshotComparison(snapshot, null, domains, 'paid', 'generic').rows.length, 0)
})

await test('a shortened address stays a position without a page', () => {
  const organic = [{ ...own, url: 'https://garten.example/', cut: true as const }]
  const [row] = snapshotComparison(
    { ...snapshot, rows: [{ phrase: 'konto', organic }] },
    null,
    domains,
    'organic',
  ).rows
  assert.deepEqual([row?.latest.ranks[0], row?.latest.urls[0]], [12, null])
  assert.equal(row?.latest.hits[0]?.cut, true)
})

await test('partial or unrelated imports cannot establish a trend or a lost position', () => {
  const partial = { ...snapshot, partial: true, total: 35 }
  const candidates: DomainSnapshot[] = [
    { ...previous, partial: true },
    { ...previous, date: snapshot.date },
    { ...previous, origin: 'history' },
    { ...previous, domain: 'another.example' },
    { ...previous, depth: 30 },
    { ...previous, source: 'Different' },
    { ...previous, sourceVersion: '2' },
    { ...previous, market: { ...previous.market, device: 'mobile' } },
    { ...previous, market: { ...previous.market, location: 'Wien' } },
  ]
  for (const prior of candidates)
    assert.equal(snapshotComparison(snapshot, prior, domains, 'organic').prior, null)
  const results = snapshotComparison(partial, previous, domains, 'paid')
  assert.ok(results.rows.every((row) => !row.prior))
  assert.ok(domainComparison(results).domains.every((row) => row.trend === null))
})

await test('a page weakness requires two comparable scores and a higher-ranking competitor', () => {
  assert.equal(weakerPage(own, shop), true)
  assert.equal(weakerPage(own, { ...shop, position: 14 }), false)
  assert.equal(weakerPage(own, { ...shop, authority: { ...authority, name: 'Andere Skala' } }), false)
  assert.equal(weakerPage(own, { ...shop, authority: { ...authority, max: 80 } }), false)
  assert.equal(weakerPage(own, { ...shop, authority: { ...authority, value: 5 } }), false)
  assert.equal(weakerPage(null, shop), false)
  assert.equal(weakerPage(own, undefined), false)
})

await test('a sparse foreign hit proves neither a lost ranking nor a complete top-ten denominator', () => {
  const phrase = 'Rosenpflege'
  const last = { ...previous, rows: [{ phrase, organic: [shop, own] }] }
  const sparse = snapshotComparison(
    { ...snapshot, rows: [{ phrase, organic: [shop] }] },
    last,
    domains,
    'organic',
  )
  const [term] = sparse.rows
  assert.ok(term)
  assert.equal(movement(term, 0), null)
  assert.equal(movement(term, 1), 0)
  assert.equal(standing(term.latest, 1), 'dmUncertain')
  assert.equal(inScope(term, 'dmUncertain', 1), true)
  assert.equal(inScope(term, 'dmOnlyRival', 1), false)
  assert.equal(inScope(term, 'dmOnlyUs', 1), false)
  assert.equal(inScope(term, 'dmNeither', 2), false)
  assert.equal(inScope(term, 'dmAnyRival', 1), false)
  assert.deepEqual(gapRivals(term), [])
  assert.equal(distribution(sparse.rows, 0).missing, 0)
  const [garden, rival] = domainComparison(sparse).domains
  assert.equal(garden?.checked, 0)
  assert.equal(garden?.share, null)
  assert.equal(rival?.gaps, null)
  assert.equal(rival?.shared, null)
  assert.equal(rival?.overlap, null)
  assert.equal(garden?.trend, null)
  assert.equal(garden?.top10Base, 0)
  assert.equal(rival?.top10Base, 1)
  assert.deepEqual(rival?.trend, { before: 1, now: 1 })
  const checked = snapshotComparison(
    { ...snapshot, rows: [{ phrase, organic: [] }] },
    last,
    domains,
    'organic',
  )
  assert.equal(domainComparison(checked).domains[0]?.top10Base, 1)
  assert.deepEqual(domainComparison(checked).domains[0]?.trend, { before: 1, now: 0 })
})

await test('overlap excludes unknown pairs and only complete evidence establishes exclusivity', () => {
  const first = { ...shop, position: 1 }
  const second = { ...own, position: 2 }
  const other = { position: 2, url: 'https://other.example/rosen' }
  const data = snapshotComparison(
    DomainSnapshot.parse({
      ...snapshot,
      depth: 2,
      rows: [
        { phrase: 'Allein', organic: [first, other] },
        { phrase: 'Zusammen', organic: [first, second] },
        { phrase: 'Offen', organic: [first] },
        { phrase: 'Offener Wettbewerb', organic: [second] },
        { phrase: 'Ohne Treffer', organic: [] },
      ],
    }),
    null,
    domains,
    'organic',
  )
  const [exclusive, shared, sparse, ownOnly, neither] = data.rows
  assert.ok(exclusive && shared && sparse && ownOnly && neither)
  assert.equal(inScope(exclusive, 'dmRivalExclusive', 1), true)
  assert.equal(inScope(exclusive, 'dmOnlyRival', 1), true)
  assert.equal(inScope(exclusive, 'dmAnyRival', 1), true)
  assert.equal(inScope(shared, 'dmShared', 1), true)
  assert.equal(inScope(sparse, 'dmRivalExclusive', 1), false)
  assert.equal(inScope(ownOnly, 'dmOwnExclusive', 1), false)
  assert.equal(inScope(ownOnly, 'dmOnlyUs', 1), false)
  assert.equal(inScope(neither, 'dmNeither', 1), true)
  const [garden, rival] = domainComparison(data).domains
  assert.equal(garden?.checked, 4)
  assert.equal(rival?.checked, 4)
  assert.equal(rival?.gaps, 1)
  assert.equal(rival?.shared, 1)
  assert.equal(rival?.overlap, 0.5)
  const reversed = domainComparison(data, 1).domains[0]
  assert.equal(reversed?.gaps, 0)
  assert.equal(reversed?.overlap, 0.5)
})
