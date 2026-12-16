import { translator } from '../../apps/web/src/messages.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import { SourceState } from '@crawlfoundry/contracts/sources'
import {
  matchesFocus,
  overlappingQueries,
  positionBand,
  sameSearchReport,
  searchRows,
  localizeRows,
  selectRows,
} from '../../apps/web/src/search-performance-data.ts'

const values = { clicks: 30, impressions: 1400, position: 11 }
const previous = { clicks: 0, impressions: 120, position: 13 }
const term = { name: 'Rosen', clicks: 1, impressions: 200, position: 8, previous }
const garden = 'https://garten.example/rosen'
const florist = 'https://garten.example/rosen/'
const report = GoogleReport.parse({
  kind: 'search',
  partial: true,
  current: { period: { from: '2026-02-01', to: '2026-02-07' }, days: [], values },
  previous: { period: { from: '2026-01-25', to: '2026-01-31' }, days: [], values: previous },
  groups: { query: [term], page: [{ ...term, name: garden }], device: [{ ...term, name: 'DESKTOP' }] },
  queryPages: [
    { ...term, page: garden, clicks: 0, impressions: 100 },
    { ...term, page: florist, impressions: 70, previous: null },
    { ...term, name: 'rosen', page: garden, clicks: 10 },
    { ...term, name: 'Rosen Pflege', page: florist, previous: null },
    {
      ...term,
      name: 'Rosen Pflege',
      page: garden,
      clicks: 0,
      impressions: 0,
      position: null,
      previous: null,
    },
  ],
})
const overlaps = overlappingQueries(report)
const order = { column: 'impressions', descending: true }

await test('Google dimensions are readable in each locale while retaining the exact CSV identifiers', () => {
  const base = searchRows(report, 'query')[0]
  assert.ok(base)
  const rows = ['deu', 'USA', 'xxx'].map((name) => ({ ...base, name, id: name }))
  const local = localizeRows(rows, 'country', 'de', translator('de'))
  assert.deepEqual(
    local.map((r) => r.name),
    ['Deutschland', 'Vereinigte Staaten', 'xxx'],
  )
  assert.deepEqual(
    local.map((r) => r.id),
    ['deu', 'USA', 'xxx'],
  )
  assert.equal(localizeRows(rows, 'country', 'en', translator('en'))[0]?.name, 'Germany')
  assert.equal(
    localizeRows([{ ...base, name: 'image' }], 'type', 'de', translator('de'))[0]?.name,
    'Bilder',
  )
})

await test('query and page drilldowns use exact joint rows, never totals or guessed paths', () => {
  const { queryPages, ...without } = report
  assert.ok(queryPages)
  assert.deepEqual(searchRows(without, 'queryPage'), [])
  assert.deepEqual(overlaps, new Set(['Rosen']))
  const pinned = searchRows(report, 'queryPage', { field: 'query', value: 'Rosen' })
  assert.deepEqual(
    pinned.map((row) => [row.name, row.clicks, row.ctr, row.prior?.clicks]),
    [
      [garden, 0, 0, 0],
      [florist, 1, 100 / 70, undefined],
    ],
  )
  const target = { field: 'page', value: garden } as const
  const onPage = searchRows(report, 'queryPage', target)
  assert.deepEqual(
    onPage.map((row) => row.name),
    ['Rosen', 'rosen', 'Rosen Pflege'],
  )
  assert.deepEqual(
    selectRows(onPage, overlaps, { text: 'garten', focus: 'all', band: 'all' }, order, 'de', target)
      .list,
    [],
  )
  const all = searchRows(report, 'queryPage')
  assert.equal(new Set(all.map(({ id }) => id)).size, all.length)
  assert.equal(
    selectRows(all, overlaps, { text: 'GARTEN', focus: 'overlap', band: 'all' }, order, 'de').list
      .length,
    2,
  )
  assert.equal(searchRows(report, 'query')[0]?.impressions, 200)
  assert.equal(searchRows(report, 'queryPage', { field: 'query', value: 'Rose' }).length, 0)
})

await test('position bands use unrounded positions, low CTR and near-page opportunities can overlap', () => {
  assert.deepEqual([3, 3.01, 10, 10.01, 20, 20.01, null].map(positionBand), [
    'top',
    'first',
    'first',
    'second',
    'second',
    'beyond',
    'unranked',
  ])
  const [entry] = searchRows(report, 'query')
  assert.ok(entry)
  assert.equal(matchesFocus(entry, 'near', overlaps), true)
  assert.equal(matchesFocus(entry, 'lowCtr', overlaps), true)
  assert.equal(matchesFocus({ ...entry, ctr: 1 }, 'lowCtr', overlaps), false)
  assert.equal(matchesFocus({ ...entry, ctr: 0, impressions: 19 }, 'lowCtr', overlaps), false)
  assert.equal(
    matchesFocus({ ...entry, ctr: 0, impressions: 20, position: 10 }, 'lowCtr', overlaps),
    true,
  )
  assert.equal(matchesFocus({ ...entry, position: 7.999 }, 'near', overlaps), false)
  assert.equal(matchesFocus({ ...entry, position: 20 }, 'near', overlaps), true)
  const filtered = selectRows(
    searchRows(report, 'queryPage'),
    overlaps,
    { text: '', focus: 'all', band: 'unranked' },
    order,
    'de',
  )
  assert.deepEqual(filtered.counts, { top: 0, first: 4, second: 0, beyond: 0, unranked: 1, all: 5 })
  assert.equal(filtered.list[0]?.ctr, null)
})

await test('overlapping, shorter and missing comparison windows never supply row deltas or growth filters', () => {
  const [row] = searchRows(report, 'query')
  assert.ok(row)
  assert.equal(row.clicksChange, null)
  assert.equal(matchesFocus(row, 'growth', overlaps), true)
  for (const period of [null, report.current.period, { from: '2026-01-28', to: '2026-01-31' }]) {
    const data = { ...report, previous: period ? { ...report.current, period } : null }
    for (const group of ['query', 'queryPage', 'device'] as const) {
      const current = searchRows(data, group)
      assert.ok(current.length)
      assert.ok(
        current.every(
          (r) => r.prior === null && r.positionChange === null && !matchesFocus(r, 'growth', overlaps),
        ),
      )
    }
  }
})

await test('CSV authorization rejects a changed source, replaced report or different workspace', () => {
  const state = SourceState.parse({
    workspaceId: randomUUID(),
    feature: 'googleSearch',
    canManage: false,
    providers: [],
    install: null,
    source: {
      id: randomUUID(),
      provider: 'gsc',
      target: 'sc-domain:garten.example',
      label: 'garten.example',
      restored: false,
      createdAt: 1,
      attemptedAt: 2,
      fetchedAt: 2,
      receivedAt: null,
      loading: false,
      failure: null,
      snapshot: report,
    },
  })
  const { workspaceId, source } = state
  assert.ok(source)
  assert.equal(sameSearchReport(structuredClone(state), workspaceId, source), true)
  assert.equal(sameSearchReport(state, randomUUID(), source), false)
  assert.equal(sameSearchReport({ ...state, source: null }, workspaceId, source), false)
  for (const patch of [
    { id: randomUUID() },
    { fetchedAt: 5 },
    { restored: true },
    { target: 'https://garten.example/' },
    { snapshot: { ...report, queryPages: [] } },
  ]) {
    assert.equal(
      sameSearchReport({ ...state, source: { ...source, ...patch } }, workspaceId, source),
      false,
    )
  }
})
