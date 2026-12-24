import { previousAccount } from './source-measurement.ts'
import type { ImpactView } from '@crawlfoundry/contracts/agents'
import type { ActionPackage } from '@crawlfoundry/contracts/evidence'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { LinkList, Report } from '@crawlfoundry/contracts/documents'
import type { Comparison, Library, Market } from '@crawlfoundry/contracts/keywords'
import type { SourceState } from '@crawlfoundry/contracts/sources'
import type { Visibility } from '@crawlfoundry/contracts/visibility'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { AreaInfo } from '@crawlfoundry/contracts/documents'
import type { RankDepth } from './reports-rankings.ts'
import { periodWindow } from '@crawlfoundry/contracts/monitoring'
import {
  backlinksPart,
  competitionPart,
  rankingsPart,
  reportPartTypes,
  reportImpact,
  reportWork as workRows,
  visibilityPart,
  vitalsPart,
  workPart,
  type ReportPart,
} from '@crawlfoundry/contracts/shared-reports'
import { searchMetrics, visitorMetrics, type Measure } from './analytics-data.ts'
import { isRate, metricValue, metrics, formatDay, range } from './analytics-labels.ts'
import { auditSourceLabel } from './audit-source.ts'
import { change, measuredWindow } from './monitor-report-data.ts'
import { linksFor, linkStart, linkTotals, type LinkPeriod } from './backlinks-data.ts'
import { selectedSpan } from './period.ts'
import { matchesComparison, score } from './domains-data.ts'
import { strongestOrigin, summary } from './visibility-data.ts'
import { translator, type Label, type Locale } from './messages.ts'
import { dayCoverage, iso, measuredPeriod, samePeriod } from './reports-period.ts'

type Section = Report['sections'][number]
export type Metric = NonNullable<Section['metrics']>[number]
export type Part = ReportPart
type Site = Pick<
  WorkspaceOverview,
  'latest' | 'workspaceId' | 'domain' | 'modules' | 'receivedAudits'
> & {
  origin?: WorkspaceOverview['origin']
}
type SourceReading = SourceState & { original?: SourceState['source']; local?: boolean; stale?: boolean }
export type Readings = {
  work?: ActionPackage[] | undefined
  // Results of implemented tasks, the same records as in the Action Center.
  impact?: ImpactView | undefined
  monitoring?: SourceReading | undefined
  googleSearch?: SourceReading | undefined
  keywords?: Library | undefined
  // Tracked keywords on positions 11 to 20, nearest first.
  near?: Library | undefined
  readAt: number
  span?: LinkPeriod
  visibility?: Visibility | undefined
  links?: { workspaceId: string; body: LinkList } | undefined
  rival?: ({ domain: string; results: Comparison } & Pick<Market, 'market' | 'language'>) | undefined
  rankDepth?: RankDepth | undefined
  // Stored Local Tracking area measurements, newest first.
  local?: AreaInfo[] | undefined
}

const day = (date: string) => ({ from: date, to: date })
export function periodLabel(period: Window, locale: Locale) {
  return period.from === period.to
    ? formatDay(period.from, locale)
    : range(translator(locale), locale, period)
}

