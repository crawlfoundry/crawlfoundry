import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Connection } from '@crawlfoundry/contracts/sources'
import { AuditSummary } from '@crawlfoundry/contracts/audit'
import { Library } from '@crawlfoundry/contracts/keywords'
import { translator } from '../../apps/web/src/messages.ts'
import { missingAreas, overviewTiles } from '../../apps/web/src/overview-data.ts'

const t = translator('de')

await test('only admitted tools appear and unavailable visitor counts stay unknown', () => {
  const site = { latest: null, modules: ['monitoring' as const] }
  const empty = {}
  assert.deepEqual(Object.keys(overviewTiles(t, 'de', site, empty)), ['monitoring', 'audit'])
  assert.deepEqual(missingAreas(overviewTiles(t, 'de', site, empty)), ['audit', 'monitoring'])
  const traffic = Connection.parse({
    id: crypto.randomUUID(),
    provider: 'cloudflare',
    target: 'garden',
    label: 'garten.example',
    restored: false,
    createdAt: 1,
    attemptedAt: 2,
    fetchedAt: 2,
    receivedAt: null,
    loading: false,
    failure: null,
    snapshot: {
      kind: 'traffic',
      groupMetric: 'views',
      live: null,
      vitals: null,
      groups: {},
      current: {
        period: { from: '2026-03-31', to: '2026-04-01' },
        days: [],
        values: { visitors: null, visits: 0, views: null, bounce: null, duration: null },
      },
      previous: null,
    },
  })
  const data = { traffic }
  const card = overviewTiles(t, 'de', site, data).monitoring
  assert.ok(card && typeof card !== 'string')
  assert.equal(card.value, null)
  assert.deepEqual(card.rows, [])
  assert.ok(traffic.snapshot?.kind === 'traffic')
  traffic.snapshot.groups.channel = ['Organic Search', 'Direct Entry', 'Search Engines'].map((name) => ({
    name,
    value: 1,
    before: null,
    share: null,
  }))
  const grouped = overviewTiles(t, 'de', site, data).monitoring
  assert.ok(grouped && typeof grouped !== 'string')
  assert.equal(grouped.rowUnit, 'Seitenaufrufe')
  assert.deepEqual(
    grouped.rows.map(([name]) => name),
    ['Organische Suche', 'Direkt', 'Suchmaschinen'],
  )
  assert.doesNotMatch(JSON.stringify(overviewTiles(t, 'de', site, data)), /Google Ads|e-bike|Noindex/)
})

await test('a linked property awaiting search data shows neither invented clicks nor an error', () => {
  const site = { latest: null, modules: ['googleSearch' as const] }
  const search = Connection.parse({
    id: crypto.randomUUID(),
    provider: 'gsc',
    target: 'sc-domain:garden.example',
    label: 'garden.example',
    restored: false,
    createdAt: 1,
    attemptedAt: 2,
    fetchedAt: null,
    receivedAt: null,
    loading: false,
    failure: 'empty',
    snapshot: null,
  })
  const data = { search }
  assert.equal(overviewTiles(t, 'de', site, data).googleSearch, t('ovFirstGoogle'))
  assert.ok(!missingAreas(overviewTiles(t, 'de', site, data)).includes('googleSearch'))
})

await test('a completed audit reports its measured pages and findings, with no synthetic score', () => {
  const latest = AuditSummary.parse({
    auditId: crypto.randomUUID(),
    workspaceId: crypto.randomUUID(),
    domain: 'garten.example',
    revision: 1,
    source: 'export',
    checkedAt: 1,
    pageLimit: 25,
    pagesChecked: 3,
    findingCount: 5,
    warningCount: 3,
    coverage: 'partial',
    nextAction: 'review_findings',
  })
  const site = { latest }
  const data = {}
  const tile = overviewTiles(t, 'de', site, data).audit
  assert.ok(tile && typeof tile !== 'string')
  assert.equal(tile.value, 5)
  assert.equal(tile.note, 'Ausschnitt')
  assert.deepEqual(
    tile.rows.map((row) => row[1]),
    [2, 3, 3],
  )
})

await test('a failed read counts neither as set up nor as missing, and rankings follow saved keywords', () => {
  const modules = ['keywords' as const, 'competition' as const]
  const site = { latest: null, modules }
  const failed = overviewTiles(t, 'de', site, { unavailable: ['keywords'] })
  assert.equal(failed.keywords, t('scFailed'))
  assert.deepEqual(missingAreas(failed), ['audit', 'competition'])
  assert.deepEqual(missingAreas(overviewTiles(t, 'de', site, {})), [
    'audit',
    'keywords',
    'rankings',
    'competition',
  ])
  const saved = { audit: null, keywords: { value: 3, unit: '', rows: [] }, rankings: null }
  assert.deepEqual(missingAreas(saved), ['rankings', 'audit'])
})

await test('the rankings tile colours no change while a loss is not confirmed', () => {
  const at = Date.UTC(2026, 11, 20)
  const measured = (organic: number, observedAt: number) => ({
    source: 'provider',
    observedAt,
    depth: 10,
    absolute: organic,
    organic,
    url: 'https://garden.example/',
  })
  const row = (
    phrase: string,
    before: number,
    now: number,
    doubt?: 'checking' | 'open' | 'shallow',
  ) => ({
    id: crypto.randomUUID(),
    phrase,
    market: 'DE',
    language: 'de',
    device: 'mobile',
    engine: 'google',
    location: null,
    tracked: true,
    lists: [],
    tags: [],
    source: 'csv',
    topic: null,
    createdAt: at,
    updatedAt: at,
    version: 1,
    metrics: null,
    position: measured(now, at + 2),
    previous: measured(before, at + 1),
    ...(doubt && { doubt: { state: doubt, observedAt: at + 3, depth: 10 } }),
  })
  const tile = (...items: ReturnType<typeof row>[]) => {
    const rankings = Library.parse({
      workspaceId: crypto.randomUUID(),
      revision: 1,
      total: items.length,
      tracked: items.length,
      withMetrics: 0,
      withSerp: items.length,
      topTen: items.length,
      unconfirmed: 0,
      lists: [],
      items,
      page: 1,
      costCents: 0,
    })
    const site = { latest: null, modules: ['keywords' as const] }
    const { rankings: card } = overviewTiles(t, 'de', site, { keywords: rankings, rankings })
    assert.ok(card && typeof card !== 'string')
    return card.rows.map((cells) => [cells[0], cells[2]])
  }
  assert.deepEqual(tile(row('Offen', 9, 2, 'open'), row('Wird geprüft', 2, 9, 'checking')), [
    ['Offen', undefined],
    ['Wird geprüft', undefined],
  ])
  assert.deepEqual(tile(row('Kurze Liste', 6, 4, 'shallow'), row('Gefallen', 3, 5)), [
    ['Kurze Liste', 'teal'],
    ['Gefallen', 'red'],
  ])
})
