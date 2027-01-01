import { translator } from '../../apps/web/src/messages.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { SearchRowPage } from '@crawlfoundry/contracts/analytics'
import { GoogleReport, searchAiSummary } from '@crawlfoundry/contracts/monitoring'
import { ProviderResponse, searchConsole } from '@crawlfoundry/core/providers'
import { SourceState } from '@crawlfoundry/contracts/sources'
import {
  matchesFocus,
  overlappingQueries,
  positionBand,
  sameSearchReport,
  sameExportPage,
  searchRows,
  localizeRows,
  selectRows,
} from '../../apps/web/src/search-performance-data.ts'

const website = 'garten.example'
const property = 'sc-domain:' + website
const final = Date.parse('2026-12-31T12:00:00Z')
type Request = {
  dimensions: string[]
  type: string
  scope?: string
  startDate: string
  endDate: string
  dataState: string
  rowLimit: number
  dimensionFilterGroups: { filters: { dimension: string; expression: string }[] }[]
}
function provider(reply: (request: Request) => unknown) {
  const calls: Request[] = []
  const client = searchConsole('test-only', ({ url, body }) => {
    if (url.endsWith('/sites'))
      return Promise.resolve(
        JSON.stringify({ siteEntry: [{ siteUrl: property, permissionLevel: 'siteOwner' }] }),
      )
    if (url.endsWith('/sitemaps')) return Promise.resolve('{}')
    const request = JSON.parse(body ?? '{}') as Request
    if (request.scope) {
      calls.push(request)
      return Promise.resolve(JSON.stringify(reply(request)))
    }
    return Promise.resolve(
      request.dimensions.length ? '{}' : '{"rows":[{"clicks":20,"impressions":600,"position":4}]}',
    )
  })
  return { client, calls }
}

await test('Google AI is included in overall web totals, with its own calendar and safe pages', async () => {
  const { client, calls } = provider(({ dimensions, endDate }) => {
    if (dimensions[0] === 'date')
      return {
        rows: [
          { keys: ['2026-12-28'], clicks: 4, impressions: 60, ctr: 4 / 60 },
          { keys: ['2026-11-30'], clicks: 2, impressions: 30 },
        ],
      }
    return {
      rows: [
        { keys: ['https://other.example/'], clicks: 1, impressions: 100 },
        {
          keys: ['https://garten.example/rosen'],
          clicks: 1,
          impressions: endDate === '2026-12-28' ? 45 : 21,
        },
      ],
    }
  })
  const report = GoogleReport.parse(await client.report(property, website, final))
  assert.deepEqual(
    calls.map((q) => [q.dimensions, q.startDate, q.endDate]),
    [
      [['date'], '2026-05-18', '2026-12-28'],
      [['page'], '2026-12-01', '2026-12-28'],
      [['page'], '2026-11-03', '2026-11-30'],
    ],
  )
  for (const q of calls) {
    assert.deepEqual([q.scope, q.type, q.dataState], ['generativeAi', 'web', 'final'])
    assert.ok(q.rowLimit > 0 && q.rowLimit <= 25000)
    assert.deepEqual(q.dimensionFilterGroups, [
      {
        filters: [
          { dimension: 'page', operator: 'includingRegex', expression: '^https?://garten\\.example/' },
        ],
      },
    ])
  }
  assert.equal(report.current.values.clicks, 20)
  assert.equal(report.current.values.impressions, 600)
  const ai = report.searchAi
  assert.ok(ai?.status === 'ready')
  assert.deepEqual(ai.current.values, { clicks: 4, impressions: 60 })
  assert.equal(ai.previous?.values.clicks, 2)
  assert.deepEqual(
    ai.days.map((row) => row.date),
    ['2026-11-30', '2026-12-28'],
  )
  assert.equal(ai.pages.length, 1)
  assert.equal(ai.pages[0]?.previous?.impressions, 21)
  assert.doesNotMatch(JSON.stringify(ai), /position|other\.example/)
  const again = await client.report(property, website, final, ai.days)
  assert.equal(calls[3]?.startDate, '2026-11-03')
  assert.deepEqual(again.searchAi, ai)
})

await test('no AI day before May 18, a measured zero on May 18 and no invented comparison', async () => {
  const { client, calls } = provider(() => ({}))
  const old = await client.report(property, website, Date.parse('2026-05-20T12:00:00Z'))
  assert.equal(calls.length, 0)
  assert.equal(searchAiSummary(GoogleReport.parse(old).searchAi).status, 'unknown')
  const first = await client.report(property, website, Date.parse('2026-05-21T12:00:00Z'))
  assert.equal(calls.length, 2)
  assert.ok(calls.every((q) => q.startDate === '2026-05-18' && q.endDate === '2026-05-18'))
  assert.ok(first.searchAi?.status === 'ready')
  assert.deepEqual(first.searchAi.current.values, { clicks: 0, impressions: 0 })
  assert.equal(first.searchAi.previous, null)
})

await test('unsupported AI and temporary outages preserve overall results, revocation and quota stop the read', async () => {
  for (const status of [400, 503, 401, 403, 429]) {
    const { client, calls } = provider(({ dimensions }) => {
      if (dimensions[0] === 'date') return {}
      throw new ProviderResponse(status)
    })
    const pending = client.report(property, website, final)
    if (status === 400 || status === 503) {
      const report = await pending
      assert.equal(report.current.values.clicks, 20)
      assert.deepEqual(searchAiSummary(report.searchAi), {
        status: status === 400 ? 'unsupported' : 'unknown',
      })
    } else await assert.rejects(pending, { issue: status === 429 ? 'quota' : 'access' })
    assert.equal(calls.length, 2)
  }
})

await test('export follows the total past 50 pages and rejects a cut or replaced delivery', () => {
  const shown = SearchRowPage.parse({
    workspaceId: randomUUID(),
    source: 'rows',
    fetchedAt: 1,
    period: null,
    previousPeriod: null,
    dimension: 'query',
    page: 1,
    pageSize: 10,
    total: 50001,
    unfilteredTotal: 50001,
    counts: { all: 50001, first: 0, top: 0, second: 0, beyond: 0, unranked: 50001 },
    hasComparison: false,
    hasOverlap: false,
    limited: true,
    unavailable: false,
    availableDimensions: ['query'],
    items: [],
  })
  const last = {
    ...shown,
    page: 51,
    pageSize: 1000,
    items: [
      {
        id: 'one',
        name: 'one',
        clicks: 0,
        impressions: 1,
        ctr: 0,
        position: null,
        previous: null,
        clicksChange: null,
        impressionsChange: null,
        positionChange: null,
      },
    ],
  }
  assert.equal(sameExportPage(shown, last, 51), true)
  for (const changed of [
    { items: [] },
    { total: 50002 },
    { hasOverlap: true },
    { availableFrom: '2026-01-01' },
    { limited: false },
    { workspaceId: randomUUID() },
    { fetchedAt: 2 },
    { page: 50 },
  ])
    assert.equal(sameExportPage(shown, SearchRowPage.parse({ ...last, ...changed }), 51), false)
})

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
