import type { Window } from './analytics.ts'
import type { AuditSummary } from './audit.ts'
import type { LevelCounts } from './audit-stats.ts'
import type { LinkList } from './documents.ts'
import { linksFor, linkStart, linkTotals, type LinkPeriod } from './link-list.ts'
import { rivalScore, type Library } from './keywords.ts'
import { comparedWindow, measuredCalendar, searchKind, visitorKind } from './measured-calendar.ts'
import {
  change,
  isRate,
  searchMetrics,
  visitorMetrics,
  type Measure,
  type Measures,
} from './measures.ts'
import {
  calendarDay,
  dashboardSpans,
  measuredWindow,
  measurementTime,
  periodWindow,
  samePeriod,
  shiftDay,
  windowDays,
  type Baseline,
  type ReportData,
  type StoredSeries,
  type Vitals,
} from './monitoring.ts'
import type { Provider, SourceState } from './sources.ts'
import {
  answerSummary,
  strongestOrigin,
  type CountedAnswer,
  type Visibility,
  type VisibilityProvider,
} from './visibility.ts'
import type { RankReadings } from './report-chapters.ts'
import {
  backlinksPart,
  linkStockPart,
  competitionPart,
  rankingsPart,
  reportImpact,
  reportPartTypes,
  reportWork as workRows,
  visibilityPart,
  vitalsPart,
  workPart,
  type LinkStock,
  type ReportImpactItem,
  type ReportMetric,
  type ReportPart,
  type ReportTaskEntry,
  type ReportWorkItem,
} from './report-sections.ts'
import {
  reportText,
  type ReportLabel,
  type ReportLanguage,
  type ReportTranslate,
} from './report-text.ts'

// Composes the figures of a report from stored readings. The create dialog, scheduled editions
// and the API use this one place. Only task pages include paths. Query strings, prompts,
// credentials, notes and raw answers stay in their respective tools.
type ReportAudit = Pick<
  AuditSummary,
  | 'auditId'
  | 'workspaceId'
  | 'domain'
  | 'source'
  | 'publicHttps'
  | 'renderFallback'
  | 'checkedAt'
  | 'pagesChecked'
  | 'findingCount'
  | 'warningCount'
  | 'coverage'
  | 'nextAction'
> & {
  // Known where the stored counts of the run were read, too.
  health?: number | null
  levels?: LevelCounts
}
export type ReportSite = {
  workspaceId: string
  domain: string
  modules?: readonly string[] | undefined
  receivedAudits?: readonly string[] | undefined
  latest?: ReportAudit | null | undefined
  origin?: string | null | undefined
}
type Connection = Pick<
  NonNullable<SourceState['source']>,
  'provider' | 'restored' | 'createdAt' | 'fetchedAt' | 'receivedAt' | 'failure' | 'snapshot'
>
export type SourceReading = {
  workspaceId: string
  feature: SourceState['feature']
  source: Connection | null
  original?: Connection | null
  local?: boolean
  stale?: boolean
  // The days of every stored report, the freshest first. The snapshot brings the tables.
  stored?: readonly StoredSeries[] | undefined
  // Vitals of the last report when the figures come from another stored period.
  vitals?: { vitals: Vitals; period: Window; fetchedAt: number } | undefined
}
export type ReportArea = {
  phrase: string
  place: string
  observedAt: number
  // The last measurement of the same keyword, area and device in the period.
  newest?: boolean
  // The measured points only. Null: the website is not among the results there.
  ranks: readonly (number | null)[]
}
export type ReportReadings = {
  // The fixed days of the report. Without them the period follows span and readAt.
  window?: Window | undefined
  readAt: number
  span?: LinkPeriod | undefined
  work?: readonly ReportWorkItem[] | undefined
  steps?: { workspaceId: string; items: readonly ReportTaskEntry[] } | undefined
  // Results of implemented tasks, the same records as in the Action Center.
  impact?: { workspaceId: string; measurements: readonly ReportImpactItem[] } | undefined
  monitoring?: SourceReading | undefined
  googleSearch?: SourceReading | undefined
  keywords?:
    | Pick<Library, 'workspaceId' | 'tracked' | 'withSerp' | 'topTen' | 'unconfirmed' | 'positionPeriod'>
    | undefined
  visibility?:
    | (Pick<Visibility, 'workspaceId'> & {
        // Set only when a page of a longer list was read.
        total?: number | undefined
        observationsTotal?: number | undefined
        questions?: readonly { workspaceId: string }[] | undefined
        observations: readonly (CountedAnswer & { provider?: VisibilityProvider | null })[]
      })
    | undefined
  links?: { workspaceId: string; body: LinkList } | undefined
  // The link database instead, as the backlinks page reads it.
  linkStock?: LinkStock | undefined
  rival?:
    | {
        id?: string | undefined
        domain: string
        market: string
        language: string
        results: {
          total: number
          rows: readonly { latest: { observedAt: number; ranks: (number | null)[] } }[]
        }
      }
    | undefined
  ranks?: RankReadings | undefined
  // Stored area measurements of Local Tracking, newest first.
  localTotals?: { total: number; points: number; top: number } | undefined
  local?: readonly ReportArea[] | undefined
}
// period narrows every part, measure only the measured traffic and search figures.
export type ReportSelection = {
  period?: Window | undefined
  measure?: Window | undefined
  compare?: Baseline | undefined
  changes?: boolean
  // Manual drafts without chapters keep their aggregate evidence section.
  taskDetails?: boolean
}