export function reportPeriod(parts: Part[]): Window | undefined {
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

function difference(key: Measure, value: number, before: number, locale: Locale) {
  const t = translator(locale)
  const delta = change(key, value, before)
  if (delta === null) return t('msZeroBase')
  const number = delta.toLocaleString(locale, { signDisplay: 'exceptZero', maximumFractionDigits: 2 })
  if (isRate(key)) return t('msPoints', { value: number })
  if (key === 'duration') return t('msSeconds', { value: number })
  if (key === 'position') return number
  return number + (locale === 'de' ? '\u00a0%' : '%')
}

// period narrows every part, measure only the measured traffic and search figures.
type Selection = { period?: Window | undefined; measure?: Window | undefined; changes?: boolean }

// Only aggregate measurements enter a document. Query strings, visited paths, prompts,
// credentials, notes and raw answers stay in their respective tools.
export function awaitingTracking(source: SourceState['source']) {
  return (
    source?.provider === 'tracking' &&
    !(source.snapshot?.kind === 'traffic' && source.snapshot.current.values.views) &&
    (!source.receivedAt || !source.fetchedAt || source.receivedAt > source.fetchedAt)
  )
}

// The part of a report period the stored days cover, when they start later or end earlier.
function storedPart(snapshot: NonNullable<SourceState['source']>['snapshot'] & object, period: Window) {
  const current = measuredWindow(snapshot.current)
  const before = snapshot.previous ? measuredWindow(snapshot.previous) : current
  const from =
    [period.from, before.from < current.from ? before.from : current.from].sort()[1] ?? period.from
  const to = [period.to, current.to].sort()[0] ?? period.to
  return from <= to ? { from, to } : undefined
}

export function reportMeasurement(
  state: SourceReading,
  locale: Locale,
  provider: string,
  selection: Selection,
): Part[] {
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
  const t = translator(locale)
  const requested = selection.measure ?? selection.period
  const data =
    measuredPeriod(snapshot, requested) ??
    (selection.measure
      ? measuredPeriod(snapshot, storedPart(snapshot, selection.measure))
      : undefined) ??
    (selection.measure ? measuredPeriod(snapshot) : undefined)
  if (!data) return []
  const { period, previous, values, before, partial } = data
  const keys = snapshot.kind === 'search' ? searchMetrics : visitorMetrics
  const rows = measuredRows()
  function measuredRows() {
    const rows: Metric[] = []
    for (const key of keys) {
      const current = values[key]
      const prior = before?.[key]
      if (current == null || (selection.changes && prior == null)) continue
      const row: Metric = { label: t(metrics[key]), value: metricValue(key, current, locale, t) }
      if (prior != null) {
        row.previous = metricValue(key, prior, locale, t)
        row.change = difference(key, current, prior, locale)
      }
      rows.push(row)
    }
    return rows
  }
  const until = data.through && t('rpThrough', { time: data.through })
  const daily = state.local || !data.original
  const status = connection.restored
    ? t('rpSourcePaused')
    : connection.failure
      ? t('rpCheckSource')
      : state.stale && t('rpOlder')
  const coverage = dayCoverage(period, snapshot)
  const text = [
    previous &&
      rows.some((r) => r.previous != null) &&
      t('rpPrior', { period: periodLabel(previous, locale) }),
    daily && t(snapshot.kind === 'traffic' && period.from !== period.to ? 'rpDailyTraffic' : 'rpDaily'),
    partial && t('rpPartial'),
    data.native &&
      snapshot.current.availableFrom &&
      t('gpAvailableFrom', { date: formatDay(period.from, locale) }),
    coverage.available < coverage.total && t('rpNoDayValues', coverage),
    until,
    status,
    t(snapshot.kind === 'search' ? 'rpSearchNext' : 'rpTrafficNext'),
  ]
    .filter(Boolean)
    .join('\n\n')
  const result: Part[] = []
  // A source that lags behind (Search Console about two days) keeps the period and names its last day.
  const last = measuredWindow(snapshot.current).to
  const source =
    provider +
    ' · ' +
    periodLabel(period, locale) +
    (last < (requested?.to ?? period.to)
      ? ' · ' + t('rsDataUntil', { date: formatDay(last, locale) })
      : '')
  const date = iso(connection.fetchedAt)
  if (rows.length)
    result.push({
      key: state.feature,
      period,
      section: {
        part: reportPartTypes[state.feature],
        heading: t(state.feature),
        source,
        date,
        text,
        metrics: rows,
      },
    })
  // Vitals describe the complete current snapshot, never a custom slice of its daily traffic.
  if (snapshot.kind === 'traffic' && snapshot.vitals && !selection.changes && data.native) {
    const vitals = vitalsPart(
      { vitals: snapshot.vitals, period, date, source, notes: [until, status] },
      { language: locale, label: (window) => periodLabel(window, locale) },
    )
    if (vitals) result.push(vitals)
  }
  return result
}

// The customer projection removes internal source labels. Preserve any narrower measurement
// window in the visible text so a short sample never looks like a complete monthly total.
export function reportSections(parts: Part[], period: Window | undefined, locale: Locale) {
  const t = translator(locale)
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
      text: t('rpMeasured', { period: periodLabel(window, locale) }) + '\n\n' + section.text,
    }
  })
}

// The fixed period of a report: the chosen span of complete days up to yesterday (UTC).
export function reportWindow(data: Pick<Readings, 'span' | 'readAt'>): Window | undefined {
  const span = data.span && selectedSpan(data.span)
  return span ? periodWindow(span, data.readAt).current : undefined
}

function activityWindow(data: Readings, period?: Window) {
  const range = period ?? reportWindow(data)
  return (date: string) => !range || (date >= range.from && date <= range.to)
}

// Keep links to individual tasks in the editor only. Documents freeze aggregate values.
export function reportWork(site: Site, data: Readings, period?: Window) {
  return workRows(site, data.work ?? [], activityWindow(data, period))
}

