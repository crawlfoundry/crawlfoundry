import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { jobTotals, siteJobs } from '../../apps/web/src/dashboard-figures.ts'
import { WorkspaceId, OrganizationId } from '@crawlfoundry/contracts/access'
import { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { olderData } from '../../apps/web/src/window-report-data.ts'
import { dueRenewals } from '../../apps/web/src/source-renewal.ts'
import {
  aggregate,
  countJobs,
  groupsOf,
  currentFailures,
  liveWebsite,
  needsDailyVisits,
  searchReading,
  type SavedReadings,
  trafficReading,
} from '../../apps/web/src/dashboard-data.ts'
import { PeriodResult } from '@crawlfoundry/contracts/sources'
import { targetsFor } from '../../apps/web/src/dashboard-period-data.ts'

const period = { from: '2026-03-01', to: '2026-03-30' }
const previous = { from: '2026-01-30', to: '2026-02-28' }
const fetchedAt = Date.parse('2026-03-31T02:00:00Z')
const dates = Array.from({ length: 30 }, (_, i) => '2026-03-' + String(i + 1).padStart(2, '0'))
const visits = { visitors: 12, visits: 31, views: 66, bounce: 25, duration: 67 }
const traffic = {
  stale: false,
  fetchedAt,
  current: {
    period,
    values: visits,
    days: dates.map((date, i) => ({
      date,
      visitors: 1,
      visits: i === 29 ? 2 : 1,
      views: i === 29 ? 8 : 2,
      bounce: i === 29 ? 100 : 0,
      duration: i === 29 ? 16 : 8,
    })),
  },
  previous: { period: previous, values: { ...visits, visitors: 8 }, days: [] },
}
const search = {
  stale: false,
  fetchedAt,
  current: {
    period,
    values: { clicks: 31, impressions: 320, position: 4.5 },
    days: dates.map((date, i) => ({
      date,
      clicks: i === 29 ? 2 : 1,
      impressions: i === 29 ? 20 : 10,
      position: i === 29 ? 6 : 2,
    })),
  },
  previous: null,
}

await test('dashboard uses provider totals, contiguous comparisons, and only additive complete daily series', () => {
  const current = trafficReading(traffic, 'all')
  assert.deepEqual(current?.values, [12, 66, 25, 67])
  assert.equal(current?.change, 50)
  assert.deepEqual(current?.previous, [8, 66, 25, 67])
  assert.equal(
    trafficReading({ ...traffic, previous: { ...traffic.previous, period } }, 'all')?.previous,
    undefined,
  )
  assert.equal(
    trafficReading({ ...traffic, previous: { ...traffic.previous, period } }, 'all')?.change,
    null,
  )
  assert.equal(
    trafficReading(
      { ...traffic, previous: { ...traffic.previous, values: { ...visits, visitors: 0 } } },
      'all',
    )?.change,
    null,
  )
  const week = trafficReading(traffic, '7')
  assert.equal(week?.from, '2026-03-24')
  assert.deepEqual(week?.values, [8, 20, 25, 10])
  assert.deepEqual(week?.previous, [7, 14, 0, 8])
  assert.equal(trafficReading(traffic, '28')?.values[0], 29)
  // A window longer than the stored report keeps the report on the page as partial
  // coverage: its own days and totals, no comparison, never empty.
  const month = trafficReading(traffic, '30')
  for (const span of ['90', '180', '365', '480'] as const) {
    const partial = trafficReading(traffic, span)
    assert.equal(partial?.limited, true, span)
    assert.equal(partial?.from, traffic.current.period.from, span)
    assert.equal(partial?.to, traffic.current.period.to, span)
    assert.deepEqual(partial?.values, month?.values, span)
    assert.deepEqual(partial?.lines, month?.lines, span)
    assert.equal(partial?.previous, undefined, span)
    assert.equal(partial?.change, null, span)
  }
  assert.equal(month?.limited, undefined)
  const missing = {
    ...traffic,
    current: { ...traffic.current, days: traffic.current.days.slice(0, -1) },
  }
  assert.deepEqual(trafficReading(missing, '7')?.values, [null, null, null, null])
  assert.equal(trafficReading(missing, 'all')?.lines[1].at(-1), null)
  assert.equal(trafficReading(missing, 'all')?.values[1], 66)
  assert.equal(trafficReading({ ...traffic, current: null }, 'all'), null)
  assert.equal(trafficReading(undefined, 'all'), undefined)
})

await test('dashboard weights positions by impressions and never invents search metrics for gaps', () => {
  const week = searchReading(search, '7')
  assert.deepEqual(week?.values, [8, 80, 10, 3])
  assert.deepEqual(week?.previous, [7, 70, 10, 2])
  assert.equal(searchReading(search, 'all')?.previous, undefined)
  assert.deepEqual(
    searchReading({ ...search, previous: { ...search.current, period: previous } }, 'all')?.previous,
    [31, 320, 9.6875, 4.5],
  )
  assert.equal(searchReading(search, 'all')?.change, null)
  assert.deepEqual(searchReading({ ...search, current: { ...search.current, days: [] } }, '7')?.values, [
    null,
    null,
    null,
    null,
  ])
  const empty = {
    ...search,
    current: { ...search.current, values: { clicks: 0, impressions: 0, position: null } },
  }
  assert.deepEqual(searchReading(empty, 'all')?.values, [0, 0, null, null])
})

await test('website totals keep sources, full job counts and stale state, and keep one window across websites', () => {
  const raw = WorkspaceOverview.parse({
    workspaceId: randomUUID(),
    organizationId: randomUUID(),
    organization: 'Local',
    domain: 'one.example',
    revision: 1,
    accessRevision: 'a'.repeat(64),
    canStart: true,
    origin: null,
    httpReady: false,
    latest: null,
    operations: [],
    counts: { completed: 55, blocked: 2 },
    indicators: { traffic },
  })
  const a = liveWebsite(raw, 0, true, 'all')
  const b = liveWebsite({ ...raw, domain: 'two.example', indicators: { search } }, 1, false, 'all')
  const cell = {
    workspaceId: raw.workspaceId,
    organizationId: raw.organizationId,
    service: 'rankings',
    state: 'running',
    count: 2,
  } as const
  const cells = [
    cell,
    { ...cell, service: 'content' as const, state: 'partial' as const, count: 1 },
    { ...cell, service: 'agents' as const },
    { ...cell, service: 'reports' as const },
    { ...cell, organizationId: OrganizationId.parse(randomUUID()) },
    { ...cell, workspaceId: WorkspaceId.parse(randomUUID()) },
  ]
  const sites = new Map([[a.id, a.org]])
  const matrix = siteJobs(cells, sites)
  assert.deepEqual(matrix.get(a.id), {
    rankings: [{ state: 'running', count: 2 }],
    content: [{ state: 'partial', count: 1 }],
    reports: [{ state: 'running', count: 2 }],
  })
  assert.equal(matrix.size, 1)
  assert.deepEqual(jobTotals(matrix, [a.id]), { running: 4, queued: 0, open: 1, failed: 0 })
  assert.equal(siteJobs([], sites).size, 0)
  const historical = { ...a, counts: { ...a.counts, failed: 8 } }
  assert.equal(countJobs([currentFailures(historical, matrix)], 'failed'), 0)
  const failed = siteJobs([{ ...cell, service: 'audit', state: 'failed', count: 1 }], sites)
  assert.equal(countJobs([currentFailures(historical, failed)], 'failed'), 1)
  assert.equal(countJobs([a]), 57)
  assert.equal(countJobs([a], 'blocked'), 2)
  assert.equal(aggregate([a, b], 'b').count, 1)
  assert.equal(aggregate([a, b], 'g').series[0]?.value, 31)
  assert.equal(aggregate([a], 'g').series[1]?.value, null)
  assert.ok(a.b)
  // A website whose report ends before the window of the others keeps the card on
  // that one window. Its older days are not added on top.
  const shifted = aggregate(
    [a, { ...b, b: { ...a.b, from: previous.from, to: previous.to, stale: true } }],
    'b',
  )
  assert.ok(shifted.stale)
  assert.equal(shifted.count, 2)
  assert.deepEqual(shifted.period, { ...period, fetchedAt, through: previous.to })
  assert.deepEqual(
    shifted.series.map((part) => part.value),
    [12, 66],
  )
  assert.equal(shifted.series[0]?.line.length, 30)
  // A connected website without any figure counts as not connected and never empties the total.
  const silent = aggregate([a, { ...b, b: { ...a.b, values: [null, null, null, null] } }], 'b')
  assert.equal(silent.count, 1)
  assert.equal(silent.series[0]?.value, 12)
  assert.deepEqual(silent.period, { from: period.from, to: period.to, fetchedAt })
})

await test('websites group by organization in their first order and keep their rows', () => {
  const site = (id: string, org: string, organization: string, index: number) => ({
    id,
    domain: id,
    org,
    organization,
    index,
    mine: true,
    counts: {},
    b: undefined,
    g: undefined,
  })
  const rows = [
    site('garten.example', 'o1', 'Studio Nord', 0),
    site('radhaus.example', 'o2', 'Studio Süd', 1),
    site('rosen.example', 'o1', 'Studio Nord', 2),
  ]
  assert.deepEqual(
    groupsOf(rows).map((g) => [g.id, g.name, g.rows.map((row) => row.id)]),
    [
      ['o1', 'Studio Nord', ['garten.example', 'rosen.example']],
      ['o2', 'Studio Süd', ['radhaus.example']],
    ],
  )
})

await test('28-day comparisons span both saved windows but reject overlaps, missing or duplicate days', () => {
  const priorDates = dates.map((_, i) =>
    new Date(Date.parse(previous.from) + i * 86400000).toISOString().slice(0, 10),
  )
  const days = priorDates.map((date) => ({
    date,
    visitors: 1,
    visits: 2,
    views: 3,
    bounce: 0,
    duration: 8,
  }))
  const complete = { ...traffic, previous: { ...traffic.previous, days } }
  assert.deepEqual(trafficReading(complete, '28')?.previous, [54, 82, 0, 8])
  const problem = (rows: typeof days) =>
    trafficReading({ ...complete, previous: { ...complete.previous, days: rows } }, '28')
  assert.equal(problem(days.slice(0, -1))?.previous, undefined)
  assert.equal(problem([...days, ...days.slice(-1)])?.previous, undefined)
  const google = {
    ...search,
    previous: {
      period: previous,
      values: search.current.values,
      days: priorDates.map((date) => ({ date, clicks: 1, impressions: 25, position: 2 })),
    },
  }
  assert.deepEqual(searchReading(google, '28')?.previous, [28, 670, (100 * 28) / 670, 2])
  const duplicate = {
    ...search,
    current: { ...search.current, days: [...search.current.days, ...search.current.days.slice(-1)] },
  }
  assert.equal(searchReading(duplicate, '7')?.values[0], null)
  assert.equal(searchReading(duplicate, 'all')?.values[0], 31)
})

await test('shorter coverage keeps the real window and never claims a full-period comparison', () => {
  const reading = trafficReading(
    { ...traffic, current: { ...traffic.current, availableFrom: '2026-03-29' } },
    'all',
  )
  assert.equal(reading?.from, '2026-03-29')
  assert.equal(reading?.limited, true)
  assert.equal(reading?.previous, undefined)
  assert.deepEqual(reading?.lines[1], [2, 8])
  const short = searchReading(
    { ...search, current: { ...search.current, availableFrom: '2026-03-18' } },
    'all',
  )
  assert.equal(short?.from, '2026-03-18')
  assert.equal(short?.lines[0].length, 13)
  assert.equal(short?.limited, true)
  const long = trafficReading(
    { ...traffic, current: { ...traffic.current, availableFrom: '2026-03-29' } },
    '480',
  )
  assert.equal(long?.from, '2026-03-29')
  assert.equal(long?.limited, true)
  assert.equal(long?.previous, undefined)
})

// The owner's real case: reports for 7, 30, 90 and 365 days are stored, none for 180
// or 480. Every step shows figures at once, from the stored report that covers most
// of the window. Only the report of the chosen step itself is fetched later on.
await test('every period step shows the best stored coverage of its window', () => {
  const last = Date.parse('2026-12-18')
  const key = 'b'.repeat(64)
  const day = (offset: number) => new Date(last - offset * 86400000).toISOString().slice(0, 10)
  const report = (span: number) => {
    const days = Array.from({ length: span }, (_, i) => ({
      date: day(span - 1 - i),
      visitors: 2,
      visits: 3,
      views: 5,
      bounce: 20,
      duration: 30,
    }))
    return {
      period: { from: day(span - 1), to: day(0) },
      // Unique visitors of the whole window, fewer than the sum of the days.
      values: { visitors: span + 1, visits: 3 * span, views: 5 * span, bounce: 20, duration: 30 },
      days,
    }
  }
  const stored = [7, 30, 90, 365] as const
  const site = WorkspaceOverview.parse({
    workspaceId: randomUUID(),
    organizationId: randomUUID(),
    organization: 'Local',
    domain: 'one.example',
    revision: 1,
    accessRevision: 'a'.repeat(64),
    canStart: true,
    origin: null,
    httpReady: false,
    latest: null,
    operations: [],
    modules: ['monitoring'],
    indicators: {
      traffic: {
        stale: false,
        fetchedAt,
        current: report(30),
        previous: null,
        history: { key, canRefresh: true, saved: stored.map((span) => ({ span, at: fetchedAt })) },
      },
    },
  })
  const steps = ['7', '30', '90', '180', '365', '480'] as const
  const seen = steps.map((step) => {
    const targets = targetsFor([site], step)
    const readings: SavedReadings = {}
    for (const target of targets) {
      if (target.at === undefined) continue
      const result = PeriodResult.parse({
        workspaceId: site.workspaceId,
        feature: 'monitoring',
        key,
        span: target.request.span,
        selection: null,
        fetchedAt,
        stale: false,
        issue: null,
        series: { kind: 'traffic', current: report(target.request.span), previous: null },
      })
      if (target.exact) readings.b = result
      else ((readings.more ??= {}).b ??= []).push(result)
    }
    const visits = needsDailyVisits(site.indicators?.traffic, step, readings)
    const row = liveWebsite(site, 0, true, step, visits, readings)
    // The chosen step's own report is the only one a background load may ask for.
    const missing = targets.filter((t) => t.exact && t.at === undefined)
    return { step, row, visits, missing: missing.length, total: aggregate([row], 'b') }
  })
  for (const { step, row, total } of seen) {
    assert.equal(total.count, 1, step)
    assert.notEqual(row.b?.values[0], null, step)
    assert.equal(row.b?.values[1], 5 * Math.min(Number(step), 365), step)
    assert.equal(row.b?.to, day(0), step)
  }
  const at = (step: string) => seen.find((item) => item.step === step)
  // Stored steps and the source's own 30 days are exact: unique visitors, no mark.
  for (const step of ['7', '30', '90', '365']) {
    assert.equal(at(step)?.row.b?.values[0], Number(step) + 1, step)
    assert.equal(at(step)?.row.b?.limited, undefined, step)
    assert.equal(at(step)?.visits, false, step)
    assert.equal(at(step)?.missing, 0, step)
  }
  // 180 days are cut from the stored year: daily visits, the whole window covered.
  const half = at('180')
  assert.equal(half?.row.b?.from, day(179))
  assert.equal(half?.row.b?.lines[1].length, 180)
  assert.equal(half?.row.b?.values[0], 3 * 180)
  assert.equal(half?.row.b?.limited, undefined)
  assert.equal(half?.visits, true)
  assert.equal(half?.missing, 1)
  // 480 days show the stored year as partial coverage until the load has ended.
  const long = at('480')
  assert.equal(long?.row.b?.from, day(364))
  assert.equal(long?.row.b?.limited, true)
  assert.equal(long?.row.b?.values[0], 366)
  assert.equal(long?.missing, 1)
  assert.equal(long?.total.period?.limited, true)
  // An old stored year counts only with its days inside the wanted window: the
  // source's own fresh month serves three months better than a cut from last autumn.
  const old = report(365)
  const shift = (name: string) => new Date(Date.parse(name) - 75 * 86400000).toISOString().slice(0, 10)
  const year = PeriodResult.parse({
    workspaceId: site.workspaceId,
    feature: 'monitoring',
    key,
    span: 365,
    selection: null,
    fetchedAt,
    stale: true,
    issue: null,
    series: {
      kind: 'traffic',
      current: {
        ...old,
        period: { from: shift(old.period.from), to: shift(old.period.to) },
        days: old.days.map((row) => ({ ...row, date: shift(row.date) })),
      },
      previous: null,
    },
  })
  const quarter = liveWebsite(site, 0, true, '90', false, { more: { b: [year] } })
  assert.equal(quarter.b?.to, day(0))
  assert.equal(quarter.b?.from, day(29))
  assert.equal(quarter.b?.limited, true)
  // For six months the old year still holds the most days of the window.
  const six = liveWebsite(site, 0, true, '180', true, { more: { b: [year] } })
  assert.equal(six.b?.to, day(75))
  assert.equal(six.b?.stale, true)
})

// Search Console has not delivered the last three days of the window. The window
// stays, those days are open: no zero, no sum, and the window before is compared
// over the same number of delivered days.
await test('days a source has not delivered yet stay open and the comparison stays fair', () => {
  const delivered = search.current.days.slice(0, 27)
  const before = dates.map((_, i) => ({
    date: new Date(Date.parse('2026-01-30') + i * 86400000).toISOString().slice(0, 10),
    clicks: 1,
    impressions: 10,
    position: 2,
  }))
  const open = {
    ...search,
    current: {
      ...search.current,
      availableTo: '2026-03-27',
      values: { clicks: 27, impressions: 270, position: 2 },
      days: delivered,
    },
    previous: {
      period: previous,
      availableTo: '2026-02-25',
      values: { clicks: 18, impressions: 270, position: 2 },
      days: before.slice(0, 27),
    },
  }
  const month = searchReading(open, 'all')
  assert.equal(month?.from, '2026-03-01')
  assert.equal(month?.to, '2026-03-30')
  assert.equal(month?.through, '2026-03-27')
  assert.equal(month?.values[0], 27)
  assert.equal(month?.lines[0].length, 30)
  assert.deepEqual(month?.lines[0].slice(-4), [1, null, null, null])
  assert.equal(month?.previous?.[0], 18)
  assert.equal(month?.change, 50)
  // A week cut from the month: four delivered days, compared with four days before.
  const week = searchReading(open, '7')
  assert.equal(week?.from, '2026-03-24')
  assert.equal(week?.to, '2026-03-30')
  assert.equal(week?.through, '2026-03-27')
  assert.equal(week?.values[0], 4)
  assert.deepEqual(week?.lines[0], [1, 1, 1, 1, null, null, null])
  assert.equal(week?.previous?.[0], 4)
  assert.equal(week?.change, 0)
  // A complete report carries no such day.
  assert.equal(searchReading(search, 'all')?.through, undefined)
  const row = liveWebsite(
    WorkspaceOverview.parse({
      workspaceId: randomUUID(),
      organizationId: randomUUID(),
      organization: 'Local',
      domain: 'one.example',
      revision: 1,
      accessRevision: 'a'.repeat(64),
      canStart: true,
      origin: null,
      httpReady: false,
      latest: null,
      operations: [],
      indicators: { search: open },
    }),
    0,
    true,
    '30',
  )
  const total = aggregate([row], 'g')
  assert.equal(total.period?.through, '2026-03-27')
  assert.equal(total.period?.to, '2026-03-30')
  assert.deepEqual(total.series[0]?.line.slice(-3), [null, null, null])
})

// A stored report of the same days that was loaded before the latest source refresh
// is not older data. One that ends before the source's newest day is.
await test('older data is named only when the stored report really is behind', () => {
  const site = WorkspaceOverview.parse({
    workspaceId: randomUUID(),
    organizationId: randomUUID(),
    organization: 'Local',
    domain: 'one.example',
    revision: 1,
    accessRevision: 'a'.repeat(64),
    canStart: true,
    origin: null,
    httpReady: false,
    latest: null,
    operations: [],
    indicators: { traffic },
  })
  const week = (to: string, stale: boolean) => {
    const days = traffic.current.days.filter((row) => row.date > shiftDay(to, -7) && row.date <= to)
    return PeriodResult.parse({
      workspaceId: site.workspaceId,
      feature: 'monitoring',
      key: 'b'.repeat(64),
      span: 7,
      selection: null,
      fetchedAt,
      stale,
      issue: null,
      series: {
        kind: 'traffic',
        current: { period: { from: shiftDay(to, -6), to }, values: visits, days },
        previous: null,
      },
    })
  }
  assert.equal(liveWebsite(site, 0, true, '7', false, { b: week('2026-03-30', true) }).b?.stale, false)
  assert.equal(liveWebsite(site, 0, true, '7', false, { b: week('2026-03-29', false) }).b?.stale, true)
})

await test('one rule names older data for the dashboard and the website overview', () => {
  const source = { stale: false, to: '2026-03-30' }
  assert.equal(olderData({ failed: false, to: '2026-03-30' }, source), false)
  assert.equal(olderData({ failed: false, to: '2026-03-29' }, source), true)
  assert.equal(olderData({ failed: true, to: '2026-03-30' }, source), true)
  assert.equal(olderData({ failed: false, to: '2026-03-30' }, { ...source, stale: true }), true)
  assert.equal(olderData({ failed: false, to: '2026-03-29' }, { stale: false, to: undefined }), false)
})

// A source report that does not end yesterday is due, every morning anew and for
// reports of a former end day. Only a viewer who may fetch it asks for it.
await test('a source report of an older end day is due for its own fetch', () => {
  const site = (permitted: boolean) =>
    WorkspaceOverview.parse({
      workspaceId: randomUUID(),
      organizationId: randomUUID(),
      organization: 'Local',
      domain: 'one.example',
      revision: 1,
      accessRevision: 'a'.repeat(64),
      canStart: true,
      origin: null,
      httpReady: false,
      latest: null,
      operations: [],
      modules: ['monitoring', 'googleSearch'],
      indicators: {
        traffic: {
          ...traffic,
          management: {
            provider: 'tracking',
            permitted,
            restored: false,
            failure: null,
            receivedAt: null,
          },
          history: { key: 'b'.repeat(64), canRefresh: permitted, saved: [] },
        },
      },
    })
  // The fixture report ends on 30 March.
  const at = (day: string) => Date.parse(day + 'T09:00:00Z')
  assert.equal(dueRenewals([site(true)], at('2026-03-31')).length, 0)
  const due = dueRenewals([site(true)], at('2026-04-01'))
  assert.deepEqual(
    due.map((row) => [row.request.feature, row.to]),
    [['monitoring', '2026-03-30']],
  )
  assert.notEqual(due[0]?.mark, dueRenewals([site(true)], at('2026-04-02'))[0]?.mark)
  assert.equal(dueRenewals([site(false)], at('2026-04-01')).length, 0)
})

// While one website still holds a report of an older end day, the card keeps the one
// window of the newest reports. The older report adds only its days inside it.
await test('websites with reports of different end days share one window', () => {
  const site = (indicators: unknown) =>
    liveWebsite(
      WorkspaceOverview.parse({
        workspaceId: randomUUID(),
        organizationId: randomUUID(),
        organization: 'Local',
        domain: 'one.example',
        revision: 1,
        accessRevision: 'a'.repeat(64),
        canStart: true,
        origin: null,
        httpReady: false,
        latest: null,
        operations: [],
        indicators,
      }),
      0,
      true,
      '30',
    )
  // The same thirty daily readings, reported for a window that ends two days earlier.
  const earlier = {
    ...search,
    current: {
      ...search.current,
      period: {
        from: shiftDay(search.current.period.from, -2),
        to: shiftDay(search.current.period.to, -2),
      },
      days: search.current.days.map((day) => ({ ...day, date: shiftDay(day.date, -2) })),
    },
    previous: null,
  }
  const total = aggregate([site({ search }), site({ search: earlier })], 'g')
  assert.equal(total.period?.from, search.current.period.from)
  assert.equal(total.period?.to, search.current.period.to)
  assert.equal(total.period?.through, shiftDay(search.current.period.to, -2))
  assert.equal(total.series[0]?.line.length, 30)
  const own = search.current.values.clicks
  const shared = earlier.current.days.slice(2).reduce((n, day) => n + day.clicks, 0)
  assert.equal(total.series[0]?.value, own + shared)
  assert.equal(total.series[0]?.line.at(-1), search.current.days.at(-1)?.clicks)
})
