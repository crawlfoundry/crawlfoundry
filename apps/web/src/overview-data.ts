import { previousAccount } from './source-measurement.ts'
import type { WorkspaceOverview } from '@crawlfoundry/contracts/audit'
import type { Index, LinkList } from '@crawlfoundry/contracts/documents'
import type { Library } from '@crawlfoundry/contracts/keywords'
import type { Visibility } from '@crawlfoundry/contracts/visibility'
import type { Connection } from '@crawlfoundry/contracts/sources'
import type { GoogleReport, TrafficReport } from '@crawlfoundry/contracts/monitoring'
import type { OverviewArea } from '@crawlfoundry/contracts/modules'
import type { Locale, Translate } from './messages.ts'
import { groupName, metrics, metricValue } from './analytics-labels.ts'
import { linksFor, groupLinks } from './backlinks-data.ts'
import { rankChange } from './keyword-library-data.ts'
import { byAssistant, promptResults, summary } from './visibility-data.ts'
import { coverageLabel } from './audit-source.ts'
import { underway } from './context.ts'

export type OverviewData = {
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
  rowUnit?: string | undefined
  rows: Row[]
  // A second reading of the same source, shown while the board has few cards.
  list?: { title: string; rows: [name: string, value: number][] } | undefined
  note?: string | undefined
}
// null: nothing set up yet. A text: set up, but without a reading to show.
export type Tiles = Partial<Record<Area, Tile | string | null>>
export type Area = OverviewArea

export function reports(data: OverviewData) {
  const traffic = previousAccount(data.traffic) ? undefined : data.traffic?.snapshot
  const search = previousAccount(data.search) ? undefined : data.search?.snapshot
  return {
    traffic: traffic?.kind === 'traffic' ? traffic : undefined,
    search: search?.kind === 'search' ? search : undefined,
  }
}

// Rows of a list, and of a card that has the whole width.
const listed = 5
// Search Console names pages by address. The host is the website itself.
function shortPath(name: string) {
  const url = URL.parse(name)
  return url ? url.pathname + url.search : name
}

function visitors(
  t: Translate,
  locale: Locale,
  source: Connection | null | undefined,
  report: TrafficReport | undefined,
): Tile | string | null {
  if (!source) return null
  if (previousAccount(source)) return t('gcAwaitingReport')
  if (!report) return t(source.failure ? 'scFailed' : 'scWaiting')
  const { channel, referrer, page } = report.groups
  const channels = [channel, referrer, page].find((group) => group?.length) ?? []
  const kind = channels === channel ? 'channel' : channels === referrer ? 'referrer' : 'page'
  const rowUnit = channels.length ? t(metrics[report.groupMetric]) : undefined
  const rows: Row[] = channels
    .slice(0, 3)
    .map((row) => [groupName(kind, row.name, locale, t), row.value])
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
    rowUnit,
    list:
      page?.length && channels !== page
        ? {
            title: t('ovTopPages') + ' · ' + t(metrics[report.groupMetric]),
            rows: page.slice(0, listed).map((row) => [row.name, row.value]),
          }
        : undefined,
    note: source.failure || source.restored ? t('ovPrevious') : undefined,
  }
}

function google(
  t: Translate,
  locale: Locale,
  source: Connection | null | undefined,
  report: GoogleReport | undefined,
): Tile | string | null {
  if (!source) return null
  if (previousAccount(source)) return t('gcAwaitingReport')
  if (!report && source.failure === 'empty') return t('ovFirstGoogle')
  if (!report) return t(source.failure ? 'scFailed' : 'scWaiting')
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
    list:
      query?.length && page?.length
        ? {
            title: t('ovClickedPages'),
            rows: page.slice(0, listed).map((row) => [shortPath(row.name), row.clicks]),
          }
        : undefined,
    note:
      source.failure || source.restored ? t('ovPrevious') : report.partial ? t('blPartial') : undefined,
  }
}

function rankings(t: Translate, tracked: number, data?: Library): Tile | string | null {
  if (!tracked) return null
  if (!data?.withSerp) return t('ovNoRankings')
  return {
    value: data.topTen,
    unit: t('ovTop', { total: data.withSerp }),
    rows: data.items
      .filter((row) => row.position)
      .slice(0, listed)
      .map((row) => {
        const { position } = row
        if (!position) return [row.phrase, '–']
        if (position.organic == null) return [row.phrase, t('kwNoHit', { n: position.depth })]
        const rank = t('ovRank', { number: position.organic })
        const change = rankChange(row)
        if (!change || change === 'new') return [row.phrase, rank]
        return [row.phrase, rank, change > 0 ? 'teal' : 'red']
      }),
  }
}

