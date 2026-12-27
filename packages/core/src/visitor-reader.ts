import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { PeriodChoice, type MeasuredSource } from '@crawlfoundry/contracts/agent/measurement'
import {
  AiVisitQuery,
  AiVisitReport,
  BehaviorPage,
  BehaviorPageQuery,
  BehaviorPages,
  BehaviorPagesQuery,
  LiveVisitors,
  VisitorBreakdown,
  VisitorBreakdownQuery,
  VisitorGoals,
  VisitorPage,
  VisitorPageQuery,
  VisitorPerformance,
  VisitorVitals,
  VitalPages,
  VitalPagesQuery,
} from '@crawlfoundry/contracts/agent/visitors'
import {
  hints,
  pageActivity,
  rankedPages,
  review,
  share,
  type Hint,
  type Reviewed,
} from '@crawlfoundry/contracts/behavior'
import { behaviorAdvice } from '@crawlfoundry/contracts/measure-advice'
import { change } from '@crawlfoundry/contracts/measures'
import {
  shiftDay,
  VitalMetric,
  vitalReading,
  type Ranked,
  type TrafficReport,
} from '@crawlfoundry/contracts/monitoring'
import type { Interaction } from '@crawlfoundry/contracts/sources'
import {
  coreMetrics,
  rateVital,
  visitorScore,
  vitalDays,
  vitalDevicesFor,
  vitalLimits,
  vitalRating,
} from '@crawlfoundry/contracts/vitals'
import { visitorKind } from '@crawlfoundry/contracts/measured-calendar'
import {
  measuredReports,
  sources,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { portion, windowOf } from './listing.ts'
import { performanceIn } from './measured.ts'
import { moduleQuery } from './modules.ts'
import { pathsOf } from './search-reader.ts'
import type { WebsiteSources } from './sources.ts'

// Visitors, web vitals and behavior for programs, read from the reports the app shows.
const feature = 'monitoring' as const
const unconnected = { missing: 'not_connected', source: null } as const
const gone = (source: MeasuredSource) => ({ missing: 'not_delivered', source }) as const

export function visitorPerformance(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: PeriodChoice,
) {
  const choice = PeriodChoice.parse(input)
  return moduleQuery(feature, db, actor, site, VisitorPerformance, async (tx, s) => {
    const stored = await measuredReports.days(tx, s, feature)
    const result = performanceIn(stored, visitorKind, choice)
    if ('missing' in result) return result
    const { from, to } = result.current
    // A window assembled from several reports has no single supplier flag.
    const exact = stored?.reports.find(
      ({ current }) => current.period.from === from && current.period.to === to,
    )
    const flag = exact?.subjectToThresholding
    return flag == null ? result : { ...result, subjectToThresholding: flag }
  })
}

async function storedReport(tx: Tx, s: Scope, last = 30) {
  const found = await measuredReports.report(tx, s, feature, last)
  if (!found) return { answer: unconnected }
  const { source, readAt } = found
  const report = found.report?.kind === 'traffic' ? found.report : null
  const period = found.period?.kind === 'traffic' ? found.period : null
  const series = report ?? period
  if (!series || !readAt) return { answer: { missing: 'not_measured' as const, source } }
  const about = {
    source,
    readAt,
    period: series.current.period,
    compare: series.previous?.period ?? null,
  }
  const parts: Partial<Omit<TrafficReport, 'kind'>> = report ?? period?.breakdown ?? {}
  // Visits from AI services are only read together with a saved period.
  return { about, parts, ai: period?.ai ?? null, threshold: series.subjectToThresholding }
}

const part = ({ value, before, share }: Ranked) => ({
  ...{ value, before, share },
  change: change('visits', value, before),
})
export function visitorBreakdown(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: VisitorBreakdownQuery,
) {
  const query = VisitorBreakdownQuery.parse(input)
  const { by } = query
  const search = query.search?.toLowerCase()
  const window = windowOf(query)
  return moduleQuery(feature, db, actor, site, VisitorBreakdown, async (tx, s) => {
    const stored = await storedReport(tx, s, query.last)
    if (stored.answer) return stored.answer
    const { about, parts } = stored
    const rows = by === 'event' ? parts.events : parts.groups?.[by]
    if (!rows) return { ...gone(about.source), delivered: Object.keys(parts.groups ?? {}) }
    const { items, ...page } = portion(
      window,
      search ? rows.filter((row) => row.name.toLowerCase().includes(search)) : rows,
    )
    return {
      ...page,
      items: items.map((row) => ({ name: row.name, ...part(row) })),
      ...about,
      ...(stored.threshold != null && { subjectToThresholding: stored.threshold }),
      unit: by === 'event' ? ('events' as const) : (parts.groupMetric ?? 'visits'),
    }
  })
}

export async function visitorsOfPage(tx: Tx, s: Scope, url: string, last?: number) {
  const paths = pathsOf(url, s.domain)
  const stored = await storedReport(tx, s, last)
  if (stored.answer) return stored.answer
  const { about, parts, ai } = stored
  const { groups, goals } = parts
  if (!groups?.page && !groups?.entry && !ai) return gone(about.source)
  const own = (row: { path: string }) => paths.includes(row.path)
  const ranked = (rows: Ranked[] | undefined) => {
    const row = rows?.find(({ name }) => paths.includes(name))
    return row ? part(row) : null
  }
  const known = parts.byPage?.find(own)
  const entry = goals?.entries.find(own)
  const service = ai?.pages.find(own)
  return {
    ...about,
    path:
      [groups?.page, groups?.entry].flatMap((rows) => rows ?? []).find((row) => paths.includes(row.name))
        ?.name ??
      paths[0] ??
      '/',
    unit: parts.groupMetric ?? ('visits' as const),
    page: ranked(groups?.page),
    entry: ranked(groups?.entry),
    exit: ranked(groups?.exit),
    values: known ? visitorKind.whole(known) : null,
    channels:
      goals?.entryChannels.filter(own).map(({ channel, visits }) => ({ channel, visits })) ?? null,
    goals: entry ? { visits: entry.visits, events: entry.events } : null,
    ai: service ? { value: service.value, before: service.before } : null,
  }
}
export function visitorPage(db: Database, actor: Principal, site: WorkspaceId, input: VisitorPageQuery) {
  const { url, last } = VisitorPageQuery.parse(input)
  return moduleQuery(feature, db, actor, site, VisitorPage, (tx, s) => visitorsOfPage(tx, s, url, last))
}

export function aiVisitReport(db: Database, actor: Principal, site: WorkspaceId, input: AiVisitQuery) {
  const { last, service } = AiVisitQuery.parse(input)
  return moduleQuery(feature, db, actor, site, AiVisitReport, async (tx, s) => {
    const stored = await storedReport(tx, s, last)
    if (stored.answer) return stored.answer
    const { about, ai } = stored
    if (!ai) return gone(about.source)
    if (service) {
      const row = ai.services.find((item) => item.id === service)
      if (!row) return gone(about.source)
      return {
        ...about,
        unit: ai.unit,
        value: row.value,
        before: row.before,
        services: [row],
        pages: [],
        days: [],
      }
    }
    return {
      ...ai,
      ...about,
      days: ai.days.map((value, i) => ({ date: shiftDay(about.period.from, i), value })),
    }
  })
}

// Key events, purchases, revenue and the search of the website, with the channel of every
// first page. Only Google Analytics reports them.
export function visitorGoals(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: Pick<VisitorPageQuery, 'last'>,
) {
  const { last } = VisitorPageQuery.pick({ last: true }).parse(input)
  return moduleQuery(feature, db, actor, site, VisitorGoals, async (tx, s) => {
    const stored = await storedReport(tx, s, last)
    if (stored.answer) return stored.answer
    const { about, parts } = stored
    return parts.goals ? { ...parts.goals, ...about } : gone(about.source)
  })
}

// Asks the source once for the visitors right now, like the app does. `offset` is the time
// zone in minutes, for the numbers of the running day.
export async function visitorLive(
  db: Database,
  { live }: Pick<WebsiteSources, 'live'>,
  actor: Principal,
  site: WorkspaceId,
  offset = 0,
) {
  const found = await moduleQuery(feature, db, actor, site, VisitorPerformance, async (tx, s) =>
    performanceIn(await measuredReports.days(tx, s, feature), visitorKind, {}),
  )
  const { source } = found
  if (!source) return unconnected
  if (!source.fetchedAt) return { missing: 'not_measured' as const, source }
  const now = await live(actor, site, { id: source.id, fetchedAt: source.fetchedAt, offset })
  return LiveVisitors.parse(
    now.live
      ? {
          source,
          checkedAt: now.checkedAt,
          active: now.live.active,
          today: now.live.today,
          last30: now.live.last30,
          visitors30: now.live.visitors30,
          pages: now.live.pages,
        }
      : gone(source),
  )
}

const isCore = (metric: VitalMetric) => coreMetrics.find((name) => name === metric)
export function visitorVitals(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery(feature, db, actor, site, VisitorVitals, async (tx, s) => {
    const stored = await storedReport(tx, s)
    if (stored.answer) return stored.answer
    const { about, parts } = stored
    const { vitals } = parts
    if (!vitals) return gone(about.source)
    return {
      ...about,
      metrics: VitalMetric.options.map((metric) => {
        const { p75, count } = vitalReading(vitals, metric)
        const detail = vitals.details?.[metric]
        const core = isCore(metric)
        return {
          ...{ metric, p75, count },
          rating: vitalRating(vitals, metric),
          limits: [...vitalLimits[metric]] as [number, number],
          score: core && p75 !== null ? visitorScore(core, p75) : null,
          days: detail ? vitalDays(about.period, detail) : null,
          devices:
            (detail && vitalDevicesFor(detail))?.map((row) => ({
              ...row,
              rating: rateVital(metric, row.p75),
            })) ?? null,
        }
      }),
    }
  })
}
export function visitorVitalPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: VitalPagesQuery,
) {
  const query = VitalPagesQuery.parse(input)
  const { metric = 'lcp' } = query
  const window = windowOf(query)
  return moduleQuery(feature, db, actor, site, VitalPages, async (tx, s) => {
    const found = await measuredReports.report(tx, s, feature)
    if (!found) return unconnected
    const { source } = found
    if (!source.fetchedAt) return { missing: 'not_measured' as const, source }
    const recorded = await sources.recordedVitals(tx, s, { id: source.id, fetchedAt: source.fetchedAt })
    if (!recorded) return gone(source)
    const slow = (row: (typeof recorded.pages)[number]) => row.readings[metric].p75 ?? -1
    const { items, ...page } = portion(
      window,
      recorded.pages.toSorted((a, b) => slow(b) - slow(a) || a.path.localeCompare(b.path)),
    )
    return {
      ...page,
      items: items.map(({ path, readings }) => ({
        path,
        metrics: VitalMetric.options.map((name) => {
          const { p75, count } = readings[name]
          return { metric: name, p75, rating: p75 === null ? null : rateVital(name, p75), count }
        }),
      })),
      source,
      readAt: source.fetchedAt,
    }
  })
}

