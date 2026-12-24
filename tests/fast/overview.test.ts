import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Connection } from '@crawlfoundry/contracts/sources'
import { AuditSummary } from '@crawlfoundry/contracts/audit'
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