const single = (date: string) => ({ from: date, to: date })
const earlier = (a: string, b: string) => (a < b ? a : b)
export function reportDay(date: string, language: ReportLanguage) {
  return new Intl.DateTimeFormat(language, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(Date.parse(date))
}
export function periodLabel(period: Window, language: ReportLanguage) {
  return period.from === period.to
    ? reportDay(period.from, language)
    : reportText(language)('rpRange', {
        from: reportDay(period.from, language),
        to: reportDay(period.to, language),
      })
}

export function reportPeriod(parts: readonly { period: Window }[]): Window | undefined {
  const [first, ...others] = parts
  if (!first) return undefined
  return others.reduce(
    ({ from, to }, { period }) => ({
      from: period.from < from ? period.from : from,
      to: period.to > to ? period.to : to,
    }),
    first.period,
  )
}

const metricLabels = {
  clicks: 'rpMeasureClicks',
  impressions: 'rpMeasureImpressions',
  ctr: 'rpMeasureCtr',
  position: 'rpMeasurePosition',
  visitors: 'rpMeasureVisitors',
  visits: 'rpMeasureVisits',
  views: 'rpMeasureViews',
  bounce: 'rpMeasureBounce',
  duration: 'rpMeasureDuration',
} as const satisfies Record<Measure, ReportLabel>
function metricValue(key: Measure, value: number, language: ReportLanguage, t: ReportTranslate) {
  if (isRate(key))
    return (value / 100).toLocaleString(language, { style: 'percent', maximumFractionDigits: 2 })
  if (key === 'duration')
    return t('rpSeconds', { value: value.toLocaleString(language, { maximumFractionDigits: 1 }) })
  return value.toLocaleString(language, { maximumFractionDigits: key === 'position' ? 2 : 0 })
}
function difference(key: Measure, value: number, before: number, language: ReportLanguage) {
  const t = reportText(language)
  const delta = change(key, value, before)
  if (delta === null) return t('rpZeroBase')
  const number = delta.toLocaleString(language, { signDisplay: 'exceptZero', maximumFractionDigits: 2 })
  if (isRate(key)) return t('rpPoints', { value: number })
  if (key === 'duration') return t('rpSeconds', { value: number })
  if (key === 'position') return number
  return number + (language === 'de' ? '\u00a0%' : '%')
}

export function measurementSource(provider: Provider | undefined, language: ReportLanguage) {
  const t = reportText(language)
  const names = {
    tracking: t('rpTracking'),
    umami: t('rpOwnUmami'),
    matomo: 'Matomo',
    ga4: 'Google Analytics 4',
    plausible: 'Plausible',
    cloudflare: 'Cloudflare Web Analytics',
    gsc: 'Google Search Console',
  } as const satisfies Record<Provider, string>
  return provider ? names[provider] : ''
}

// Reconnecting the same property retains its last report for the labelled
// history view. It must not be used as evidence from the new connection.
export function previousAccount(source: Pick<Connection, 'fetchedAt' | 'createdAt'> | null | undefined) {
  return !!source?.fetchedAt && source.fetchedAt < source.createdAt
}
export function awaitingTracking(source: Connection | null) {
  return (
    source?.provider === 'tracking' &&
    !(source.snapshot?.kind === 'traffic' && source.snapshot.current.values.views) &&
    (!source.receivedAt || !source.fetchedAt || source.receivedAt > source.fetchedAt)
  )
}

// The days of every stored report of the source. A person who writes in the editor has read one.
function storedCalendar({ stored }: SourceReading, snapshot: ReportData) {
  const reports: readonly StoredSeries[] = stored?.length ? stored : [snapshot]
  return snapshot.kind === 'search'
    ? measuredCalendar(
        reports.filter((r) => r.kind === 'search'),
        searchKind,
      )
    : measuredCalendar(
        reports.filter((r) => r.kind === 'traffic'),
        visitorKind,
      )
}
// The figures of the period and of the one it compares with, the same as in the single answers.
function measuredValues(
  calendar: ReturnType<typeof storedCalendar>,
  snapshot: ReportData,
  { period, measure, compare = 'previous' }: ReportSelection,
) {
  const own = measuredWindow(snapshot.current)
  function read(window: Window) {
    const before =
      typeof compare === 'object' ? compare : compare !== 'none' && comparedWindow(window, compare)
    const found = before && calendar.pair(window, before)
    const now = found ? found.now : calendar.measure(window)
    const complete = now.size === now.days && (now.stated || now.known === now.days)
    if (!now.values || (window === period && !measure && !complete)) return undefined
    // Lists that were cut in an older report also cut its totals.
    const partial = snapshot.kind === 'search' && snapshot.partial && snapshot.totals !== 'direct'
    // A total that the source names itself keeps its period while the last days are still open.
    const named = !!now.stated && now.size > 0 && samePeriod(now.stated, window)
    const part = complete || named ? window : (calendar.part(window) ?? window)
    const even = !!found && found.even && !partial
    const values: Measures = now.values
    return {
      period: part,
      values,
      coverage: { available: now.known, total: windowDays(part) },
      stated: !!now.stated,
      previous: even && before ? { ...before, to: shiftDay(before.from, found.size - 1) } : undefined,
      before: even ? (found.then.values as Measures) : undefined,
      uncompared: !!before && !even,
      partial,
      native: samePeriod(part, own),
    }
  }
  const window = measure ?? period ?? own
  // Without fixed days the report shows what the source has.
  return read(window) ?? (measure && !period ? read(own) : undefined)
}

function metricRows(
  kind: ReportData['kind'],
  { values, before }: { values: Measures; before?: Measures | undefined },
  changes: boolean | undefined,
  language: ReportLanguage,
) {
  const t = reportText(language)
  const rows: ReportMetric[] = []
  for (const key of kind === 'search' ? searchMetrics : visitorMetrics) {
    const current = values[key]
    const prior = before?.[key]
    if (current == null || (changes && prior == null)) continue
    const row: ReportMetric = {
      label: t(metricLabels[key]),
      value: metricValue(key, current, language, t),
    }
    if (prior != null) {
      row.previous = metricValue(key, prior, language, t)
      row.change = difference(key, current, prior, language)
    }
    rows.push(row)
  }
  return rows
}
export function reportMeasurement(
  state: SourceReading,
  language: ReportLanguage,
  provider: string,
  selection: ReportSelection,
): ReportPart[] {
  const connection = state.source
  const snapshot = connection?.snapshot
  // A reconnected account may temporarily show the prior account's report.
  // Only the original connection can prove that tracking has started. A
  // shorter window may legitimately contain no visits.
  if (
    !snapshot ||
    !connection.fetchedAt ||
    previousAccount(connection) ||
    awaitingTracking(state.original ?? connection)
  )
    return []
  const t = reportText(language)
  const requested = selection.measure ?? selection.period
  const calendar = storedCalendar(state, snapshot)
  const data = measuredValues(calendar, snapshot, selection)
  if (!data) return []
  const { period, previous, partial, coverage } = data
  const rows = metricRows(snapshot.kind, data, selection.changes, language)
  const through =
    (data.native || (snapshot.previous && samePeriod(period, snapshot.previous.period))) &&
    measurementTime(snapshot)
  const until = through && t('rpThrough', { time: through })
  const daily = state.local || !data.stated
  const status = connection.restored
    ? t('rpSourcePaused')
    : connection.failure
      ? t('rpCheckSource')
      : state.stale && t('rpOlder')
  const text = [
    previous &&
      rows.some((r) => r.previous != null) &&
      t('rpPrior', { period: periodLabel(previous, language) }),
    daily && t(snapshot.kind === 'traffic' && period.from !== period.to ? 'rpDailyTraffic' : 'rpDaily'),
    partial && t('rpPartial'),
    data.native &&
      snapshot.current.availableFrom &&
      t('rpAvailableFrom', { date: reportDay(period.from, language) }),
    coverage.available < coverage.total && t('rpNoDayValues', coverage),
    until,
    status,
    t(snapshot.kind === 'search' ? 'rpSearchNext' : 'rpTrafficNext'),
  ]
    .filter(Boolean)
    .join('\n\n')
  const result: ReportPart[] = []
  // A source that lags behind (Search Console about two days) keeps the period and names its last day.
  const { last: end } = calendar
  const measured = measuredWindow(snapshot.current)
  const source = (window: Window) =>
    provider +
    ' · ' +
    periodLabel(window, language) +
    (end && end < (requested?.to ?? period.to)
      ? ' · ' + t('rsDataUntil', { date: reportDay(end, language) })
      : '')
  const fetched = calendarDay(connection.fetchedAt)
  const date = selection.period ? earlier(fetched, selection.period.to) : fetched
  const days = calendar.days(period)
  const viewsOnly =
    snapshot.kind === 'traffic' && !days.some((row) => 'visits' in row && row.visits !== null)
  const values = new Map(
    days.map((row) => [row.date, 'clicks' in row ? row.clicks : viewsOnly ? row.views : row.visits]),
  )
  if (rows.length)
    result.push({
      key: state.feature,
      period,
      uncompared: data.uncompared,
      compareGroups:
        !!previous &&
        !!snapshot.previous &&
        samePeriod(previous, {
          ...measuredWindow(snapshot.previous),
          to: snapshot.previous.availableTo ?? snapshot.previous.period.to,
        }),
      ...(viewsOnly && { viewsOnly }),
      days: Array.from({ length: windowDays(period) }, (_, i) => {
        const date = shiftDay(period.from, i)
        return { date, value: values.get(date) ?? null }
      }),
      section: {
        part: reportPartTypes[state.feature],
        heading: t(state.feature === 'monitoring' ? 'rpHeadMonitoring' : 'rpHeadSearch'),
        source: source(period),
        date,
        text,
        metrics: rows,
      },
    })
  const last =
    snapshot.kind === 'traffic' && snapshot.vitals
      ? { vitals: snapshot.vitals, period: measured, fetchedAt: connection.fetchedAt }
      : undefined
  const vitals = measuredVitals(state.vitals, last, data.native, selection)
  const part =
    vitals &&
    vitalsPart(
      { ...vitals, source: source(vitals.period), notes: [until, status] },
      { language, label: (window) => periodLabel(window, language) },
    )
  if (part) result.push(part)
  return result
}

// Vitals describe the complete last report, never a custom slice of its daily traffic.
function measuredVitals(
  other: SourceReading['vitals'],
  last: SourceReading['vitals'],
  native: boolean,
  { period, measure, changes }: ReportSelection,
) {
  const own = other ?? last
  if (!own || changes) return undefined
  const inside = !!measure && !!period && own.period.from >= period.from && own.period.to <= period.to
  if (!inside && (other || !native)) return undefined
  const read = calendarDay(own.fetchedAt)
  return {
    vitals: own.vitals,
    period: own.period,
    date: period ? earlier(read, period.to) : read,
  }
}

// The customer projection removes internal source labels. Preserve any narrower measurement
// window in the visible text so a short sample never looks like a complete monthly total.
export function reportSections(
  parts: readonly ReportPart[],
  period: Window | undefined,
  language: ReportLanguage,
) {
  const t = reportText(language)
  return parts.map(({ key, section, period: window }) => {
    const part = section.part ?? reportPartTypes[key]
    if (
      !period ||
      samePeriod(window, period) ||
      (window.from === window.to && window.to === section.date)
    )
      return { ...section, part }
    return {
      ...section,
      part,
      text: t('rpMeasured', { period: periodLabel(window, language) }) + '\n\n' + section.text,
    }
  })
}

// The fixed period of a report: its own days, or the chosen span of complete days up to
// yesterday (UTC).
export function reportWindow(
  data: Pick<ReportReadings, 'window' | 'span' | 'readAt'>,
): Window | undefined {
  if (data.window) return data.window
  const span = dashboardSpans.find((n) => String(n) === data.span)
  return span ? periodWindow(span, data.readAt).current : undefined
}

function activityWindow(data: ReportReadings, period?: Window) {
  const range = period ?? reportWindow(data)
  return (date: string) => !range || (date >= range.from && date <= range.to)
}

// Keep links to individual tasks in the editor only.
export function completedWork<T extends ReportWorkItem>(
  site: ReportSite,
  data: Omit<ReportReadings, 'work'> & { work?: readonly T[] | undefined },
  period?: Window,
) {
  return workRows(site, data.work ?? [], activityWindow(data, period))
}

function auditSource(audit: ReportAudit, origin: string | null): ReportLabel {
  if (audit.renderFallback) return 'rpAuditFallback'
  if (audit.source === 'export') return 'rpAuditExport'
  if (audit.source === 'sample') return 'rpAuditSample'
  if (audit.source === 'rendered') return 'rpAuditRendered'
  if (audit.publicHttps) return 'rpAuditPublic'
  if (origin?.startsWith('https://')) return 'rpAuditHttps'
  return origin?.startsWith('http://') ? 'rpAuditPreview' : 'rpAuditNetwork'
}
function auditPart(
  site: ReportSite,
  includes: (date: string) => boolean,
  language: ReportLanguage,
): ReportPart | undefined {
  const audit = site.latest
  if (
    !audit ||
    site.receivedAudits?.includes(audit.auditId) ||
    audit.workspaceId !== site.workspaceId ||
    audit.domain !== site.domain ||
    audit.source === 'sample' ||
    !includes(calendarDay(audit.checkedAt))
  )
    return undefined
  const t = reportText(language)
  const date = calendarDay(audit.checkedAt)
  const { health, levels } = audit
  const errors = levels?.error ?? audit.findingCount - audit.warningCount
  const warnings = levels?.warning ?? audit.warningCount
  const metric = (key: ReportLabel, value: number) => ({
    label: t(key),
    value: value.toLocaleString(language),
  })
  return {
    key: 'audit',
    period: single(date),
    section: {
      part: 'audit',
      heading: t('rpHeadAudit'),
      source: t(auditSource(audit, site.origin ?? null)),
      date,
      text: [
        t('rpSiteAudit', { pages: audit.pagesChecked, errors, warnings }),
        t(
          audit.source === 'export'
            ? 'rpExportAudit'
            : audit.source === 'rendered'
              ? 'rpRenderedAudit'
              : audit.renderFallback
                ? 'rpFallbackAudit'
                : audit.publicHttps
                  ? 'rpPublicAudit'
                  : 'rpNetworkAudit',
        ),
        audit.coverage === 'partial' && t('rpIncomplete'),
        t(audit.nextAction === 'review_findings' ? 'rpIssues' : 'rpRepeat'),
      ]
        .filter(Boolean)
        .join('\n\n'),
      metrics: [
        ...(health == null ? [] : [{ label: t('rpHealth'), value: `${health}/100` }]),
        metric('rpPagesChecked', audit.pagesChecked),
        metric('rpErrors', errors),
        metric('rpWarnings', warnings),
        ...(levels ? [metric('rpNotices', levels.notice)] : []),
      ],
    },
  }
}

// The links of the report period. A step counts back from the last day of the inventory, fixed
// days start where the period starts.
export function reportLinks(site: ReportSite, data: ReportReadings) {
  const list = data.links?.body
  if (!list) return []
  const target = { host: site.domain, path: '' }
  return data.span || !data.window
    ? linksFor(list, target, data.span)
    : linksFor(list, target, '30', data.window.from)
}

export function reportParts(
  site: ReportSite,
  data: ReportReadings,
  language: ReportLanguage,
  monitoringName: string,
  selection: ReportSelection = {},
): ReportPart[] {
  const result: ReportPart[] = []
  const includes = activityWindow(data, selection.period)
  const context = { language, label: (period: Window) => periodLabel(period, language) }
  const open = (...modules: string[]) => modules.every((m) => site.modules?.includes(m))
  const add = (part: ReportPart | undefined) => {
    if (part) result.push(part)
  }
  for (const key of ['monitoring', 'googleSearch'] as const) {
    const state = data[key]
    if (!open(key) || state?.workspaceId !== site.workspaceId || state.feature !== key) continue
    result.push(
      ...reportMeasurement(
        state,
        language,
        key === 'monitoring' ? monitoringName : measurementSource('gsc', language),
        selection,
      ),
    )
  }
  if (selection.changes) return result
  const audit = auditPart(site, includes, language)
  if (audit) result.unshift(audit)
  const impact = data.impact?.workspaceId === site.workspaceId ? data.impact.measurements : []
  const steps =
    selection.taskDetails && data.steps?.workspaceId === site.workspaceId ? data.steps.items : undefined
  add(
    workPart(
      completedWork(site, data, selection.period),
      context,
      reportImpact(site, impact, includes),
      steps,
      selection.period ?? reportWindow(data),
    ),
  )
  add(rankings())
  add(competition())
  add(backlinks())
  add(visibility())
  return result

  function rankings() {
    const keywords = data.keywords
    if (
      !open('keywords') ||
      keywords?.workspaceId !== site.workspaceId ||
      !keywords.positionPeriod ||
      !includes(calendarDay(keywords.positionPeriod.from)) ||
      !includes(calendarDay(keywords.positionPeriod.to))
    )
      return undefined
    return rankingsPart(
      {
        tracked: keywords.tracked,
        measured: keywords.withSerp,
        top: keywords.topTen,
        unconfirmed: keywords.unconfirmed,
        from: calendarDay(keywords.positionPeriod.from),
        to: calendarDay(keywords.positionPeriod.to),
      },
      context,
    )
  }

  function competition() {
    const { rival } = data
    if (!rival || !open('competition', 'keywords')) return undefined
    const rows = rival.results.rows.filter((r) => includes(calendarDay(r.latest.observedAt)))
    const dates = rows.map((r) => r.latest.observedAt)
    if (!dates.length) return undefined
    const stats = rivalScore(rows, 1)
    return competitionPart(
      {
        domain: rival.domain,
        market: rival.market,
        language: rival.language,
        count: rows.length,
        shown: rival.results.rows.length,
        total: rival.results.total,
        shared: stats.dmShared,
        ahead: stats.dmAhead,
        behind: stats.dmBehind,
        onlyRival: stats.dmOnlyRival,
        from: calendarDay(Math.min(...dates)),
        to: calendarDay(Math.max(...dates)),
      },
      context,
    )
  }

  function backlinks() {
    const stock = data.linkStock
    if (stock && open('backlinks') && stock.workspaceId === site.workspaceId) {
      if (selection.period && stock.date > selection.period.to) return undefined
      return linkStockPart(stock, earlier(data.window?.from ?? stock.date, stock.date), context)
    }
    const list = data.links?.body
    if (
      !list ||
      !open('backlinks') ||
      data.links?.workspaceId !== site.workspaceId ||
      list.domain !== site.domain ||
      (selection.period && list.date > selection.period.to)
    )
      return undefined
    const links = reportLinks(site, data)
    if (!links.length) return undefined
    const start = data.span ? linkStart(list.date, data.span) : (data.window?.from ?? list.date)
    return backlinksPart(
      {
        from: earlier(start, list.date),
        date: list.date,
        partial: list.partial,
        ...linkTotals(links),
      },
      context,
    )
  }

  function visibility() {
    const ai = data.visibility
    if (
      !open('visibility') ||
      ai?.workspaceId !== site.workspaceId ||
      ai.questions?.some((q) => q.workspaceId !== site.workspaceId)
    )
      return undefined
    const observations = strongestOrigin(
      ai.observations.filter((r) => includes(calendarDay(r.observedAt))),
    )
    const origin = observations[0]?.origin
    if (!origin) return undefined
    const stats = answerSummary(observations)
    return visibilityPart(
      {
        total: stats.total,
        mentions: stats.mentions,
        cited: stats.cited,
        from: calendarDay(Math.min(...observations.map((row) => row.observedAt))),
        to: calendarDay(stats.latest),
        // Both numbers cover every origin, so they only fit when there is just one.
        ...(ai.observations.every((row) => row.origin === origin) && {
          answers: {
            shown: ai.observations.length,
            total: ai.observationsTotal ?? ai.observations.length,
          },
        }),
        origin,
        ...(ai.questions && {
          questions: { shown: ai.questions.length, total: ai.total ?? ai.questions.length },
        }),
      },
      context,
    )
  }
}
