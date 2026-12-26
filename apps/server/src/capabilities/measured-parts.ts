import type { z } from 'zod'
import type {
  Comparison,
  DataSource,
  Interval,
  Missing,
  Period,
  PeriodName,
} from '@crawlfoundry/contracts/agent/common'
import type { MeasuredSource, PeriodChoice } from '@crawlfoundry/contracts/agent/measurement'
import { type connection, spanOf } from '@crawlfoundry/contracts/agent/search-api'
import type { GoogleFound } from '@crawlfoundry/contracts/google'
import type { SourceFailure } from '@crawlfoundry/contracts/sources'
import { addresses, Fault, type connectedSource } from '@crawlfoundry/core'
import { time, without } from './audit-parts.ts'
import { wrong } from './execute.ts'
import { periodOf, reach } from './paging.ts'
import type { Area, Call } from './registry.ts'

// What Search Console and visitors share: periods, sources and answers without a report.
export const round = (value: number | null | undefined) =>
  value === null || value === undefined ? null : Math.round(value * 10) / 10

type Input = {
  period?: PeriodName | undefined
  from?: string | undefined
  to?: string | undefined
  compare?: Comparison | undefined
  interval?: Interval | undefined
}
export const lastOf = (period: PeriodName | undefined) => spanOf[period ?? '1m']
// Named periods end at the last day with data, exact days stay as they are.
export function choiceOf(call: Pick<Call, 'through'>, input: Input): PeriodChoice {
  const { from, to, compare, interval, period } = input
  const exact = from !== undefined || to !== undefined
  const chosen = exact ? periodOf(call, input, '1m', reach.window).period : null
  return {
    ...(chosen ? { period: chosen } : { last: lastOf(period) }),
    ...(compare && { compare }),
    ...(interval && { interval }),
  }
}

type Report = {
  source: MeasuredSource | null
  period?: Period | null
  compare?: Period | null
  readAt?: number | null
}
type Absent = { missing: Missing['reason']; source: MeasuredSource | null }
export const gone = (found: object): found is Absent => 'missing' in found
// The same answer, which also says why the source did not deliver it.
export const because = <F extends object>(found: F, next: string): F =>
  gone(found) && found.missing === 'not_delivered' ? { ...found, next } : found
// The frame of an answer from a stored report. Without one the reason stands beside fields.
export function reported(
  found: Report | Absent,
  origin: Extract<DataSource, 'search_console' | 'analytics'>,
  link: string,
  fields: string[],
) {
  const frame = { source: origin, link, asOf: found.source?.fetchedAt ?? null }
  if (gone(found)) {
    const { missing: reason, next }: Absent & { next?: string } = found
    return { ...frame, missing: [{ fields, reason, ...(next && { next }) }] }
  }
  const { period, compare = null, readAt } = found
  return { ...frame, ...(period && { period: { period, compare } }), ...(readAt && { asOf: readAt }) }
}

// One period of a summary, or its course.
type Part<T> = { from: string; to: string; days: number; known: number; values: T | null }
// Parts without any day are left out, never shown as zero. One with only some of its days says so,
// or the first month of a young source would look like a collapse.
export const course = <T, R>(series: Part<T>[] | null, read: (values: T) => R) =>
  series?.flatMap(({ from, to, days, known, values }) =>
    values ? [{ from, to, ...(known < days && { known }), ...read(values) }] : [],
  ) ?? null

type Connected = NonNullable<Awaited<ReturnType<typeof connectedSource>>['source']>
const names = Object.entries(spanOf) as [PeriodName, number][]
type Connection = { [K in keyof typeof connection]: z.infer<(typeof connection)[K]> }
export const connectionOf = ({
  spans,
  daily,
  fetchedAt,
  ...source
}: Connected): { id: string } & Connection => ({
  ...without(source, 'provider'),
  fetchedAt: time(fetchedAt),
  periods: names.flatMap(([name, span]) => (spans.includes(span) ? [name] : [])),
  daily: { mode: daily.mode, nextAt: time(daily.nextAt) },
})
export const propertiesOf = (found: GoogleFound, connected: string | undefined) => ({
  items: found.matches.map(({ account, target, name, reach }) => ({
    ...{ account, target, name, covers: reach },
    connected: account === found.current && target === connected,
  })),
  failures: found.failures,
})
// The register and its test walk through an area in order: what disconnects comes last.
export const removingLast = (found: Area): Area => ({
  ...found,
  capabilities: found.capabilities.toSorted(
    (a, b) => Number(a.right === 'delete') - Number(b.right === 'delete'),
  ),
})
// A person signs in at the provider. Programs only pass on where.
export const connectLink = ({ origin, site }: Call, path: string) => ({
  data: { url: addresses.appUrl(origin, site.path + path) },
  link: path,
})
export function sourceEdit(change: {
  target?: string | undefined
  account?: string | undefined
  dailyFetch?: boolean | undefined
}) {
  const { target, account, dailyFetch } = change
  if (!target !== !account) throw wrong(target ? 'account' : 'target', 'target_and_account')
  if (!target && dailyFetch === undefined) throw wrong('target', 'nothing_to_change')
  return { target, account, dailyFetch }
}
export function accepted(issue: SourceFailure | null) {
  if (issue === 'mismatch' || issue === 'access') throw wrong('target', 'not_in_this_account')
  if (issue) throw new Fault('unavailable')
}
export const synced = <T extends { fetchedAt: number | null }>({ fetchedAt, ...rest }: T) => ({
  ...rest,
  fetchedAt: time(fetchedAt),
})
