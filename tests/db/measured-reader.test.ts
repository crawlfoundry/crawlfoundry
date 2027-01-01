// Search Console, index, visitors and behavior for programs. The services answer from the
// same stored reports as the app, with the same figures, and never beyond its rights.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { windowEnding } from '@crawlfoundry/contracts/monitoring'
import {
  aiVisitReport,
  behaviorPage,
  behaviorPages,
  changeModule,
  getModules,
  searchBreakdown,
  searchIndexPage,
  searchMovers,
  searchOpportunities,
  searchPerformance,
  searchSitemaps,
  searchTable,
  visitorBreakdown,
  visitorGoals,
  visitorLive,
  visitorPage,
  visitorPerformance,
  visitorVitalPages,
  visitorVitals,
} from '@crawlfoundry/core'
import { behaviorAdvice, searchAdvice } from '@crawlfoundry/contracts/measure-advice'
import { overlappingQueries } from '@crawlfoundry/contracts/content-signals'
import { change } from '../../apps/web/src/monitor-report-data.ts'
import { searchRows, selectRows } from '../../apps/web/src/search-performance-data.ts'
import { PeriodRequest, PeriodResult } from '@crawlfoundry/contracts/sources'
import { withComparison } from '../../packages/core/src/measured.ts'
import { moduleQuery } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'
import { exportRows } from './export-rows.ts'
import { answer, connectSearch, watchPages } from './index-fixture.ts'
import {
  aiVisits,
  connectVisitors,
  daily,
  readAt,
  saveBehavior,
  savePeriod,
  search,
  searchSeries,
  storeReport,
  through,
  traffic,
  visits,
} from './measured-fixture.ts'