export function reportParts(
  site: Site,
  data: Readings,
  language: Locale,
  monitoringName: string,
  selection: Selection = {},
): Part[] {
  const t = translator(language)
  const result: Part[] = []
  const includes = activityWindow(data, selection.period)
  const counts = (...items: [Label, number][]) =>
    items.map(([key, value]) => ({ label: t(key), value: value.toLocaleString(language) }))
  for (const key of ['monitoring', 'googleSearch'] as const) {
    const state = data[key]
    if (!site.modules?.includes(key) || state?.workspaceId !== site.workspaceId || state.feature !== key)
      continue
    result.push(
      ...reportMeasurement(
        state,
        language,
        key === 'monitoring' ? monitoringName : t('msSearch'),
        selection,
      ),
    )
  }
  if (selection.changes) return result
  appendAudit()
  const context = { language, label: (period: Window) => periodLabel(period, language) }
  const impact = data.impact?.workspaceId === site.workspaceId ? data.impact.measurements : []
  const work = workPart(
    reportWork(site, data, selection.period),
    context,
    reportImpact(site, impact, includes),
  )
  if (work) result.push(work)
  appendRankings()
  appendCompetition()
  appendBacklinks()
  appendVisibility()
  function appendVisibility() {
    const ai = data.visibility
    if (
      site.modules?.includes('visibility') &&
      ai?.workspaceId === site.workspaceId &&
      ai.questions.every((q) => q.workspaceId === site.workspaceId)
    ) {
      const observations = strongestOrigin(ai.observations.filter((r) => includes(iso(r.observedAt))))
      const origin = observations[0]?.origin
      if (observations.length) {
        const stats = summary(observations)
        const part = visibilityPart(
          {
            total: stats.total,
            mentions: stats.mentions,
            cited: stats.cited,
            from: iso(Math.min(...observations.map((row) => row.observedAt))),
            to: iso(stats.latest),
            // Both numbers cover every origin, so they only fit when there is just one.
            ...(ai.observations.every((row) => row.origin === origin) && {
              answers: { shown: ai.observations.length, total: ai.observationsTotal },
            }),
            ...(origin && { origin }),
            questions: { shown: ai.questions.length, total: ai.total },
          },
          context,
        )
        if (part) result.push(part)
      }
    }
  }

  function appendBacklinks() {
    const list = data.links?.body
    if (
      site.modules?.includes('backlinks') &&
      list &&
      data.links?.workspaceId === site.workspaceId &&
      list.domain === site.domain &&
      (!selection.period || includes(list.date))
    ) {
      const links = linksFor(list, { host: site.domain, path: '' }, data.span)
      if (links.length) {
        const stats = linkTotals(links)
        const part = backlinksPart(
          {
            from: data.span ? linkStart(list.date, data.span) : list.date,
            date: list.date,
            partial: list.partial,
            ...stats,
          },
          context,
        )
        if (part) result.push(part)
      }
    }
  }

  function appendCompetition() {
    const rival = data.rival
    if (
      rival &&
      site.modules?.includes('competition') &&
      site.modules.includes('keywords') &&
      matchesComparison(rival.results, site, [rival.domain])
    ) {
      const rows = rival.results.rows.filter((r) => includes(iso(r.latest.observedAt)))
      if (rows.length) {
        const dates = rows.map((r) => r.latest.observedAt)
        const stats = score(rows, 1)
        const part = competitionPart(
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
            from: iso(Math.min(...dates)),
            to: iso(Math.max(...dates)),
          },
          context,
        )
        if (part) result.push(part)
      }
    }
  }

  function appendRankings() {
    const keywords = data.keywords
    if (
      site.modules?.includes('keywords') &&
      keywords?.workspaceId === site.workspaceId &&
      keywords.withSerp > 0 &&
      keywords.positionPeriod &&
      includes(iso(keywords.positionPeriod.from)) &&
      includes(iso(keywords.positionPeriod.to))
    ) {
      const part = rankingsPart(
        {
          tracked: keywords.tracked,
          measured: keywords.withSerp,
          top: keywords.topTen,
          unconfirmed: keywords.unconfirmed,
          from: iso(keywords.positionPeriod.from),
          to: iso(keywords.positionPeriod.to),
        },
        context,
      )
      if (part) result.push(part)
    }
  }

  function appendAudit() {
    const audit = site.latest
    if (
      audit &&
      !site.receivedAudits?.includes(audit.auditId) &&
      audit.workspaceId === site.workspaceId &&
      audit.domain === site.domain &&
      audit.source !== 'sample' &&
      includes(iso(audit.checkedAt))
    ) {
      const date = iso(audit.checkedAt)
      const errors = audit.findingCount - audit.warningCount
      const text = [
        t('rpSiteAudit', { pages: audit.pagesChecked, errors, warnings: audit.warningCount }),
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
        .join('\n\n')
      result.unshift({
        key: 'audit',
        period: day(date),
        section: {
          part: 'audit',
          heading: t('audit'),
          source: t(
            auditSourceLabel(audit.source, site.origin ?? null, audit.publicHttps, audit.renderFallback),
          ),
          date,
          text,
          metrics: counts(
            ['pages', audit.pagesChecked],
            ['errors', errors],
            ['warnings', audit.warningCount],
          ),
        },
      })
    }
  }

  return result
}
