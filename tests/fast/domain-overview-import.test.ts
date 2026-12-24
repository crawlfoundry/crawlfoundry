import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DomainSnapshot,
  DocumentInfo,
  Stored,
  type DomainKeyword,
} from '@crawlfoundry/contracts/documents'
import {
  changedPage,
  keywordGroups,
  landingPages,
  pageTransitions,
  rankProfile,
} from '../../apps/web/src/domain-overview-data.ts'
import {
  authorityGap,
  bestHit,
  comparableSnapshot,
  historyEntry,
  skippedMonths,
  snapshotRows,
  type SnapshotReading,
} from '../../apps/web/src/domain-overview-snapshot-data.ts'
import { translator } from '../../apps/web/src/messages.ts'

const scope = {
  kind: 'domainSnapshot',
  domain: 'shop.example',
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
  origin: 'snapshot',
  date: '2026-03-04',
  depth: 30,
  partial: false,
  source: 'Import',
  sourceVersion: '1',
}
const authority = { name: 'Page scale', value: 15, max: 50 }
const target = { position: 6, absolute: 10, url: 'https://www.shop.example/rosen', authority }
const other = {
  position: 3,
  url: 'https://notshop.example/rosen',
  authority: { ...authority, value: 27 },
}
const term = { phrase: 'Rosen schneiden', organic: [other, target], traffic: 0, branded: false }
const current = DomainSnapshot.parse({ ...scope, rows: [term] })
const prior = DomainSnapshot.parse({
  ...scope,
  date: '2026-02-10',
  rows: [{ phrase: ' Rosen  SCHNEIDEN ', organic: [{ ...target, position: 9 }] }],
})

await test('a paid-only or unmeasured list cannot create an organic hit, a zero or an ad estimate', () => {
  const paid = { phrase: 'Angebot', paid: [target], traffic: 530 }
  assert.equal(bestHit(paid, scope.domain, 'organic'), undefined)
  assert.equal(bestHit({ ...paid, organic: [] }, scope.domain, 'organic'), null)
  assert.equal(bestHit(term, scope.domain, 'organic'), target)
  assert.equal(bestHit(term, 'op.example', 'organic'), null)
  const snapshot = DomainSnapshot.parse({
    ...scope,
    rows: [term, paid, { phrase: 'Unbekannt', organic: [target], paid: [] }],
  })
  const organic = snapshotRows(snapshot, null, 'organic')
  const ads = snapshotRows(snapshot, null, 'paid')
  assert.deepEqual(
    organic.map((r) => [r.position, r.traffic]),
    [
      [6, 0],
      [6, null],
    ],
  )
  assert.deepEqual(
    ads.map((r) => [r.position, r.traffic]),
    [
      [6, null],
      [null, null],
    ],
  )
  const [page] = landingPages(organic)
  assert.ok(page)
  assert.deepEqual([page.traffic, page.trafficCount, page.clicks, page.estimated], [0, 1, null, 0])
  assert.equal(landingPages(ads)[0]?.traffic, null)
  for (const rows of [organic, ads]) {
    const groups = keywordGroups(rankProfile(rows, 0), translator('en'))
    assert.ok(groups.every((g) => g.id !== 'new' && g.id !== 'lost' && g.id !== 'ai'))
    if (rows === ads)
      assert.ok(groups.every((g) => !g.id.startsWith('traffic') && g.id !== 'opportunities'))
  }
})

await test('a missing domain in a sparse list is distinct from a checked absence in every group', () => {
  const rows = snapshotRows(
    {
      ...current,
      rows: [term, { phrase: 'Offen', organic: [other] }, { phrase: 'Geprüft', organic: [] }],
    },
    null,
    'organic',
  )
  const profile = rankProfile(rows, 0)
  assert.equal(profile.checked, 2)
  assert.equal(profile.hits, 1)
  assert.equal(profile.bands.missing, 1)
  const groups = keywordGroups(profile, translator('de'))
  const terms = (id: string) => groups.find((group) => group.id === id)?.rows.map((row) => row.phrase)
  assert.deepEqual(terms('hits'), [term.phrase])
  assert.deepEqual(terms('unknown'), ['Offen'])
  assert.deepEqual(terms('missing'), ['Geprüft'])
})

await test('depth constrains visible position ranges and preserves an explicitly checked zero', () => {
  const rows = snapshotRows(
    { ...current, depth: 3, rows: [{ phrase: 'Rosen', organic: [] }] },
    null,
    'organic',
  )
  const report = rankProfile(rows, 0)
  assert.deepEqual(
    report.groups.map((group) => group.label),
    ['#1', '2–3'],
  )
  assert.equal(report.hits, 0)
  assert.equal(
    keywordGroups(report, translator('de')).some(({ id }) => id === 'opportunities'),
    false,
  )
  const clipped = rankProfile(snapshotRows({ ...current, depth: 12 }, null, 'organic'), 0)
  assert.equal(clipped.groups.at(-1)?.label, '11–12')
})

