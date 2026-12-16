import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import { PeriodSeries } from '@crawlfoundry/contracts/monitoring'
import { PeriodResult } from '@crawlfoundry/contracts/sources'
import {
  liveWebsite,
  localPeriod,
  needsDailyVisits,
  searchReading,
  trafficReading,
} from '../../apps/web/src/dashboard-data.ts'

const period = { from: '2026-11-16', to: '2026-12-15' }
const dates = Array.from({ length: 30 }, (_, i) =>
  new Date(Date.UTC(2026, 10, 16 + i)).toISOString().slice(0, 10),
)
const measuredThrough = Date.parse('2026-12-15T12:00Z')
const captured = { fetchedAt: measuredThrough + 1000, stale: false }
const traffic = {
  kind: 'traffic' as const,
  measuredThrough,
  current: {
    period,
    values: { visitors: 1, visits: 708, views: 708, bounce: 0, duration: 10 },
    days: dates.map((date) => {
      const visits = date === period.to ? 12 : 24
      return { date, visitors: 1, visits, views: visits, bounce: 0, duration: 10 }
    }),
  },
  previous: null,
}
const search = {
  kind: 'search' as const,
  current: {
    period,
    values: { clicks: 30, impressions: 320, position: 2 },
    days: dates.map((date) => ({
      date,
      clicks: 1,
      impressions: date === period.to ? 30 : 10,
      position: date === period.to ? 8 : 2,
    })),
  },
  previous: null,
}

await test('a noon cutoff cannot be compared to seven full days at one visit per hour', () => {
  const week = localPeriod(traffic, 7)
  assert.ok(week?.kind === 'traffic')
  PeriodSeries.parse(week)
  assert.equal(week.measuredThrough, measuredThrough)
  assert.deepEqual(week.current.period, { from: '2026-12-09', to: '2026-12-15' })
  assert.deepEqual(week.current.values, {
    visitors: null,
    visits: 156,
    views: 156,
    bounce: 0,
    duration: 10,
  })
  assert.equal(week.previous, null)
  const row = trafficReading({ ...traffic, ...captured }, '7')
  assert.deepEqual(row?.values, [156, 156, 0, 10])
  assert.equal(row?.previous, undefined)
  assert.equal(row?.change, null)
  const previous = {
    period: { from: '2026-10-17', to: '2026-11-15' },
    values: traffic.current.values,
    days: [],
  }
  assert.equal(trafficReading({ ...traffic, ...captured, previous }, '30')?.change, 0)
  const closed = { ...traffic, measuredThrough: Date.parse('2026-12-15T23:59:59.999Z') }
  assert.equal(localPeriod(closed, 7)?.previous?.days.length, 7)
  assert.equal(trafficReading({ ...closed, ...captured }, '7')?.previous?.[0], 168)
})

await test('visitor counts stay daily when the source supplies no daily sessions', () => {
  const days = traffic.current.days.map((row) => ({ ...row, visits: null }))
  const onlyViews = { ...traffic, current: { ...traffic.current, days } }
  const week = localPeriod(onlyViews, 7)
  assert.ok(week?.kind === 'traffic')
  assert.deepEqual(week.current.values, {
    visitors: null,
    visits: null,
    views: 156,
    bounce: null,
    duration: null,
  })
  assert.ok(week.current.days.every((d) => d.visitors === 1))
  assert.equal(
    localPeriod(
      {
        ...onlyViews,
        current: { ...onlyViews.current, days: days.map((d) => ({ ...d, views: null })) },
      },
      7,
    ),
    undefined,
  )
})

await test('local search and dashboard agree on dates, CTR and impression-weighted positions', () => {
  const week = localPeriod(search, 7)
  assert.ok(week?.kind === 'search')
  PeriodSeries.parse(week)
  assert.equal(week.breakdown, undefined)
  assert.deepEqual(week.current.values, { clicks: 7, impressions: 90, position: 4 })
  assert.deepEqual(week.previous?.period, { from: '2026-12-02', to: '2026-12-08' })
  assert.deepEqual(searchReading({ ...search, ...captured }, '7')?.values, [7, 90, 700 / 90, 4])
  assert.equal(localPeriod(search, 30), undefined)
  assert.equal(localPeriod(search, 60), undefined)
  const cut = (availableFrom: string) =>
    localPeriod({ ...search, current: { ...search.current, availableFrom } }, 7)
  assert.equal(cut('2026-12-09')?.previous, null)
  assert.equal(cut('2026-12-10'), undefined)
  for (const days of [
    search.current.days.slice(0, -1),
    [...search.current.days, ...search.current.days.slice(-1)],
  ]) {
    assert.equal(localPeriod({ ...search, current: { ...search.current, days } }, 7), undefined)
  }
})

await test('a retained account cannot contribute native, derived or saved measurements', () => {
  const history = { key: 'a'.repeat(64), canRefresh: false, saved: [], previousAccount: true as const }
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
    indicators: {
      traffic: { ...captured, history, current: traffic.current, previous: null, measuredThrough },
      search: { ...captured, history, current: search.current, previous: null },
    },
  })
  const saved = (report: PeriodSeries) =>
    PeriodResult.parse({
      ...captured,
      workspaceId: site.workspaceId,
      feature: report.kind === 'traffic' ? 'monitoring' : 'googleSearch',
      key: history.key,
      span: 7,
      series: localPeriod(report, 7),
      issue: null,
      selection: null,
    })
  assert.equal(needsDailyVisits(site.indicators?.traffic, '7'), false)
  for (const row of [
    liveWebsite(site, 0, true, '30'),
    liveWebsite(site, 0, true, '7'),
    liveWebsite(site, 0, true, '7', false, { b: saved(traffic), g: saved(search) }),
  ]) {
    assert.equal(row.b, null)
    assert.equal(row.g, null)
  }
})
