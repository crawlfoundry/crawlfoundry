import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  dashboardStart,
  nearestStep,
  periodSteps,
  periodWindow,
  windowEnding,
} from '@crawlfoundry/contracts/monitoring'
import { pageSearch, periodStart, periodStep } from '../../apps/web/src/period.ts'
import {
  periodOf,
  previousOf,
  rangeDays,
  rankingRanges,
  ranges,
} from '../../apps/web/src/period-range.ts'

const day = 86400000
const days = ({ from, to }: { from: string; to: string }) =>
  (Date.parse(to) - Date.parse(from)) / day + 1

await test('a period counts fixed days back and ends yesterday, the comparison right before', () => {
  assert.deepEqual(periodSteps, [7, 30, 90, 180, 365, 480])
  const now = Date.parse('2026-12-18T10:30:00Z')
  for (const step of periodSteps) {
    const { current, previous } = periodWindow(step, now)
    // Yesterday is the last complete day, whatever the time of day.
    assert.equal(current.to, '2026-12-17')
    assert.equal(days(current), step)
    assert.equal(days(previous), step)
    assert.equal(Date.parse(previous.to) + day, Date.parse(current.from))
    assert.deepEqual(periodWindow(step, Date.parse('2026-12-18T00:00:00Z')), { current, previous })
    assert.deepEqual(periodWindow(step, Date.parse('2026-12-18T23:59:59Z')), { current, previous })
  }
  assert.deepEqual(periodWindow(30, now), {
    current: { from: '2026-11-18', to: '2026-12-17' },
    previous: { from: '2026-10-19', to: '2026-11-17' },
  })
  // One month is 30 days in every month, never 28, 29 or 31.
  for (const today of ['2026-03-01', '2026-03-31', '2024-03-01', '2026-08-31'])
    assert.equal(days(periodWindow(30, Date.parse(today)).current), 30)
})

await test('the window crosses the turn of the year and a leap day by plain days', () => {
  assert.deepEqual(periodWindow(7, Date.parse('2027-01-03T08:00:00Z')), {
    current: { from: '2026-12-27', to: '2027-01-02' },
    previous: { from: '2026-12-20', to: '2026-12-26' },
  })
  assert.deepEqual(periodWindow(30, Date.parse('2027-01-01T00:00:00Z')).current, {
    from: '2026-12-02',
    to: '2026-12-31',
  })
  // 2024 has a 29 February: it is one of the 30 days, the window is no longer for it.
  assert.deepEqual(periodWindow(30, Date.parse('2024-03-16')), {
    current: { from: '2024-02-15', to: '2024-03-15' },
    previous: { from: '2024-01-16', to: '2024-02-14' },
  })
  assert.deepEqual(periodWindow(365, Date.parse('2025-03-01')).current, {
    from: '2024-03-01',
    to: '2025-02-28',
  })
  assert.deepEqual(periodWindow(365, Date.parse('2024-03-01')).current, {
    from: '2023-03-02',
    to: '2024-02-29',
  })
})

await test('a source report ends on its own last day with the same fixed length', () => {
  const last = Date.parse('2026-03-12T17:00:00Z')
  assert.deepEqual(windowEnding(last, 90), {
    current: { from: '2025-12-13', to: '2026-03-12' },
    previous: { from: '2025-09-14', to: '2025-12-12' },
  })
  assert.equal(dashboardStart(last, 90), Date.parse('2025-12-13'))
  assert.deepEqual(
    windowEnding(Date.parse('2026-12-17'), 30),
    periodWindow(30, Date.parse('2026-12-18')),
  )
})

await test('an address of an older version marks the nearest step that is at least as long', () => {
  assert.deepEqual(
    [1, 7, 28, 30, 60, 84, 90, 91, 365, 487, 900].map(nearestStep),
    [7, 7, 30, 30, 90, 90, 90, 180, 365, 480, 480],
  )
  const steps = (['7', '28', '30', '60', '84', '90', '180', '365', '480', 'all'] as const).map(
    periodStep,
  )
  assert.deepEqual(steps, ['7', '30', '30', '90', '90', '90', '180', '365', '480', '30'])
  // Nothing chosen stays nothing chosen: every page then shows one month.
  assert.equal(periodStep(undefined), undefined)
  const chosen = { zeit: '84', term: 'shop.example' } as const
  assert.deepEqual(pageSearch(chosen), { zeit: '90', term: 'shop.example' })
  const kept = { zeit: '90' } as const
  assert.equal(pageSearch(kept), kept)
  assert.equal(periodStart('90', Date.parse('2026-12-18T10:30:00Z')), Date.parse('2026-09-19'))
})

await test('rankings add two and 24 months and keep measurements of the running day', () => {
  assert.deepEqual(
    ranges.map((range) => rangeDays[range]),
    [...periodSteps],
  )
  assert.deepEqual(
    rankingRanges.filter((range) => !(ranges as readonly string[]).includes(range)),
    ['2m', '24m'],
  )
  const now = Date.parse('2026-12-18T10:30:00Z')
  const period = periodOf('3m', now)
  assert.deepEqual(period, { from: periodWindow(90, now).current.from, to: '2026-12-18' })
  assert.deepEqual(previousOf(period), { from: '2026-06-20', to: '2026-09-18' })
  assert.deepEqual(periodOf('2m', now), { from: '2026-10-19', to: '2026-12-18' })
  const long = periodOf('24m', Date.parse('2026-03-01T00:30:00+01:00'))
  assert.deepEqual(long, { from: '2024-02-29', to: '2026-02-28' })
  assert.deepEqual(previousOf(long), { from: '2022-02-28', to: '2024-02-28' })
})

await test('the ranking comparison counts today and ends right before the selected period', () => {
  const now = Date.parse('2026-01-03T08:00:00Z')
  const week = periodOf('7d', now)
  assert.deepEqual(week, { from: '2025-12-27', to: '2026-01-03' })
  assert.deepEqual(previousOf(week), { from: '2025-12-19', to: '2025-12-26' })
  for (const range of rankingRanges) {
    const current = periodOf(range, now)
    const previous = previousOf(current)
    assert.equal(days(current), rangeDays[range] + 1)
    assert.equal(days(previous), days(current))
    assert.equal(Date.parse(previous.to) + day, Date.parse(current.from))
  }
})
