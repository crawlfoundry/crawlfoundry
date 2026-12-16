import { previousAccount } from './source-measurement.ts'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { Index, LinkList } from '@crawlfoundry/contracts/documents'
import type { Library } from '@crawlfoundry/contracts/keywords'
import type { Visibility } from '@crawlfoundry/contracts/visibility'
import type { Connection } from '@crawlfoundry/contracts/sources'
import type { GoogleReport, TrafficReport } from '@crawlfoundry/contracts/monitoring'
import type { Locale, Translate } from './messages.ts'
import { exampleTraffic, exampleGoogle, exampleLabel } from './analytics-examples.ts'
import { metrics, metricValue } from './analytics-labels.ts'
import { exampleTiles } from './overview-examples.ts'
import { linksFor, groupLinks } from './backlinks-data.ts'
import { byAssistant, summary } from './visibility-data.ts'
import { coverageLabel } from './audit-source.ts'

export type OverviewData = {
  sample: boolean
  unavailable?: readonly Area[]
  traffic?: Connection | null | undefined
  search?: Connection | null | undefined
  keywords?: Library | undefined
  rankings?: Library | undefined
  rivals?: Index | undefined
  visibility?: Visibility | undefined
  links?: LinkList | null | undefined
}
type Row = [name: string, value: string | number, dot?: 'teal' | 'amber' | 'red']
export type Tile = {
  value: number | null
  unit: string
  change?: number | undefined
  rows: Row[]
  note?: string | undefined
}
export type Area =
  | 'monitoring'
  | 'googleSearch'
  | 'rankings'
  | 'audit'
  | 'keywords'
  | 'competition'
  | 'visibility'
  | 'backlinks'

export function reports(data: OverviewData) {
  const traffic = data.sample
    ? exampleTraffic
    : previousAccount(data.traffic)
      ? undefined
      : data.traffic?.snapshot
  const search = data.sample
    ? exampleGoogle
    : previousAccount(data.search)
      ? undefined
      : data.search?.snapshot
  return {
    traffic: traffic?.kind === 'traffic' ? traffic : undefined,
    search: search?.kind === 'search' ? search : undefined,
  }
}

function visitors(
  t: Translate,
  locale: Locale,
  source: Connection | null | undefined,
  report: TrafficReport | undefined,
  sample: boolean,
): Tile | string {
  if (!sample && previousAccount(source)) return t('gcAwaitingReport')
  if (!report) return t(!source ? 'ovNoTraffic' : source.failure ? 'scFailed' : 'scWaiting')
  const { channel, referrer, page } = report.groups
  const channels = [channel, referrer, page].find((group) => group?.length) ?? []
  const name = (value: string) => (sample ? exampleLabel(value, locale) : value)
  const rows: Row[] = channels.slice(0, 3).map((row) => [name(row.name), row.value])
  if (!rows.length) {
    const values = report.current.values
    for (const key of ['visits', 'bounce', 'duration'] as const) {
      if (key === 'visits' && values.visitors == null) continue
      if (values[key] != null) rows.push([t(metrics[key]), metricValue(key, values[key], locale, t)])
    }
  }
  return {
    value: report.current.values.views,
    unit: t(report.current.values.views === 1 ? 'ovPageview' : 'ovPageviews'),
    rows,
    note: source?.failure || source?.restored ? t('ovPrevious') : undefined,
  }
}

function google(
  t: Translate,
  locale: Locale,
  source: Connection | null | undefined,
  report: GoogleReport | undefined,
  sample: boolean,
): Tile | string {
  if (!sample && previousAccount(source)) return t('gcAwaitingReport')
  if (!report && source?.failure === 'empty') return t('ovFirstGoogle')
  if (!report) return t(!source ? 'ovNoSearch' : source.failure ? 'scFailed' : 'scWaiting')
  const { query, page } = report.groups
  return {
    value: report.current.values.impressions,
    unit: t('ovImpressions'),
    rows: (query?.length ? query : (page ?? []))
      .slice(0, 3)
      .map(({ name, clicks }) => [
        name,
        clicks === 1 ? t('ovClick') : clicks.toLocaleString(locale) + ' ' + t('msClicks'),
      ]),
    note:
      source?.failure || source?.restored
        ? t('ovPrevious')
        : report.partial && !sample
          ? t('blPartial')
          : undefined,
  }
}