function mentions(t: Translate, data?: Visibility): Tile | string | null {
  if (!data?.total) return null
  if (!data.observations.length) return t('ovNoAI')
  const { mentions, total, comparisons, change } = summary(data.observations)
  const partial = data.questions.length < data.total || data.observations.length < data.observationsTotal
  return {
    value: mentions,
    unit: t('ovAnswers', { total }),
    change: !partial && comparisons === total ? change : undefined,
    rows: byAssistant(data.observations)
      .slice(0, listed)
      .map((model) => [model.name, model.mentions]),
    list: {
      title: t('ovMentions'),
      rows: data.questions
        .map((question) => promptResults(question, data.observations))
        .filter((result) => result.total > 0)
        .sort((a, b) => b.mentions - a.mentions)
        .slice(0, listed)
        .map((result) => [result.text, result.mentions]),
    },
    note: partial ? t('blPartial') : undefined,
  }
}

function links(t: Translate, list?: LinkList | null): Tile | null {
  if (!list) return null
  const records = linksFor(list, { host: list.domain, path: '' })
  const domains = groupLinks(records, 'domain')
  return {
    value: records.length,
    unit: t('ovReferrals', { count: domains.length }),
    rows: domains.slice(0, listed).map((group) => {
      if (!group.active) return [group.key, t('blLost'), 'red']
      if (group.recent === group.links.length) return [group.key, t('blNew'), 'teal']
      return [group.key, group.links.length]
    }),
    note: list.partial ? t('blPartial') : undefined,
  }
}

type Site = Pick<WorkspaceOverview, 'latest' | 'modules'> &
  Partial<Pick<WorkspaceOverview, 'operations'>>

function audit(t: Translate, { latest, operations }: Site): Tile | string | null {
  const running = operations?.find((job) => underway(job.status))
  if (latest) {
    const coverage = coverageLabel(latest)
    return {
      value: latest.findingCount,
      unit: t(latest.findingCount === 1 ? 'ovFinding' : 'findings'),
      rows: [
        [t('errors'), latest.findingCount - latest.warningCount, 'red'],
        [t('warnings'), latest.warningCount, 'amber'],
        [t('pages'), latest.pagesChecked],
      ],
      note: running ? t('ovCrawlRunning') : coverage ? t(coverage) : undefined,
    }
  }
  if (running)
    return running.status === 'running' && running.progress
      ? t('crawlProgress', running.progress)
      : t(running.status === 'running' ? 'ovCrawlRunning' : 'ovCrawlQueued')
  // The newest crawl ended without a result: name that, the Site Audit holds the reason.
  const [last] = operations ?? []
  return last && last.status !== 'completed' && last.status !== 'cancelled' ? t('ovCrawlFailed') : null
}

export function overviewTiles(t: Translate, locale: Locale, site: Site, data: OverviewData): Tiles {
  const { traffic, search } = reports(data)
  const tiles: Tiles = {}
  const { keywords, rivals } = data
  const { modules } = site
  if (modules?.includes('monitoring')) tiles.monitoring = visitors(t, locale, data.traffic, traffic)
  if (modules?.includes('googleSearch')) tiles.googleSearch = google(t, locale, data.search, search)
  if (modules?.includes('keywords')) tiles.rankings = rankings(t, keywords?.tracked ?? 0, data.rankings)
  tiles.audit = audit(t, site)
  if (modules?.includes('keywords'))
    tiles.keywords = keywords?.total
      ? {
          value: keywords.total,
          unit: t('ovLists', { count: keywords.lists.length }),
          rows: [
            [t('kwTracked'), keywords.tracked],
            [t('kwCoverage'), keywords.withMetrics],
            [t('kwSerpCount'), keywords.withSerp],
          ],
          list: volumes(t, keywords),
        }
      : null
  if (modules?.includes('competition'))
    tiles.competition = rivals?.total
      ? {
          value: rivals.total,
          unit: t(rivals.total === 1 ? 'blCompetitor' : 'ovRivals'),
          rows: rivals.items.slice(0, listed).map((item) => [item.title, '']),
        }
      : null
  if (modules?.includes('visibility')) tiles.visibility = mentions(t, data.visibility)
  if (modules?.includes('backlinks')) tiles.backlinks = links(t, data.links)
  // A failed read says nothing about the area, so it never counts as not set up.
  for (const area of data.unavailable ?? []) {
    if (area in tiles) tiles[area] = t('scFailed')
    if (area === 'keywords') delete tiles.rankings
  }
  return tiles
}

function volumes(t: Translate, { items }: Library): Tile['list'] {
  const rows = items.flatMap((row): [string, number][] => {
    const volume = row.metrics?.value.volume
    return volume == null ? [] : [[row.phrase, volume]]
  })
  return rows.length ? { title: t('ovVolumes'), rows: rows.slice(0, listed) } : undefined
}

const order: Area[] = [
  'audit',
  'googleSearch',
  'monitoring',
  'keywords',
  'rankings',
  'competition',
  'backlinks',
  'visibility',
]
// What is not set up yet, the most useful step first: saved keywords only miss
// their positions, a crawl needs no access, connected sources cost nothing.
export function missingAreas(tiles: Tiles): Area[] {
  const missing = order.filter((area) => tiles[area] === null)
  return tiles.keywords && missing.includes('rankings')
    ? ['rankings', ...missing.filter((area) => area !== 'rankings')]
    : missing
}
