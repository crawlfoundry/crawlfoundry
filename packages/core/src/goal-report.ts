import type { Window } from '@crawlfoundry/contracts/analytics'
import { shiftDay, windowDays, type AiServiceId } from '@crawlfoundry/contracts/monitoring'
import {
  courseMeasures,
  flowPages,
  readableEvent,
  type CourseMeasure,
  type CourseRow,
  type GoalQuery,
  type GoalReading,
  type GoalReport,
  type GoalValues,
} from '@crawlfoundry/contracts/visitor-goals'
import { split } from '@crawlfoundry/contracts/measured-calendar'

// The figures of the page with the goals: one stored reading, a part of its period and a channel.
type Span = [first: number, last: number]
type Sums = Record<CourseMeasure, number>
const none = (): Sums => ({ visits: 0, goals: 0, purchases: 0, revenue: 0 })
const day = 86_400_000

function sum(values: readonly number[] | undefined, [first, last]: Span) {
  let total = 0
  for (let i = first; i <= last; i++) total += values?.[i] ?? 0
  return total
}
function add(rows: readonly CourseRow[], span: Span) {
  const total = none()
  for (const row of rows) for (const key of courseMeasures) total[key] += sum(row[key], span)
  return total
}
const rounded = (n: number) => Math.round(n * 10) / 10
const rateOf = (goals: number, visits: number) => (visits ? rounded((goals / visits) * 100) : null)

// A source that began inside the period before leaves nothing to compare. A few quiet days are
// no beginning: at the usual pace the gap must have cost ten visits.
function beginning(before: readonly number[], now: readonly number[], start: string) {
  const all = [...before, ...now]
  const first = all.findIndex((visits) => visits > 0)
  if (first <= 0) return null
  const usual = sum(all, [first, all.length - 1]) / (all.length - first)
  return usual * Math.min(first, before.length) >= 10 ? shiftDay(start, first) : null
}

