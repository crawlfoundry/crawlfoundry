import { searchSummary, type Window } from '@crawlfoundry/contracts/analytics'
import {
  calendarDay,
  dailyReadings,
  dashboardStart,
  measurementTime,
  shiftDay,
  trafficTotals,
  windowDays,
} from '@crawlfoundry/contracts/monitoring'
import {
  ActivityInput,
  ContentSummary,
  DailyInput,
  SearchDays,
  VisibilitySummary,
  VisitorDays,
} from '@crawlfoundry/contracts/reader'
import {
  CitationsInput,
  CitationsPage,
  VisibilityPeriod,
  VisibilityPeriodInput,
} from '@crawlfoundry/contracts/visibility-citations'
import { measurementReader, type Database, type Principal, type Scope } from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { readerQuery } from './reader-query.ts'
import { citationPage } from './visibility-citations.ts'
import { periodSummary } from './visibility-summary.ts'

type Stored = Awaited<ReturnType<typeof measurementReader.series>>
const pageSize = 31

// Keep the report's own last date. Never silently replace a missing month
// with the default report or add unique visitors across daily buckets.
function dailyPage<T extends { date: string }, V>(
  s: Scope,
  { span, cursor }: DailyInput,
  record: Stored,
  current: { period: Window; availableFrom?: string | undefined; days: T[] },
  direct: V,
  oneDay: (day: T) => V | null,
  summarize: (days: T[]) => V | undefined,
  // How many of the newest days the source may not have delivered yet.
  lag = 0,
) {
  const { to } = current.period
  const period = { from: calendarDay(dashboardStart(Date.parse(to), span)), to }
  const expectedDays = windowDays(period)
  const availableFrom =
    current.availableFrom && current.availableFrom > current.period.from
      ? current.availableFrom
      : current.period.from
  const included = current.days.filter((d) => d.date >= availableFrom && d.date <= to)
  const sequence = dailyReadings(included, period.from, expectedDays)
  const rows = sequence.map((entry, i) => ({
    date: shiftDay(period.from, i),
    values: entry ? oneDay(entry) : null,
  }))
  const observedDays = rows.filter((row) => row.values !== null).length
  const exact = period.from === current.period.from && availableFrom === period.from
  // The newest days a source has not delivered yet are listed without values. Totals
  // cover the delivered days when none of those is missing.
  const tail = sequence.length - 1 - sequence.findLastIndex((d) => d !== undefined)
  const delivered = sequence.slice(0, sequence.length - Math.min(tail, lag))
  const known = delivered.flatMap((d) => d ?? [])
  const totals = exact
    ? direct
    : known.length > 0 && known.length === delivered.length && observedDays === known.length
      ? (summarize(known) ?? null)
      : null
  const partial = record.partial || observedDays < expectedDays || !!measurementTime(record.series)
  // Pin continuations to this client, website, calendar range and saved values.
  const token = (at: number) => at + '.' + digest(JSON.stringify([s.site, s.binding, span, record, at]))
  const offset = cursor ? Number.parseInt(cursor, 10) : 0
  if (cursor && (offset >= expectedDays || offset % pageSize !== 0 || cursor !== token(offset)))
    throw new Fault('invalid_request')
  const end = offset + pageSize
  return {
    workspaceId: s.site,
    domain: s.domain,
    span,
    period,
    availableFrom,
    expectedDays,
    observedDays,
    partial,
    fetchedAt: record.fetchedAt,
    stale: record.stale,
    source: record.saved ? 'saved_period' : 'snapshot',
    maximumCents: 0,
    totals,
    totalsBasis: exact ? 'report' : totals ? 'complete_days' : 'unavailable',
    days: rows.reverse().slice(offset, end),
    nextCursor: end < expectedDays ? token(end) : null,
    nextAction: record.stale
      ? 'refresh_source'
      : period.from < availableFrom
        ? 'save_period'
        : partial
          ? 'review_coverage'
          : 'review_days',
  } as const
}

export function searchDays(db: Database, actor: Principal, raw: DailyInput) {
  const input = DailyInput.parse(raw)
  const feature = 'googleSearch' as const
  return readerQuery(db, actor, { ...input, feature }, SearchDays, async (tx, s) => {
    const report = await measurementReader.series(tx, s, feature, input.span)
    if (report.series.kind !== 'search') throw new Fault('internal_error')
    const { current } = report.series
    return {
      feature,
      calendar: 'America/Los_Angeles' as const,
      ...dailyPage(
        s,
        input,
        report,
        current,
        searchSummary([current.values]),
        (day) => searchSummary([day]),
        searchSummary,
        // Search Console delivers final days two or three days after yesterday. The
        // stored reader series does not carry the delivered end itself.
        3,
      ),
    }
  })
}