// Behavior is recorded by the own counter only, for the last thirty days up to now.
async function recording(tx: Tx, s: Scope, page: string | null) {
  const found = await measuredReports.report(tx, s, feature)
  if (!found) return { answer: unconnected }
  const { source } = found
  const data =
    source.provider === 'tracking' ? await sources.behavior(tx, s, { id: source.id, page }) : undefined
  return data ? { source, data } : { answer: gone(source) }
}
const activity = (row: Reviewed, locale: 'de' | 'en') => ({
  path: row.path,
  views: row.views,
  scroll75: row.scroll75,
  reach: row.reach === null ? null : row.reach * 100,
  ...{ clicks: row.clicks, dead: row.dead, rage: row.rage, hint: row.hint },
  advice: behaviorAdvice(row.hint, locale),
})
export function behaviorPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: BehaviorPagesQuery,
) {
  const query = BehaviorPagesQuery.parse(input)
  const { sort = 'hint', descending = true, hint, locale = 'en' } = query
  const window = windowOf(query)
  return moduleQuery(feature, db, actor, site, BehaviorPages, async (tx, s) => {
    const { answer, data, source } = await recording(tx, s, null)
    if (answer) return answer
    const rows = rankedPages(data.summaries ?? [], { column: sort, descending }, locale)
    const { items, ...page } = portion(window, hint ? rows.filter((row) => row.hint === hint) : rows)
    return {
      ...page,
      items: items.map((row) => activity(row, locale)),
      source,
      period: data.period ?? null,
      limited: !!data.partial,
      hints: Object.fromEntries(
        hints.map((name) => [name, rows.filter((row) => row.hint === name).length]),
      ) as Record<Hint, number>,
    }
  })
}
export async function behaviorOfPage(tx: Tx, s: Scope, url: string, locale: 'de' | 'en') {
  let source: MeasuredSource | null = null
  for (const path of pathsOf(url, s.domain)) {
    const found = await recording(tx, s, path)
    if (found.answer) return found.answer
    source = found.source
    const { events } = found.data
    const row = pageActivity(path, events)
    if (!row) continue
    const of = (event: Interaction['event']) =>
      events.flatMap((item) =>
        item.event === event ? [{ target: item.target, count: item.count }] : [],
      )
    const reached = (event: Interaction['event']) =>
      of(event).reduce<number | null>((sum, item) => (sum ?? 0) + item.count, null)
    return {
      source,
      activity: activity({ ...row, hint: review(row), reach: share(row.scroll75, row.views) }, locale),
      depth: { 25: reached('25'), 50: reached('50'), 75: reached('75'), 100: reached('100') },
      links: of('click'),
      cells: of('cell'),
      dead: of('dead'),
      rage: of('rage'),
    }
  }
  return { missing: 'not_measured' as const, source }
}
export function behaviorPage(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: BehaviorPageQuery,
) {
  const { url, locale = 'en' } = BehaviorPageQuery.parse(input)
  return moduleQuery(feature, db, actor, site, BehaviorPage, (tx, s) =>
    behaviorOfPage(tx, s, url, locale),
  )
}