function rankings(t: Translate, data?: Library): Tile | string {
  if (!data?.withSerp) return t(data?.tracked ? 'ovNoRankings' : 'kwTrackEmpty')
  return {
    value: data.topTen,
    unit: t('ovTop', { total: data.withSerp }),
    rows: data.items
      .filter((row) => row.position)
      .slice(0, 3)
      .map((row) => {
        const { position, previous } = row
        if (!position) return [row.phrase, '–']
        if (position.organic == null) return [row.phrase, t('kwNoHit', { n: position.depth })]
        const rank = t('ovRank', { number: position.organic })
        if (
          previous?.organic == null ||
          position.depth !== previous.depth ||
          position.source !== previous.source ||
          position.organic === previous.organic
        )
          return [row.phrase, rank]
        return [row.phrase, rank, position.organic < previous.organic ? 'teal' : 'red']
      }),
  }
}

function mentions(t: Translate, data?: Visibility): Tile | string {
  if (!data?.observations.length) return t('ovNoAI')
  const { mentions, total, comparisons, change } = summary(data.observations)
  const partial = data.questions.length < data.total || data.observations.length < data.observationsTotal
  return {
    value: mentions,
    unit: t('ovAnswers', { total }),
    change: !partial && comparisons === total ? change : undefined,
    rows: byAssistant(data.observations)
      .slice(0, 3)
      .map((model) => [model.name, model.mentions]),
    note: partial ? t('blPartial') : undefined,
  }
}

function links(t: Translate, list?: LinkList | null): Tile | string {
  if (!list) return t('ovNoLinks')
  const records = linksFor(list, { host: list.domain, path: '' })
  const domains = groupLinks(records, 'domain')
  return {
    value: records.length,
    unit: t('ovReferrals', { count: domains.length }),
    rows: domains.slice(0, 3).map((group) => {
      if (!group.active) return [group.key, t('blLost'), 'red']
      if (group.recent === group.links.length) return [group.key, t('blNew'), 'teal']
      return [group.key, group.links.length]
    }),
    note: list.partial ? t('blPartial') : undefined,
  }
}

export function overviewTiles(
  t: Translate,
  locale: Locale,
  site: Pick<WorkspaceOverview, 'latest' | 'modules'>,
  data: OverviewData,
): Partial<Record<Area, Tile | string>> {
  const { traffic, search } = reports(data)
  const example = data.sample ? exampleTiles(t) : undefined
  const tiles: Partial<Record<Area, Tile | string>> = {}
  const { keywords, rivals } = data
  const { modules, latest } = site
  if (modules?.includes('monitoring'))
    tiles.monitoring = visitors(t, locale, data.traffic, traffic, data.sample)
  if (modules?.includes('googleSearch'))
    tiles.googleSearch = google(t, locale, data.search, search, data.sample)
  if (modules?.includes('keywords')) tiles.rankings = example?.rankings ?? rankings(t, data.rankings)
  tiles.audit =
    example?.audit ??
    (latest
      ? {
          value: latest.findingCount,
          unit: t(latest.findingCount === 1 ? 'ovFinding' : 'findings'),
          rows: [
            [t('errors'), latest.findingCount - latest.warningCount, 'red'],
            [t('warnings'), latest.warningCount, 'amber'],
            [t('pages'), latest.pagesChecked],
          ],
          note: coverageLabel(latest) ? t(coverageLabel(latest) ?? 'partial') : undefined,
        }
      : t('ovNoAudit'))
  if (modules?.includes('keywords'))
    tiles.keywords =
      example?.keywords ??
      (keywords?.total
        ? {
            value: keywords.total,
            unit: t('ovLists', { count: keywords.lists.length }),
            rows: [
              [t('kwTracked'), keywords.tracked],
              [t('kwCoverage'), keywords.withMetrics],
              [t('kwSerpCount'), keywords.withSerp],
            ],
          }
        : t('ovNoKeywords'))
  if (modules?.includes('competition'))
    tiles.competition =
      example?.competition ??
      (rivals?.total
        ? {
            value: rivals.total,
            unit: t(rivals.total === 1 ? 'blCompetitor' : 'ovRivals'),
            rows: rivals.items.slice(0, 3).map((item) => [item.title, t('ovSaved')]),
          }
        : t('ovNoRivals'))
  if (modules?.includes('visibility'))
    tiles.visibility = example?.visibility ?? mentions(t, data.visibility)
  if (modules?.includes('backlinks')) tiles.backlinks = example?.backlinks ?? links(t, data.links)
  for (const area of data.unavailable ?? []) {
    if (tiles[area]) tiles[area] = t('scFailed')
    if (area === 'keywords' && tiles.rankings) tiles.rankings = t('scFailed')
  }
  return tiles
}
