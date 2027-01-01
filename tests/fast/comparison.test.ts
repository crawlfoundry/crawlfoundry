// What a page shows of a comparison, without a browser: the year before from two answers of the
// server, nothing at all, and from when the year before works.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GoogleReport, PeriodSeries } from '@crawlfoundry/contracts/monitoring'
import { compareAddress, compareChoice, yearFrom } from '../../apps/web/src/comparison.ts'
import { comparedReport } from '../../apps/web/src/compared-report.ts'
import { translator } from '../../apps/web/src/messages.ts'

const t = translator('de')
const values = (clicks: number) => ({ clicks, impressions: clicks * 10, position: 4 })
const day = (date: string, clicks: number) => ({ date, ...values(clicks) })
const report = GoogleReport.parse({
  kind: 'search',
  current: {
    period: { from: '2026-12-01', to: '2026-12-03' },
    values: values(9),
    days: [day('2026-12-01', 4), day('2026-12-02', 5)],
  },
  previous: {
    period: { from: '2026-11-28', to: '2026-11-30' },
    values: values(6),
    days: [day('2026-11-28', 6)],
  },
  groups: { query: [{ name: 'rosen', ...values(9), previous: values(6) }] },
  partial: false,
})
const long = PeriodSeries.parse({
  kind: 'search',
  current: {
    period: { from: '2025-11-30', to: '2026-12-03' },
    values: values(20),
    days: [day('2025-11-30', 1), day('2025-12-01', 2), day('2025-12-02', 3), day('2025-12-04', 7)],
  },
  previous: null,
})

await test('the year before replaces totals and days, lists without it claim nothing', () => {
  assert.equal(comparedReport(report, 'previous'), report)
  const year = comparedReport(
    report,
    'year',
    {
      period: { from: '2025-12-01', to: '2025-12-02' },
      values: { ...values(5), ctr: 0.1 },
    },
    long,
  )
  assert.ok(year.kind === 'search')
  assert.deepEqual(year.previous?.values, values(5))
  assert.deepEqual(year.previous?.period, { from: '2025-12-01', to: '2025-12-03' })
  assert.equal(year.previous?.availableTo, '2025-12-02')
  assert.deepEqual(
    year.previous?.days.map(({ date }) => date),
    ['2025-12-01', '2025-12-02'],
  )
  // The list only knows the period before. That figure must not stand under another name.
  assert.equal(year.groups.query?.[0]?.previous, null)
  assert.deepEqual(year.current, report.current)
})

await test('without a comparison or without measurements no earlier figure is left', () => {
  const none = comparedReport(report, 'none')
  const missing = comparedReport(report, 'year', { reason: 'no_comparison', availableFrom: null })
  for (const result of [none, missing]) {
    assert.ok(result.kind === 'search')
    assert.equal(result.previous, null)
    assert.equal(result.groups.query?.[0]?.previous, null)
    assert.deepEqual(result.current, report.current)
  }
  assert.equal(report.groups.query?.[0]?.previous?.clicks, 6)
})

await test('a missing year names its month only when it lies ahead', () => {
  const now = Date.parse('2026-12-30T12:00:00Z')
  assert.equal(yearFrom(t, 'de', '2026-06-15', 30, now), 'Möglich ab Juli 2027')
  assert.equal(yearFrom(t, 'de', null, 30, now), 'Für das Vorjahr fehlen Daten')
  assert.equal(yearFrom(t, 'de', '2024-06-15', 30, now), 'Für das Vorjahr fehlen Daten')
})

await test('the state names the choice and why it shows nothing, the address only what differs', () => {
  const state = (choice: Parameters<typeof compareChoice>[1]) => {
    const { state, on } = compareChoice(t, choice)
    return [state, on]
  }
  const change = () => undefined
  assert.deepEqual(state({ value: 'previous', change }), ['Vergleich: Zeitraum davor', true])
  assert.deepEqual(state({ value: 'none', change }), ['Ohne Vergleich', false])
  assert.deepEqual(state({ value: 'year', change, blocked: { year: 'Möglich ab Mai 2027' } }), [
    'Vergleich: Vorjahr · Möglich ab Mai 2027',
    false,
  ])
  assert.equal(compareAddress('previous'), undefined)
  assert.equal(compareAddress('none'), 'none')
  assert.equal(compareAddress('none', 'none'), undefined)
})