export function goalReport(
  reading: GoalReading,
  period: Window,
  labels: Readonly<Record<string, string>>,
  query: Omit<GoalQuery, 'span'>,
): GoalReport {
  const size = windowDays(period)
  const units = split(period, reading.unit)
  const chosen = query.channel === undefined ? -1 : reading.channels.indexOf(query.channel)
  const selected = <T extends { channel: number | null }>(rows: readonly T[]) =>
    chosen < 0 ? rows : rows.filter((row) => row.channel === chosen)

  // The chosen part, in whole steps of the course and in whole units of the finer figures.
  const interval = query.interval ?? (size <= 90 ? 'day' : 'week')
  const steps = split(period, interval)
  const inside = (value: string) =>
    value < period.from ? period.from : value > period.to ? period.to : value
  const overlapping = (parts: readonly Window[], part: Window) =>
    parts
      .map((unit, index) => ({ ...unit, index }))
      .filter(({ from, to }) => to >= part.from && from <= part.to)
  const reached =
    query.from && query.to ? overlapping(steps, { from: inside(query.from), to: inside(query.to) }) : []
  const touched = overlapping(units, {
    from: reached[0]?.from ?? period.from,
    to: reached.at(-1)?.to ?? period.to,
  })
  const from = touched[0]?.from ?? period.from
  const to = touched.at(-1)?.to ?? period.to
  const whole = from === period.from && to === period.to
  const dayOf = (value: string) => (Date.parse(value) - Date.parse(period.from)) / day
  const days: Span = [dayOf(from), dayOf(to)]
  const parts: Span = [touched[0]?.index ?? 0, touched.at(-1)?.index ?? units.length - 1]
  const everyDay: Span = [0, size - 1]

  const { daily } = reading
  const visitsOn = (side: 'now' | 'before') =>
    Array.from({ length: size }, (_, i) =>
      daily.reduce((total, row) => total + (row[side].visits?.[i] ?? 0), 0),
    )
  const since = beginning(visitsOn('before'), visitsOn('now'), shiftDay(period.from, -size))
  const compared = since === null

  const values = ({ visits, goals, purchases, revenue }: Sums): GoalValues => ({
    ...{ visits, goals, purchases },
    rate: rateOf(goals, visits),
    revenue: reading.currency ? revenue : null,
  })
  const course = selected(daily)
  const total = (side: 'now' | 'before', span: Span) =>
    values(
      add(
        course.map((row) => row[side]),
        span,
      ),
    )
  const [now, before] = [total('now', days), compared ? total('before', days) : null]
  const moved = <K extends keyof GoalValues>(key: K) => ({
    value: now[key],
    before: before ? before[key] : null,
  })

  const ever = add(
    daily.flatMap((row) => [row.now, row.before]),
    everyDay,
  )

  const nameOf = (channel: number | null) =>
    channel === null ? null : (reading.channels[channel] ?? null)
  const everywhere = daily.map((row) => ({ channel: row.channel, sums: add([row.now], days) }))
  const channels = daily.flatMap((row, index) => {
    const sums = everywhere[index]?.sums ?? none()
    const earlier = sum(row.before.visits, days)
    // All others only appear when there are any.
    if (row.channel === null && !courseMeasures.some((key) => sums[key]) && !earlier) return []
    return [{ name: nameOf(row.channel), ...values(sums), visitsBefore: compared ? earlier : null }]
  })

  // Pages by the visits of every channel. What they leave over belongs to all other pages.
  type Page = { path: string | null; sums: Sums; from: Map<number | null, number> }
  const page = (path: string | null, rows: { channel: number | null; sums: Sums }[]): Page => {
    const sums = none()
    for (const row of selected(rows)) for (const key of courseMeasures) sums[key] += row.sums[key]
    return { path, sums, from: new Map(rows.map((row) => [row.channel, row.sums.visits])) }
  }
  const all = (row: Page) => [...row.from.values()].reduce((a, b) => a + b, 0)
  const listed = reading.pages
    .map(({ path, channels }) => ({
      path,
      rows: channels.map((row) => ({ channel: row.channel, sums: add([row], parts) })),
    }))
    .map(({ path, rows }) => ({ rows, row: page(path, rows) }))
    .filter(({ row }) => all(row) > 0)
    .sort((a, b) => all(b.row) - all(a.row))
  const left = everywhere.map(({ channel, sums }) => {
    const rest = { ...sums }
    for (const { rows } of listed)
      for (const row of rows)
        if (row.channel === channel) for (const key of courseMeasures) rest[key] -= row.sums[key]
    // Google rounds each table for itself, so a remainder can fall just below zero.
    for (const key of ['visits', 'goals', 'purchases'] as const) rest[key] = Math.max(0, rest[key])
    return { channel, sums: rest }
  })
  const pageRow = ({ path, sums }: Page) => ({ path, ...values(sums) })
  const rest = page(null, left)
  const hasRest = left.some(({ sums }) => sums.visits > 0)
  const pages = [...listed.map(({ row }) => pageRow(row)), ...(hasRest ? [pageRow(rest)] : [])]
  // Seven pages to look at, and one row for the remainder.
  const top = listed.slice(0, flowPages)
  const folded = [...listed.slice(flowPages).flatMap(({ rows }) => rows), ...left]
  const merged = page(
    null,
    [...new Set(folded.map((row) => row.channel))].map((channel) => {
      const sums = none()
      for (const row of folded)
        if (row.channel === channel) for (const key of courseMeasures) sums[key] += row.sums[key]
      return { channel, sums }
    }),
  )
  const flow = [...top.map(({ row }) => row), ...(all(merged) > 0 ? [merged] : [])].map((row) => ({
    ...pageRow(row),
    from: [...row.from]
      .filter(([, visits]) => visits > 0)
      .map(([channel, visits]) => ({ name: nameOf(channel), visits })),
  }))

  const services = new Map<AiServiceId, number>()
  for (const { id, visits } of selected(reading.services)) {
    const n = sum(visits, parts)
    if (n) services.set(id, (services.get(id) ?? 0) + n)
  }
  const assisted = [...services.values()].reduce((a, b) => a + b, 0)

  return {
    period,
    section: whole ? null : { from, to },
    compare: compared ? { from: shiftDay(from, -size), to: shiftDay(to, -size) } : null,
    since,
    channel: nameOf(chosen < 0 ? null : chosen),
    unit: reading.unit,
    interval,
    currency: reading.currency,
    withheld: reading.withheld,
    sells: { purchases: ever.purchases > 0, revenue: !!reading.currency && ever.revenue !== 0 },
    goalCount: reading.goals.length,
    totals: {
      visits: moved('visits'),
      goals: moved('goals'),
      rate: moved('rate'),
      purchases: moved('purchases'),
      revenue: moved('revenue'),
    },
    series: steps.map((part) => {
      const span: Span = [dayOf(part.from), dayOf(part.to)]
      return { ...part, now: total('now', span), before: compared ? total('before', span) : null }
    }),
    channels,
    pages,
    flow,
    goals: reading.goals
      .map(({ event, channels }) => {
        const rows = selected(channels)
        const own = Object.hasOwn(labels, event) ? labels[event] : undefined
        return {
          event,
          label: own ?? readableEvent(event),
          own: own !== undefined,
          value: rows.reduce((n, row) => n + sum(row.now, parts), 0),
          // Known for the whole period before only.
          before: whole && compared ? rows.reduce((n, row) => n + row.before, 0) : null,
        }
      })
      .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label)),
    searches: reading.searches
      .map(({ term, channels }) => ({
        term,
        count: selected(channels).reduce((n, row) => n + sum(row.now, parts), 0),
      }))
      .filter((row) => row.count > 0)
      .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term)),
    ai: {
      visits: assisted,
      share: now.visits ? rounded(Math.min(100, (assisted / now.visits) * 100)) : null,
      services: [...services]
        .map(([id, visits]) => ({ id, visits }))
        .sort((a, b) => b.visits - a.visits),
      series: units.map((unit, index) => ({
        ...unit,
        visits: selected(reading.services).reduce((n, row) => n + (row.visits[index] ?? 0), 0),
      })),
    },
  }
}
