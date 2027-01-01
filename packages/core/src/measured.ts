import type { MeasuredSource, PeriodChoice } from '@crawlfoundry/contracts/agent/measurement'
import {
  comparedWindow,
  measuredCalendar,
  searchKind,
  visitorKind,
  type Kind,
  type StoredReport,
} from '@crawlfoundry/contracts/measured-calendar'
import type { Measures } from '@crawlfoundry/contracts/measures'
import { shiftDay, windowEnding } from '@crawlfoundry/contracts/monitoring'
import type { PeriodResult } from '@crawlfoundry/contracts/sources'
import { measuredReports, type Scope, type Tx } from '@crawlfoundry/database'

// Compare only days of the same bound source. A selected search row is never a site total.
export async function withComparison(
  tx: Tx,
  s: Scope,
  value: PeriodResult,
  compare?: 'year' | 'previous',
) {
  if (!compare) return value
  return { ...value, comparison: await comparisonOf(tx, s, value, compare) }
}

async function comparisonOf(tx: Tx, s: Scope, value: PeriodResult, compare: 'year' | 'previous') {
  const calendar =
    value.feature === 'googleSearch'
      ? measuredCalendar((await measuredReports.days(tx, s, 'googleSearch'))?.reports ?? [], searchKind)
      : measuredCalendar((await measuredReports.days(tx, s, 'monitoring'))?.reports ?? [], visitorKind)
  const missing = { reason: 'no_comparison' as const, availableFrom: calendar.first }
  if (!value.series || value.selection) return missing
  const current = value.series.current.period
  const { then, size, even } = calendar.pair(current, comparedWindow(current, compare))
  if (!even || !then.values) return missing
  const period = { from: then.from, to: shiftDay(then.from, size - 1) }
  return { period, values: then.values }
}

export function chosenPeriods({ last, period, compare = 'none' }: PeriodChoice, through: string) {
  const current = period ?? windowEnding(Date.parse(through), last ?? 30).current
  return { current, compare: compare === 'none' ? null : comparedWindow(current, compare) }
}

// The whole answer of summary and course. The capability only has to name the period.
export function performanceIn<D extends { date: string }, T extends Measures>(
  found: { source: MeasuredSource; reports: readonly StoredReport<D>[] } | null,
  kind: Kind<D, T>,
  choice: PeriodChoice,
) {
  if (!found) return { missing: 'not_connected' as const, source: null }
  const { source, reports } = found
  if (!source.through) return { missing: 'not_measured' as const, source }
  const calendar = measuredCalendar(reports, kind)
  const periods = chosenPeriods(choice, source.through)
  const { interval } = choice
  return {
    source,
    ...(periods.compare && { availableFrom: calendar.first }),
    ...(periods.compare
      ? calendar.compare(periods.current, periods.compare)
      : { current: calendar.of(periods.current), compare: null, change: null }),
    series: interval ? calendar.series(periods.current, interval) : null,
    compareSeries: interval && periods.compare ? calendar.series(periods.compare, interval) : null,
  }
}