const refused = (code: string) => (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === code

await test('programs read measurements with the figures of the app', async (suite) => {
  await using t = await setup()
  const { owner, other, a, b } = t.fixture
  const now = readAt

  await suite.test('nothing is connected yet', async () => {
    const answers = [
      await searchPerformance(t.app, owner, a, {}),
      await searchTable(t.app, owner, a, { by: 'query' }),
      await searchIndexPage(t.app, owner, a, { url: '/scheren' }),
      await visitorPerformance(t.app, owner, a, {}),
      await visitorPage(t.app, owner, a, { url: '/scheren' }),
      await behaviorPages(t.app, owner, a, {}),
    ]
    for (const value of answers) assert.deepEqual(value, { missing: 'not_connected', source: null })
  })

  const gsc = await connectSearch(t, a, owner.subject)
  await suite.test('connected without a report', async () => {
    const value = await searchPerformance(t.app, owner, a, {})
    assert.partialDeepStrictEqual(value, {
      missing: 'not_measured',
      source: { id: gsc, fetchedAt: null },
    })
  })
  await storeReport(t, gsc, search)

  await suite.test('search totals, course and comparison', async () => {
    const value = await searchPerformance(t.app, owner, a, { compare: 'previous', interval: 'month' })
    assert.ok('current' in value)
    assert.deepEqual(value.source.spans, [30])
    assert.equal(value.source.through, through)
    assert.equal(value.current.values?.clicks, search.current.values.clicks)
    assert.equal(value.current.values?.position, search.current.values.position)
    assert.equal(
      value.change?.clicks,
      change('clicks', search.current.values.clicks, search.previous?.values.clicks),
    )
    assert.deepEqual(
      value.series?.map(({ from, known }) => [from, known]),
      [['2026-03-02', 30]],
    )
    const year = await searchPerformance(t.app, owner, a, { compare: 'year' })
    assert.ok('current' in year)
    assert.equal(year.compare?.missing, 'not_measured')
    // The saved sixteen months bring the year before.
    const long = windowEnding(Date.parse(through), 480).current
    await savePeriod(t, gsc, 480, { kind: 'search', current: searchSeries(long, 1), previous: null })
    const later = await searchPerformance(t.app, owner, a, { compare: 'year' })
    assert.ok('current' in later)
    assert.deepEqual(later.source.spans, [30, 480])
    assert.deepEqual([later.current.values?.clicks, later.compare?.values?.clicks], [120, 30])
    assert.equal(later.change?.clicks, 300)
  })

  await suite.test('tables, movements and opportunities match the app', async () => {
    const overlap = overlappingQueries(search)
    for (const focus of ['all', 'near', 'lowCtr', 'growth', 'decline', 'overlap'] as const) {
      const { list, counts } = selectRows(
        searchRows(search, 'query'),
        overlap,
        { text: '', focus, band: 'all' },
        { column: 'clicks', descending: true },
        'de',
      )
      const table = await searchTable(t.app, owner, a, { by: 'query', focus })
      assert.ok('items' in table)
      assert.deepEqual(
        table.items.map((row) => [row.query, row.clicks, row.ctr, row.change?.clicks ?? null]),
        list.map((row) => [row.name, row.clicks, row.ctr, row.clicksChange]),
      )
      assert.deepEqual(table.bands, counts)
    }
    const pairs = await searchTable(t.app, owner, a, { by: 'queryPage', query: 'gartenschere kaufen' })
    assert.ok('items' in pairs)
    assert.deepEqual(
      pairs.items.map((row) => row.page),
      ['https://garten.example/scheren', 'https://garten.example/rosen/'],
    )
    const devices = await searchBreakdown(t.app, owner, a, { by: 'device' })
    assert.ok('items' in devices)
    assert.deepEqual(
      devices.items.map((row) => [row.name, row.before?.clicks]),
      [
        ['MOBILE', 70],
        ['DESKTOP', 32],
      ],
    )
    assert.equal(
      ((await searchBreakdown(t.app, owner, a, { by: 'country' })) as { missing?: string }).missing,
      'not_delivered',
    )

    const losers = await searchMovers(t.app, owner, a, {
      by: 'query',
      direction: 'losers',
      minimum: 2,
      locale: 'de',
    })
    assert.ok('items' in losers)
    assert.deepEqual(
      losers.items.map((row) => [row.query, row.difference]),
      [['gartenschere kaufen', -50]],
    )
    assert.equal(losers.advice, searchAdvice('decline', 'de'))
    const winners = await searchMovers(t.app, owner, a, { by: 'page', direction: 'winners' })
    assert.ok('items' in winners)
    assert.deepEqual(
      winners.items.map((row) => [row.page, row.difference]),
      [['https://garten.example/rosen/', 20]],
    )

    const chances = await searchOpportunities(t.app, owner, a, { locale: 'de' })
    assert.ok('items' in chances)
    assert.deepEqual(chances.kinds, { near: 1, lowCtr: 1, overlap: 1 })
    assert.deepEqual(
      chances.items.map((row) => [row.kind, row.query, row.page]),
      [
        ['overlap', 'gartenschere kaufen', 'https://garten.example/scheren'],
        ['lowCtr', 'hecke pflanzen', null],
        ['near', 'rosen schneiden', 'https://garten.example/rosen/'],
      ],
    )
    assert.equal(chances.items[2]?.advice, searchAdvice('near', 'de'))
    assert.partialDeepStrictEqual(await searchSitemaps(t.app, owner, a), { items: [] })
  })

  await suite.test('one page of the index by its address', async () => {
    const monitor = await watchPages(t, a, gsc, ['/scheren', '/rosen/'], now)
    await answer(t, monitor, { '/scheren': 1 })
    for (const url of [
      '/scheren',
      'https://www.garten.example/scheren/',
      'https://garten.example/scheren',
    ]) {
      const value = await searchIndexPage(t.app, owner, a, { url })
      assert.ok('path' in value)
      assert.equal(value.path, '/scheren')
      assert.equal(value.watch?.row.path, '/scheren')
    }
    assert.partialDeepStrictEqual(await searchIndexPage(t.app, owner, a, { url: '/unbekannt' }), {
      missing: 'not_measured',
    })
    await assert.rejects(
      searchIndexPage(t.app, owner, a, { url: 'https://anderswo.example/scheren' }),
      refused('not_found'),
    )
  })

  const visitors = await connectVisitors(t, a)
  await suite.test('visitors, breakdowns, one page and goals', async () => {
    const value = await visitorPerformance(t.app, owner, a, { compare: 'previous' })
    assert.ok('current' in value)
    assert.deepEqual(value.current.values, traffic.current.values)
    assert.equal(value.change?.visitors, change('visitors', 40, 50))
    const long = windowEnding(Date.parse(through), 480).current
    const days = daily(long, { visitors: 1, visits: 1, views: 2, bounce: 10, duration: 5 })
    await savePeriod(t, visitors, 480, {
      kind: 'traffic',
      current: { period: long, days, values: { ...visits, visits: 480, views: 960 } },
      previous: null,
    })
    const year = await visitorPerformance(t.app, owner, a, { last: 90, compare: 'year' })
    assert.ok('current' in year)
    assert.equal(year.compare?.values?.visits, 90)
    assert.equal(year.compare?.values?.visitors, null)
    const pages = await visitorBreakdown(t.app, owner, a, { by: 'page', limit: 1 })
    assert.ok('items' in pages)
    assert.deepEqual(
      [pages.total, pages.next, pages.unit, pages.items],
      [2, 1, 'visitors', [{ name: '/scheren', value: 30, before: 20, share: 75, change: 50 }]],
    )
    assert.partialDeepStrictEqual(await visitorBreakdown(t.app, owner, a, { by: 'browser' }), {
      missing: 'not_delivered',
    })
    const page = await visitorPage(t.app, owner, a, { url: 'https://garten.example/scheren/' })
    assert.partialDeepStrictEqual(page, {
      path: '/scheren',
      page: { value: 30 },
      entry: null,
      channels: [{ channel: 'Organic Search', visits: 25 }],
      goals: { visits: 28, events: 2 },
    })
    assert.partialDeepStrictEqual(await visitorGoals(t.app, owner, a, {}), {
      revenue: { currency: 'EUR', value: 49.9 },
    })
    assert.partialDeepStrictEqual(await aiVisitReport(t.app, owner, a, {}), { missing: 'not_delivered' })
    const { current, previous } = traffic
    await savePeriod(t, visitors, 30, { kind: 'traffic', current, previous, ai: aiVisits })
    const ai = await aiVisitReport(t.app, owner, a, { service: 'chatgpt' })
    assert.ok('services' in ai)
    // The course is known for all services together only, so one service has none.
    assert.deepEqual([ai.value, ai.days], [6, []])
    const all = await aiVisitReport(t.app, owner, a, {})
    assert.ok('services' in all)
    assert.equal(all.days.at(-1)?.date, through)
  })

  await suite.test('vitals, behavior and live sums', async () => {
    const vitals = await visitorVitals(t.app, owner, a)
    assert.ok('metrics' in vitals)
    assert.deepEqual(
      vitals.metrics.slice(0, 3).map(({ metric, rating, p75 }) => [metric, rating, p75]),
      [
        ['lcp', 'medium', 3000],
        ['inp', 'good', 150],
        ['cls', null, null],
      ],
    )
    assert.partialDeepStrictEqual(await visitorVitalPages(t.app, owner, a, {}), { total: 0, items: [] })
    await saveBehavior(t, visitors, [
      { path: '/scheren', event: 'view', target: '', n: 40 },
      { path: '/scheren', event: '75', target: '', n: 30 },
      { path: '/scheren', event: 'cell', target: '12', n: 20 },
      { path: '/scheren', event: 'dead', target: '12', n: 8 },
      { path: '/rosen', event: 'view', target: '', n: 5 },
    ])
    const list = await behaviorPages(t.app, owner, a, { locale: 'de' })
    assert.ok('items' in list)
    assert.deepEqual(
      list.items.map((row) => [row.path, row.hint, row.reach]),
      [
        ['/scheren', 'dead', 75],
        ['/rosen', 'small', null],
      ],
    )
    assert.equal(list.items[0]?.advice, behaviorAdvice('dead', 'de'))
    const page = await behaviorPage(t.app, owner, a, { url: '/scheren', locale: 'de' })
    assert.ok('activity' in page)
    assert.deepEqual(page.activity, list.items[0])
    assert.deepEqual(page.dead, [{ target: '12', count: 8 }])

    // Single visits stay in the app.
    const live = {
      ...{ active: 3, last30: 9, today: visits, topPage: '/scheren' },
      latest: [
        { at: now, path: '/scheren', views: 1, source: null, device: null, browser: null, city: 'Bonn' },
      ],
    }
    const seen = await visitorLive(
      t.app,
      {
        live: (_, workspaceId, { id, fetchedAt }) =>
          Promise.resolve({ workspaceId, id, fetchedAt, checkedAt: now, live }),
      },
      owner,
      a,
    )
    assert.partialDeepStrictEqual(seen, { active: 3, last30: 9 })
    assert.doesNotMatch(JSON.stringify(seen), /Bonn|latest/)
  })

  await suite.test('every list as a file with the same rows', async () => {
    const rows = (kind: string, filter = {}) => exportRows(t, owner, a, kind, filter)
    const table = await searchTable(t.app, owner, a, { by: 'query', focus: 'decline' })
    assert.ok('items' in table)
    assert.deepEqual(
      (await rows('search_console.queries', { focus: 'decline' })).map((row) => [row.query, row.ctr]),
      table.items.map((row) => [row.query, row.ctr]),
    )
    assert.deepEqual(Object.keys((await rows('search_console.pages'))[0] ?? {}).slice(0, 2), [
      ...['page', 'clicks'],
    ])
    assert.equal((await rows('search_console.query_pages')).length, search.queryPages?.length)
    const chances = await rows('search_console.opportunities')
    assert.equal(chances[2]?.advice, searchAdvice('near', 'de'))
    const days = await rows('search_console.days', { last: 7 })
    assert.deepEqual([days.length, days[6]?.date, days[6]?.clicks], [7, through, 4])
    assert.deepEqual(
      (await rows('search_console.index')).map((row) => [row.path, row.status]),
      [
        ['/scheren', 'indexed'],
        ['/rosen/', null],
      ],
    )
    assert.equal((await rows('visitors.breakdown', { by: 'page' }))[0]?.name, '/scheren')
    assert.equal((await rows('visitors.days')).length, 30)
    assert.equal((await rows('behavior.pages'))[0]?.advice, behaviorAdvice('dead', 'de'))
    await assert.rejects(exportRows(t, other, a, 'visitors.days'), refused('not_found'))
    // Without a source there is nothing to put into a file.
    await assert.rejects(exportRows(t, owner, b, 'visitors.days'), refused('not_found'))
  })

  await suite.test('other organizations, other websites and withdrawn modules stay closed', async () => {
    const calls = [
      (actor: typeof owner, site: typeof a) => searchPerformance(t.app, actor, site, {}),
      (actor: typeof owner, site: typeof a) => searchTable(t.app, actor, site, { by: 'query' }),
      (actor: typeof owner, site: typeof a) => searchIndexPage(t.app, actor, site, { url: '/scheren' }),
      (actor: typeof owner, site: typeof a) => visitorPerformance(t.app, actor, site, {}),
      (actor: typeof owner, site: typeof a) => behaviorPages(t.app, actor, site, {}),
    ]
    for (const call of calls) {
      await assert.rejects(call(other, a), refused('not_found'))
      assert.partialDeepStrictEqual(await call(owner, b), { missing: 'not_connected' })
    }
    const { organizationVersion: version } = await getModules(t.app, owner, a)
    await changeModule(t.app, owner, a, {
      ...{ level: 'organization', feature: 'googleSearch', enabled: false, version },
    })
    for (const call of calls.slice(0, 3)) await assert.rejects(call(owner, a), refused('forbidden'))
    await assert.rejects(exportRows(t, owner, a, 'search_console.queries'), refused('forbidden'))
    await calls[3]?.(owner, a)
  })
})

await test('dashboard comparisons name the actual delivered days and the first stored day', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const gsc = await connectSearch(t, a, owner.subject)
  const current = searchSeries(search.current.period, 4, '2026-03-28')
  await storeReport(t, gsc, { ...search, current })
  const value = PeriodResult.parse({
    workspaceId: a,
    feature: 'googleSearch',
    key: 'a'.repeat(64),
    span: 30,
    selection: null,
    fetchedAt: readAt,
    stale: false,
    issue: null,
    series: { kind: 'search', current, previous: search.previous },
  })
  const read = (mode: 'year' | 'previous') =>
    moduleQuery('googleSearch', t.app, owner, a, PeriodResult, (tx, s) =>
      withComparison(tx, s, value, mode),
    )
  assert.partialDeepStrictEqual((await read('previous')).comparison, {
    period: { from: '2026-01-31', to: '2026-02-26' },
    values: { clicks: 54 },
  })
  assert.deepEqual((await read('year')).comparison, {
    reason: 'no_comparison',
    availableFrom: '2026-01-31',
  })
  for (const feature of ['googleSearch', 'monitoring'])
    assert.ok(
      PeriodRequest.safeParse({ feature, key: value.key, span: 180, refresh: false, compare: 'year' })
        .success,
    )
})
