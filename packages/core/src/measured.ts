import type { MeasuredSource, PeriodChoice } from '@crawlfoundry/contracts/agent/measurement'
import {
  comparedWindow,
  measuredCalendar,
  type Kind,
  type StoredReport,
} from '@crawlfoundry/contracts/measured-calendar'
import type { Measures } from '@crawlfoundry/contracts/measures'
import { windowEnding } from '@crawlfoundry/contracts/monitoring'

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
    ...(periods.compare
      ? calendar.compare(periods.current, periods.compare)
      : { current: calendar.of(periods.current), compare: null, change: null }),
    series: interval ? calendar.series(periods.current, interval) : null,
    compareSeries: interval && periods.compare ? calendar.series(periods.compare, interval) : null,
  }
}