export function visitorDays(db: Database, actor: Principal, raw: DailyInput) {
  const input = DailyInput.parse(raw)
  const feature = 'monitoring' as const
  return readerQuery(db, actor, { ...input, feature }, VisitorDays, async (tx, s) => {
    const report = await measurementReader.series(tx, s, feature, input.span)
    if (report.series.kind !== 'traffic') throw new Fault('internal_error')
    const { current, measuredThrough } = report.series
    return {
      feature,
      calendar: 'source' as const,
      measuredThrough: measuredThrough ?? null,
      partialFinalDay: !!measurementTime(report.series),
      ...dailyPage(
        s,
        input,
        report,
        current,
        current.values,
        ({ visitors, visits, views, bounce, duration }) => {
          const values = { visitors, visits, views, bounce, duration }
          return Object.values(values).some((value) => value !== null) ? values : null
        },
        trafficTotals,
      ),
    }
  })
}

function activityWindow(s: Scope, { span }: ActivityInput) {
  const asOf = Date.now()
  return {
    workspaceId: s.site,
    domain: s.domain,
    span,
    asOf,
    calendar: 'UTC',
    source: 'stored_documents',
    period: { from: calendarDay(dashboardStart(asOf, span)), to: calendarDay(asOf) },
    maximumCents: 0,
  } as const
}

export function visibilitySummary(db: Database, actor: Principal, raw: ActivityInput) {
  const input = ActivityInput.parse(raw)
  const feature = 'visibility' as const
  return readerQuery(db, actor, { ...input, feature }, VisibilitySummary, async (tx, s) => {
    const context = activityWindow(s, input)
    const counts = await measurementReader.activity(
      tx,
      s,
      feature,
      Date.parse(context.period.from),
      context.asOf,
    )
    if (!('answers' in counts)) throw new Fault('internal_error')
    return {
      ...context,
      feature,
      ...counts,
      citationMatch: 'stored_host' as const,
      nextAction: counts.answers ? ('review_records' as const) : ('no_saved_records' as const),
    }
  })
}

// The figures of the app for approved agents. Row security leaves out answers that may not leave
// Crawl Foundry, and the competitors stay with the people who may open their module.
const reach = { feature: 'visibility', excluded: 'restricted_answers' } as const
export function visibilityPeriod(db: Database, actor: Principal, raw: VisibilityPeriodInput) {
  const { origin, ...input } = VisibilityPeriodInput.parse(raw)
  const { feature, excluded } = reach
  return readerQuery(db, actor, { ...input, feature }, VisibilityPeriod, async (tx, s) => {
    const { period } = activityWindow(s, input)
    return { ...(await periodSummary(tx, s, { period, ...(origin && { origin }) })), excluded }
  })
}
export function visibilityCitationsPage(db: Database, actor: Principal, raw: CitationsInput) {
  const { workspaceId, span, origin, owner, ...listing } = CitationsInput.parse(raw)
  const { feature, excluded } = reach
  return readerQuery(db, actor, { workspaceId, feature }, CitationsPage, async (tx, s) => {
    const { period } = activityWindow(s, { workspaceId, span })
    const query = { ...listing, period, size: 25 as const, ...(origin && { origin }) }
    return { ...(await citationPage(tx, s, { ...query, ...(owner && { owner }) })), excluded }
  })
}

export function contentSummary(db: Database, actor: Principal, raw: ActivityInput) {
  const input = ActivityInput.parse(raw)
  const feature = 'content' as const
  return readerQuery(db, actor, { ...input, feature }, ContentSummary, async (tx, s) => {
    const context = activityWindow(s, input)
    const counts = await measurementReader.activity(
      tx,
      s,
      feature,
      Date.parse(context.period.from),
      context.asOf,
    )
    if (!('reviews' in counts)) throw new Fault('internal_error')
    return {
      ...context,
      feature,
      ...counts,
      nextAction: counts.reviews ? ('review_records' as const) : ('no_saved_records' as const),
    }
  })
}
