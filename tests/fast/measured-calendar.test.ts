import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MeasuredSource } from '@crawlfoundry/contracts/agent/measurement'
import { searchSummary, type SearchValue } from '@crawlfoundry/contracts/analytics'
import { shiftDay, windowDays, windowEnding } from '@crawlfoundry/contracts/monitoring'
import { measuredCalendar, searchKind, visitorKind } from '@crawlfoundry/contracts/measured-calendar'
import { chosenPeriods, performanceIn } from '@crawlfoundry/core'

const through = '2026-03-31'
const source: MeasuredSource = {
  id: '7f3f0d52-6a3b-4d5e-9d0b-0a5a4a1f3c11',
  provider: 'gsc',
  name: 'garden.example',
  fetchedAt: Date.parse('2026-04-01T06:00:00Z'),
  through,
  spans: [30],
  issue: null,
}
// One click more on every later day, ten impressions a day, always on position 5.
const day = (date: string): SearchValue & { date: string } => ({
  date,
  clicks: Math.round((Date.parse(date) - Date.parse('2025-01-01')) / 86400000),
  impressions: 1000,
  position: 5,
})
function series(from: string, to: string, last = to) {
  const days = Array.from({ length: windowDays({ from, to: last }) }, (_, i) => day(shiftDay(from, i)))
  const { clicks, impressions, position } = searchSummary(days)
  return { period: { from, to }, availableTo: last, values: { clicks, impressions, position }, days }
}
const span = (days: number, delivered = through) => {
  const { current, previous } = windowEnding(Date.parse(through), days)
  return {
    current: series(current.from, current.to, delivered),
    previous: series(previous.from, previous.to),
  }
}

await test('open days stay empty and a comparison only counts equally many delivered days', () => {
  // Search Console is three days late.
  const found = { source, reports: [span(30, '2026-03-28')] }
  const answer = performanceIn(found, searchKind, { compare: 'previous', interval: 'week' })
  assert.ok('current' in answer)
  const { current, compare, change, series: weeks } = answer
  assert.deepEqual(
    [current.from, current.to, current.days, current.known],
    ['2026-03-02', through, 30, 27],
  )
  assert.equal(current.values?.clicks, found.reports[0]?.current.values.clicks)
  assert.deepEqual([compare?.from, compare?.to, compare?.known], ['2026-01-31', '2026-03-01', 27])
  // Thirty clicks more on each of the 27 days.
  assert.equal((current.values?.clicks ?? 0) - (compare?.values?.clicks ?? 0), 27 * 30)
  assert.ok((change?.clicks ?? 0) > 0)
  assert.equal(change?.position, 0)
  assert.deepEqual(
    weeks?.map((week) => [week.from, week.to, week.known]),
    [
      ['2026-03-02', '2026-03-08', 7],
      ['2026-03-09', '2026-03-15', 7],
      ['2026-03-16', '2026-03-22', 7],
      ['2026-03-23', '2026-03-29', 6],
      ['2026-03-30', '2026-03-31', 0],
    ],
  )
  assert.deepEqual([weeks?.at(-1)?.values, weeks?.at(-1)?.missing], [null, 'not_delivered'])
})

await test('the year before is read from the longest stored report, otherwise the reason is named', () => {
  const short = performanceIn({ source, reports: [span(30)] }, searchKind, { compare: 'year' })
  assert.ok('current' in short)
  assert.deepEqual(
    [short.compare?.values, short.compare?.missing, short.change],
    [null, 'not_measured', null],
  )

  const long = performanceIn(
    { source, reports: [span(30), { ...span(480), previous: null }] },
    searchKind,
    { compare: 'year', interval: 'month' },
  )
  assert.ok('current' in long)
  assert.deepEqual([long.compare?.from, long.compare?.to], ['2025-03-02', '2025-03-31'])
  assert.equal((long.current.values?.clicks ?? 0) - (long.compare?.values?.clicks ?? 0), 30 * 365)
  assert.deepEqual(
    long.series?.map(({ from, to, known }) => [from, to, known]),
    [['2026-03-02', '2026-03-31', 30]],
  )
  // The end of February keeps its length in a leap year.
  assert.deepEqual(
    chosenPeriods({ period: { from: '2028-02-29', to: '2028-03-01' }, compare: 'year' }, '2028-03-31')
      .compare,
    { from: '2027-02-28', to: '2027-03-01' },
  )
})

await test('unique visitors are only stated for periods that were read as one', () => {
  const values = { visitors: 40, visits: 60, views: 90, bounce: 50, duration: 30 }
  const { current } = windowEnding(Date.parse(through), 7)
  const days = Array.from({ length: 7 }, (_, i) => ({
    ...{ visitors: 10, visits: 10, views: 15, bounce: 50, duration: 30 },
    date: shiftDay(current.from, i),
  }))
  const reports = [{ current: { period: current, values, days }, previous: null }]
  const whole = performanceIn({ source, reports }, visitorKind, { last: 7, interval: 'day' })
  assert.ok('current' in whole)
  assert.deepEqual(whole.current.values, values)
  assert.equal(whole.series?.[0]?.values?.visitors, 10)
  const part = performanceIn({ source, reports }, visitorKind, {
    period: { from: shiftDay(current.from, 1), to: current.to },
  })
  assert.ok('current' in part)
  assert.deepEqual([part.current.values?.visitors, part.current.values?.visits], [null, 60])
  assert.equal(performanceIn(null, visitorKind, {}).missing, 'not_connected')
})

await test('visitors compare two complete months of different length, never one with a gap', () => {
  const day = { visitors: 10, visits: 10, views: 15, bounce: 50, duration: 30 }
  const month = (from: string, to: string, skip = 0) => ({
    period: { from, to },
    values: day,
    days: Array.from({ length: windowDays({ from, to }) - skip }, (_, i) => ({
      ...day,
      date: shiftDay(to, -i),
    })),
  })
  const february = month('2026-02-01', '2026-02-28')
  const change = (skip: number) => {
    const reports = [{ current: february, previous: month('2026-01-01', '2026-01-31', skip) }]
    const months = { from: '2026-01-01', to: '2026-01-31' }
    return measuredCalendar(reports, visitorKind).compare(february.period, months).change
  }
  assert.ok(change(0))
  assert.equal(change(10), null)
})