await test('the series must match on the selected domain, market, source, version, depth and origin', () => {
  assert.equal(comparableSnapshot(current, prior), prior)
  assert.equal(snapshotRows(current, prior, 'organic')[0]?.movement, 3)
  for (const patch of [
    { domain: 'blog.shop.example' },
    { source: 'Other' },
    { sourceVersion: '2' },
    { origin: 'history' },
    { depth: 29 },
    { date: scope.date },
    { date: '2026-05-01' },
    { partial: true },
    { market: { ...scope.market, device: 'mobile' } },
    { market: { ...scope.market, location: 'Berlin' } },
    { market: { ...scope.market, language: 'en' } },
    { market: { ...scope.market, market: 'AT' } },
  ]) {
    const comparison = DomainSnapshot.parse({ ...prior, ...patch })
    assert.equal(comparableSnapshot(current, comparison), null)
    assert.equal(snapshotRows(current, comparison, 'organic')[0]?.movement, null)
  }
  assert.equal(snapshotRows({ ...current, partial: true }, prior, 'organic')[0]?.movement, null)
})

await test('entry and loss need checked absence, not missing terms, channels or sparse lists of other sites', () => {
  const phrase = term.phrase
  const dense = Array.from({ length: scope.depth }, (_, i) => ({ ...other, position: i + 1 }))
  function changes(row: DomainKeyword) {
    return [
      snapshotRows(current, { ...prior, rows: [row] }, 'organic')[0]?.movement,
      snapshotRows({ ...current, rows: [row] }, prior, 'organic')[0]?.movement ?? null,
    ]
  }
  for (const row of [
    { phrase, organic: [] },
    { phrase, organic: dense },
  ])
    assert.deepEqual(changes(row), ['new', 'lost'])
  for (const row of [
    { phrase, paid: [target] },
    { phrase, organic: [other] },
    { ...term, phrase: 'Anderes Keyword' },
  ])
    assert.deepEqual(changes(row), [null, null])
})

await test('a shortened address counts as found, but is neither the start page nor a change of page', () => {
  const cut = { ...target, url: 'https://www.shop.example/', cut: true as const }
  const list = (organic: DomainKeyword['organic'], earlier: DomainKeyword['organic']) =>
    snapshotRows(
      { ...current, rows: [{ phrase: 'konto', organic }] },
      { ...prior, rows: [{ phrase: 'konto', organic: earlier }] },
      'organic',
    )
  const counts = (rows: SnapshotReading[]) => pageTransitions(rows).map((group) => group.rows.length)
  assert.deepEqual(counts(list([cut], [])), [0, 1, 0])
  assert.deepEqual(counts(list([], [cut])), [0, 0, 1])
  for (const [now, before] of [
    [cut, target],
    [target, cut],
  ]) {
    const rows = list([now!], [before!])
    assert.deepEqual(counts(rows), [0, 0, 0])
    assert.ok(!rows.some(changedPage))
  }
  assert.deepEqual(landingPages(list([cut], [cut])), [])
})

await test('SERP and authority evidence retain unknown ownership and use only equivalent page scales', () => {
  const row = DomainSnapshot.parse({
    ...scope,
    rows: [{ ...term, features: { ai: 'present', snippet: 'absent', local: 'unknown' } }],
  })
  const [first] = snapshotRows(row, null, 'organic')
  assert.ok(first)
  assert.equal(first.entry.features?.ai, 'present')
  assert.equal(authorityGap(first, scope.domain)?.value, 12)
  const groups = keywordGroups(rankProfile([first], 0), translator('de'))
  assert.equal(groups.find((g) => g.id === 'ai')?.rows.length, 1)
  assert.equal(groups.find((g) => g.id === 'nonbrand')?.rows.length, 1)
  assert.ok(groups.every((g) => g.id !== 'local' && g.id !== 'snippet'))
  for (const competitor of [
    { ...other, authority: { ...authority, name: 'Domain scale' } },
    { ...other, authority: { ...authority, max: 100 } },
    { ...other, url: target.url },
  ]) {
    const next: SnapshotReading = {
      ...first,
      entry: { ...first.entry, organic: [competitor, target] },
    }
    assert.equal(authorityGap(next, scope.domain), null)
  }
})

await test('history reads match workspace, exact document and the indexed observation, leaving calendar gaps visible', () => {
  const item = DocumentInfo.parse({
    workspaceId: crypto.randomUUID(),
    id: crypto.randomUUID(),
    version: 1,
    kind: 'domainSnapshot',
    title: 'Import',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    snapshot: {
      domain: scope.domain,
      market: scope.market,
      date: scope.date,
      source: scope.source,
      sourceVersion: '1',
      origin: scope.origin,
      depth: scope.depth,
      partial: false,
    },
  })
  const doc = Stored.parse({ ...item, body: current })
  assert.deepEqual(historyEntry(item.workspaceId, item, doc), current)
  for (const changed of [
    { ...doc, id: DocumentInfo.shape.id.parse(crypto.randomUUID()) },
    { ...doc, version: 2 },
    { ...doc, body: prior },
    { ...doc, body: { ...current, partial: true } },
    { ...doc, body: { ...current, sourceVersion: '2' } },
  ])
    assert.equal(historyEntry(item.workspaceId, item, changed), null)
  assert.equal(historyEntry(crypto.randomUUID(), item, doc), null)
  assert.equal(skippedMonths('2026-01-10', '2025-11-30'), 1)
  assert.equal(skippedMonths('2026-01-10', '2025-12-01'), 0)
  assert.equal(skippedMonths('2026-03-30', '2026-03-17'), 0)
})
