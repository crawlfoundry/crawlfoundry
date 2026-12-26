import type { MissingReason } from '@crawlfoundry/contracts/agent/common'
import type { Measures } from '@crawlfoundry/contracts/measures'
import { shiftDay, windowDays } from '@crawlfoundry/contracts/monitoring'
import { measuredCalendar, searchKind, visitorKind } from '@crawlfoundry/contracts/measured-calendar'
import type { measuredReports } from '@crawlfoundry/database'

// Measures for alert rules on stored reports, without storage or texts of their own. Each
// answers whether a limit was crossed. What cannot be said stays unknown with its reason,
// so an open day or a new source never raises an alarm.
type Search = measuredReports.StoredDays<'googleSearch'> | null
type Visitors = measuredReports.StoredDays<'monitoring'> | null
type Unknown = { state: 'unknown'; reason: MissingReason | 'too_small' }
export type DropSignal =
  | Unknown
  // Percent lost against the same number of days right before.
  | { state: 'raised' | 'quiet'; before: number; now: number; percent: number; from: string; to: string }
// Whole weeks, so weekends never count as a loss. `minimum`: smallest value before.
export type DropLimit = { percent: number; minimum?: number; days?: 7 | 14 | 28 }
const unknown = (reason: Unknown['reason']): Unknown => ({ state: 'unknown', reason })

function dropped<T extends Measures>(
  { last, compare }: Pick<ReturnType<typeof measuredCalendar<{ date: string }, T>>, 'last' | 'compare'>,
  metric: keyof T & keyof Measures,
  { percent, minimum = 50, days = 7 }: DropLimit,
): DropSignal {
  if (!last) return unknown('not_measured')
  const from = shiftDay(last, 1 - days)
  const found = compare({ from, to: last }, { from: shiftDay(from, -days), to: shiftDay(from, -1) })
  const now = found.current.values?.[metric]
  const before = found.compare.values?.[metric]
  if (!found.change || now == null || before == null) return unknown('not_delivered')
  if (before < minimum) return unknown('too_small')
  const lost = ((before - now) / before) * 100
  return { state: lost >= percent ? 'raised' : 'quiet', before, now, percent: lost, from, to: last }
}
export const clicksDropped = (found: Search, limit: DropLimit): DropSignal =>
  found
    ? dropped(measuredCalendar(found.reports, searchKind), 'clicks', limit)
    : unknown('not_connected')
// Visits, since people of several days cannot be added up.
export const visitsDropped = (found: Visitors, limit: DropLimit): DropSignal =>
  found
    ? dropped(measuredCalendar(found.reports, visitorKind), 'visits', limit)
    : unknown('not_connected')

export type OutageSignal =
  | Unknown
  | { state: 'quiet' }
  // read: the source refuses the read. late: it delivers no new days. silent: it delivers
  // days without a single visit or impression, although there were some before.
  | { state: 'raised'; cause: 'read' | 'late' | 'silent'; since: string }
export type OutageLimit = { days?: number; minimum?: number }
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const usualDelay = { googleSearch: 7, monitoring: 2 }

export function measurementStopped(
  source: { googleSearch: Search } | { monitoring: Visitors },
  now: number,
  { days = 2, minimum = 20 }: OutageLimit = {},
): OutageSignal {
  const search = 'googleSearch' in source
  const found = search ? source.googleSearch : source.monitoring
  if (!found) return unknown('not_connected')
  const { fetchedAt, issue, through } = found.source
  if (!fetchedAt || !through) return unknown('not_measured')
  if (issue && now - fetchedAt >= days * 86400000)
    return { state: 'raised', cause: 'read', since: dayOf(fetchedAt) }
  const calendar = search
    ? measuredCalendar(source.googleSearch?.reports ?? [], searchKind)
    : measuredCalendar(source.monitoring?.reports ?? [], visitorKind)
  const { last } = calendar
  if (!last) return unknown('not_measured')
  if (windowDays({ from: last, to: through }) - 1 >= usualDelay[search ? 'googleSearch' : 'monitoring'])
    return { state: 'raised', cause: 'late', since: shiftDay(last, 1) }
  const seen = (from: string, to: string): number => {
    const values: Measures | null = calendar.of({ from, to }).values
    return (search ? values?.impressions : (values?.visits ?? values?.views)) ?? 0
  }
  const from = shiftDay(last, 1 - days)
  if (seen(from, last)) return { state: 'quiet' }
  // As many visits as usual would have been expected in this time.
  const usual = (seen(shiftDay(from, -14), shiftDay(from, -1)) / 14) * days
  return usual >= minimum ? { state: 'raised', cause: 'silent', since: from } : unknown('too_small')
}
