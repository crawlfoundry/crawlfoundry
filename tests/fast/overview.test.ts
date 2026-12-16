import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Connection } from '@crawlfoundry/contracts/sources'
import { AuditSummary } from '@crawlfoundry/contracts/audit'
import { translator } from '../../apps/web/src/messages.ts'
import { overviewMetrics, trend, change } from '../../apps/web/src/overview-metrics.ts'
import { overviewTiles } from '../../apps/web/src/overview-data.ts'

const t = translator('de')

await test('the overview never invents a baseline or draws across a gap in daily measurements', () => {
  assert.equal(change(19, 0), undefined)
  assert.equal(change(0, 5), -100)
  assert.equal(change(null, 4), undefined)
  assert.equal(change(6, 10, true), 4)
  const period = { from: '2026-03-31', to: '2026-04-01' }
  const day = { date: period.from, count: 0 }
  const last = { date: period.to, count: 2 }
  const read = (d: { count: number | null }) => d.count
  assert.deepEqual(trend({ period, days: [day, last] }, read), [0, 2])
  assert.deepEqual(trend({ period, days: [day] }, read), [])
  assert.deepEqual(trend({ period, days: [day, day] }, read), [])
  assert.deepEqual(trend({ period, days: [day, { ...last, count: null }] }, read), [])
})

await test('only admitted tools appear and unavailable visitor counts stay unknown', () => {
  const site = { latest: null, modules: ['monitoring' as const] }
  const empty = { sample: true }
  assert.deepEqual(Object.keys(overviewTiles(t, 'de', site, empty)), ['monitoring', 'audit'])
  assert.deepEqual(
    overviewMetrics(t, 'de', site, empty).map((m) => m.area),
    ['monitoring', 'audit'],
  )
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
  const data = { sample: false, traffic }
  const [kpi] = overviewMetrics(t, 'de', site, data)
  assert.equal(kpi?.title, 'Besuche')
  assert.equal(kpi?.value, 0)
  assert.equal(kpi?.change, undefined)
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
  const data = { sample: false, search }
  assert.equal(overviewTiles(t, 'de', site, data).googleSearch, t('ovFirstGoogle'))
  assert.equal(overviewMetrics(t, 'de', site, data)[0]?.value, null)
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
  const data = { sample: false }
  const metrics = overviewMetrics(t, 'de', site, data)
  assert.deepEqual(
    metrics.map((m) => [m.title, m.value]),
    [['Geprüfte Seiten', 3]],
  )
  const tile = overviewTiles(t, 'de', site, data).audit
  assert.ok(tile && typeof tile !== 'string')
  assert.equal(tile.value, 5)
  assert.equal(tile.note, 'Ausschnitt')
  assert.deepEqual(
    tile.rows.map((row) => row[1]),
    [2, 3, 3],
  )
})
