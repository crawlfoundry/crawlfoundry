import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GoogleReport, SearchDaily } from '@crawlfoundry/contracts/monitoring'
import { needsFetch, partialReport } from '../../apps/web/src/window-report-data.ts'
import {
  appearances,
  byReach,
  coveredColumns,
  readableCode,
  shareColumns,
} from '../../apps/web/src/search-dimensions-data.ts'

const day = (date: string, clicks: number) => ({ date, clicks, impressions: clicks * 10, position: 4 })
const native: GoogleReport = {
  kind: 'search',
  current: {
    period: { from: '2026-03-01', to: '2026-03-31' },
    values: { clicks: 9, impressions: 90, position: 4 },
    days: [day('2026-03-30', 4), day('2026-03-31', 5)],
  },
  previous: {
    period: { from: '2026-01-29', to: '2026-02-28' },
    values: { clicks: 3, impressions: 30, position: 5 },
    days: [],
  },
  groups: { device: [{ name: 'MOBILE', clicks: 9, impressions: 90, position: 4, previous: null }] },
  partial: true,
}

await test('a longer period shows the stored month at once, inside the whole window', () => {
  for (const [span, from] of [
    [60, '2026-01-31'],
    [90, '2026-01-01'],
    [480, '2024-12-07'],
  ] as const) {
    const report = partialReport(native, span)
    assert.ok(report && report.kind === 'search')
    // The window is the chosen one, the measured days and breakdowns stay.
    assert.deepEqual(report.current.period, { from, to: '2026-03-31' })
    assert.equal(report.current.availableFrom, '2026-03-01')
    assert.deepEqual(report.current.days, native.current.days)
    assert.deepEqual(report.current.values, native.current.values)
    assert.deepEqual(report.groups, native.groups)
    // A month cannot be compared with the months before a longer window.
    assert.equal(report.previous, null)
  }
  assert.equal(partialReport(native, 30), undefined)
  assert.equal(partialReport(native, 7), undefined)
})

await test('missing days are fetched once and only again for a newer day or after hours', () => {
  const now = Date.parse('2026-04-02T12:00:00Z')
  const series = { kind: 'search' as const, current: native.current, previous: null }
  const saved = { series, issue: null, fetchedAt: now - 3600000, stale: false }
  // Nothing stored for this period: fetch.
  assert.equal(
    needsFetch({ series: null, issue: null, fetchedAt: null, stale: false }, '2026-03-31', now),
    true,
  )
  // Stored and current: no request.
  assert.equal(needsFetch(saved, '2026-03-31', now), false)
  // The source's hourly refresh alone does not fetch sixteen months again.
  assert.equal(needsFetch({ ...saved, stale: true }, '2026-03-31', now), false)
  // A newer last day or figures older than six hours do.
  assert.equal(needsFetch({ ...saved, stale: true }, '2026-04-01', now), true)
  assert.equal(
    needsFetch({ ...saved, stale: true, fetchedAt: now - 7 * 3600000 }, '2026-03-31', now),
    true,
  )
  // A missing grant is shown and waits for a person. A busy source is asked again,
  // which the page limits to one attempt per stored state and visit.
  assert.equal(
    needsFetch({ ...saved, series: null, issue: 'access', stale: true }, '2026-03-31', now),
    false,
  )
  assert.equal(
    needsFetch({ ...saved, series: null, issue: 'quota', stale: true }, '2026-03-31', now),
    true,
  )
})

await test('dimension cards lead with clicks, drop empty rows and only chart covered days', () => {
  const row = (name: string, clicks: number, impressions: number) => ({ name, clicks, impressions })
  assert.deepEqual(
    byReach([
      row('Argentinien', 0, 4),
      row('Aserbaidschan', 0, 0),
      row('Deutschland', 12, 300),
      row('Chile', 0, 9),
    ]).map((r) => r.name),
    ['Deutschland', 'Chile', 'Argentinien'],
  )
  const column = (value: number) => ({ date: '2026-01-01', values: [value, 0] })
  assert.equal(coveredColumns([column(1), column(2), column(0), column(3), column(4)]), true)
  assert.equal(coveredColumns([column(1), column(0), column(0), column(3)]), false)
  assert.equal(coveredColumns([column(1)]), false)
  assert.equal(appearances.PRODUCT_SNIPPETS, 'saProduct')
  assert.equal(readableCode('SOME_NEW_CODE'), 'Some new code')
})

await test('daily shares fold into at most 45 columns and keep every value', () => {
  const length = 100
  const daily: SearchDaily = {
    from: '2026-01-01',
    parts: [
      {
        name: 'MOBILE',
        clicks: Array<number>(length).fill(2),
        impressions: Array<number>(length).fill(20),
      },
      {
        name: 'DESKTOP',
        clicks: Array<number>(length).fill(1),
        impressions: Array<number>(length).fill(10),
      },
    ],
  }
  const columns = shareColumns(daily, ['DESKTOP', 'MOBILE', 'TABLET'], 'clicks')
  assert.ok(columns.length <= 45)
  assert.equal(columns[0]?.date, '2026-01-01')
  // Order follows the requested names. An unknown part counts zero.
  assert.deepEqual(columns.at(-1)?.values, [3, 6, 0])
  assert.equal(
    columns.reduce((sum, column) => sum + (column.values[1] ?? 0), 0),
    200,
  )
  assert.equal(shareColumns(daily, ['MOBILE'], 'impressions').at(-1)?.values[0], 60)
  const short = shareColumns(
    { from: '2026-01-01', parts: [{ name: 'MOBILE', clicks: [1, 2], impressions: [3, 4] }] },
    ['MOBILE'],
    'clicks',
  )
  assert.deepEqual(short, [
    { date: '2026-01-01', values: [1] },
    { date: '2026-01-02', values: [2] },
  ])
})
