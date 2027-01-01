import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  type CompetitorTimeline,
  CompetitorTimelineQuery,
  exportLimit,
  ExportQuery,
  GroupQuery,
  type RankingCompetitors,
  type RankingGroups,
  RankingQuery,
  rankingPageLimit,
  type RankingRow,
  RankInterval,
} from '@crawlfoundry/contracts/rankings'
import { keywords, rankings, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { columnsOf, devices, iso, pagesOf, type Words } from './export-columns.ts'
import { exportSource, siteOf, type ExportSource } from './exports.ts'
import { moduleQuery } from './modules.ts'
import { rankingService } from './rankings.ts'

// The keyword table, positions over time, groups and competitors of the rankings as files. Bought
// results behind a row may be bound to Crawl Foundry, so every file asks for its keywords first.

const statuses = {
  up: ['Verbessert', 'Improved'],
  down: ['Verschlechtert', 'Declined'],
  unchanged: ['Unverändert', 'Unchanged'],
  new: ['Neu gefunden', 'Newly found'],
  lost: ['Nicht mehr gefunden', 'No longer found'],
  first: ['Erste Messung', 'First measurement'],
  unknown: ['Nicht vergleichbar', 'Not comparable'],
} as const satisfies Record<string, Words>
const elements = {
  own: ['Mit eigener Website', 'With the own website'],
  other: ['Mit anderer Website', 'With another website'],
  present: ['Vorhanden', 'Present'],
  absent: ['Nicht vorhanden', 'Not present'],
  unknown: ['Unbekannt', 'Unknown'],
} as const satisfies Record<string, Words>

type Place = Pick<RankingRow, 'phrase' | 'device' | 'location'> & { market: string; language: string }
const keyword = columnsOf<Place>()
const place = [
  keyword('keyword', ['Keyword', 'Keyword'], 'text', (r) => r.phrase),
  keyword('market', ['Land', 'Country'], 'text', (r) => r.market),
  keyword('language', ['Sprache', 'Language'], 'text', (r) => r.language),
  keyword('device', ['Gerät', 'Device'], 'text', (r) => r.device, devices),
  keyword('location', ['Ort', 'Location'], 'text', (r) => r.location),
]
const row = columnsOf<RankingRow>()
const table = [
  ...place,
  row('position', ['Position', 'Position'], 'number', (r) => r.position),
  row('checked_to', ['Geprüft bis', 'Checked to'], 'number', (r) => r.depth),
  row('previous_position', ['Vorher', 'Before'], 'number', (r) => r.baseline?.position ?? null),
  row('change', ['Veränderung', 'Change'], 'number', (r) => r.change),
  row('status', ['Entwicklung', 'Trend'], 'text', (r) => r.status, statuses),
  row('url', ['Gefundene Seite', 'Page found'], 'text', (r) => r.url),
  row('target_page', ['Zielseite', 'Target page'], 'text', (r) => r.targetPage),
  row('volume', ['Suchvolumen im Monat', 'Monthly searches'], 'number', (r) => r.volume),
  row('traffic', ['Geschätzte Klicks im Monat', 'Estimated monthly clicks'], 'number', (r) => r.traffic),
  row('topic', ['Thema', 'Topic'], 'text', (r) => r.topic),
  row('lists', ['Listen', 'Lists'], 'text', (r) => r.lists.join('; ') || null),
  row(
    'search_console_position',
    ['Position in der Search Console', 'Search Console position'],
    'number',
    (r) => (r.searchConsole ? Math.round(r.searchConsole.position * 10) / 10 : null),
  ),
  row('ai_overview', ['KI-Übersicht', 'AI Overview'], 'text', (r) => r.features.ai, elements),
  row(
    'featured_snippet',
    ['Hervorgehobenes Snippet', 'Featured snippet'],
    'text',
    (r) => r.features.snippet,
    elements,
  ),
  row('local_pack', ['Lokale Ergebnisse', 'Local pack'], 'text', (r) => r.features.local, elements),
  row('measured_at', ['Gemessen am', 'Measured on'], 'date', (r) => iso(r.measuredAt)),
  row('unconfirmed_loss_at', ['Unbestätigter Verlust am', 'Unconfirmed loss on'], 'date', (r) =>
    r.doubt && r.doubt.state !== 'shallow' ? iso(r.doubt.observedAt) : null,
  ),
]

type Point = Awaited<ReturnType<typeof rankings.courses>>[number]
const point = columnsOf<Point>()
const course = [
  ...place,
  point('day', ['Tag', 'Day'], 'date', (r) => r.day),
  point('position', ['Position', 'Position'], 'number', (r) => r.position),
  point('checked_to', ['Geprüft bis', 'Checked to'], 'number', (r) => r.depth),
  point('url', ['Gefundene Seite', 'Page found'], 'text', (r) => r.url),
  point('measured_at', ['Gemessen am', 'Measured on'], 'date', (r) => iso(r.measuredAt)),
]

const group = columnsOf<RankingGroups['items'][number]>()
const groups = [
  group('name', ['Gruppe', 'Group'], 'text', (r) => r.name),
  group('keywords', ['Keywords', 'Keywords'], 'number', (r) => r.keywords),
  group('pages', ['Seiten', 'Pages'], 'number', (r) => r.pages),
  group(
    'average_position',
    ['Mittlere Position', 'Average position'],
    'number',
    (r) => r.averagePosition,
  ),
  group('change', ['Veränderung', 'Change'], 'number', (r) => r.change),
  group('volume', ['Suchvolumen im Monat', 'Monthly searches'], 'number', (r) => r.volume),
  group(
    'traffic',
    ['Geschätzte Klicks im Monat', 'Estimated monthly clicks'],
    'number',
    (r) => r.traffic,
  ),
  group('top_3', ['Top 3', 'Top 3'], 'number', (r) => r.distribution.top3),
  group('top_10', ['Top 10', 'Top 10'], 'number', (r) => r.distribution.top10),
  group('top_20', ['Top 20', 'Top 20'], 'number', (r) => r.distribution.top20),
  group('top_100', ['Top 100', 'Top 100'], 'number', (r) => r.distribution.top100),
  group('not_found', ['Nicht gefunden', 'Not found'], 'number', (r) => r.distribution.notFound),
  group(
    'beyond',
    ['Nicht tief genug geprüft', 'Not checked deep enough'],
    'number',
    (r) => r.distribution.beyond,
  ),
  group('best_keyword', ['Bestes Keyword', 'Best keyword'], 'text', (r) => r.best?.phrase ?? null),
  group('best_position', ['Beste Position', 'Best position'], 'number', (r) => r.best?.position ?? null),
  group(
    'conflicts',
    ['Keywords mit mehreren Seiten', 'Keywords with several pages'],
    'number',
    (r) => r.conflicts,
  ),
]

const kinds = {
  own: ['Eigene Website', 'Own website'],
  chosen: ['Ausgewählt', 'Chosen'],
  found: ['In den Ergebnissen gefunden', 'Found in the results'],
} as const satisfies Record<string, Words>
type Host = RankingCompetitors['own'] & {
  kind: keyof typeof kinds
  label?: string | null
  shared?: number
}
const host = columnsOf<Pick<Host, 'host' | 'label' | 'kind'>>()
const website = [
  host('domain', ['Website', 'Website'], 'text', (r) => r.host),
  host('name', ['Name', 'Name'], 'text', (r) => r.label ?? null),
  host('kind', ['Art', 'Kind'], 'text', (r) => r.kind, kinds),
]
const rival = columnsOf<Host>()
const competitors = [
  ...website,
  rival('keywords', ['Keywords', 'Keywords'], 'number', (r) => r.keywords),
  rival('shared', ['Gemeinsame Keywords', 'Shared keywords'], 'number', (r) => r.shared ?? null),
  rival('top_3', ['Top 3', 'Top 3'], 'number', (r) => r.top3),
  rival('top_10', ['Top 10', 'Top 10'], 'number', (r) => r.top10),
  rival(
    'average_position',
    ['Mittlere Position', 'Average position'],
    'number',
    (r) => r.averagePosition,
  ),
  rival(
    'visibility',
    ['Sichtbarkeit in Prozent', 'Visibility in percent'],
    'number',
    (r) => r.visibility,
  ),
]
type HostPoint = CompetitorTimeline['own']['points'][number] & Pick<Host, 'host' | 'label' | 'kind'>
const hostDay = columnsOf<HostPoint>()
const hostCourse = [
  ...website,
  hostDay('day', ['Tag', 'Day'], 'date', (r) => r.day),
  hostDay('keywords', ['Keywords', 'Keywords'], 'number', (r) => r.keywords),
  hostDay('sample', ['Gemessene Keywords', 'Measured keywords'], 'number', (r) => r.sample),
  hostDay('top_10', ['Top 10', 'Top 10'], 'number', (r) => r.top10),
  hostDay(
    'average_position',
    ['Mittlere Position', 'Average position'],
    'number',
    (r) => r.averagePosition,
  ),
  hostDay(
    'visibility',
    ['Sichtbarkeit in Prozent', 'Visibility in percent'],
    'number',
    (r) => r.visibility,
  ),
]

const CourseFilter = ExportQuery.extend({ interval: RankInterval.default('day') })
const GroupFilter = GroupQuery.omit({ page: true, pageSize: true })

// The keywords behind a file. A shortened selection would pass for the whole one.
export const exportableKeywords = (
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  query: ExportQuery,
) =>
  moduleQuery('keywords', db, actor, site, z.array(z.uuid()), async (tx, s) => {
    const ids = await rankings.selection(tx, s, query)
    if (ids.length === exportLimit) {
      const { total } = await rankings.table(tx, s, { ...query, page: 1, pageSize: 1 })
      if (total > ids.length) throw new Fault('limit_reached')
    }
    if (ids.length && !(await keywords.rankingExportAllowed(tx, s, ids))) throw new Fault('forbidden')
    return ids
  })

// Bound the rows materialized per query, also for daily files over two years.
const coursePage = 128
export function rankingExports(db: Database): ExportSource[] {
  const service = rankingService(db)
  const selected = (actor: Principal, site: WorkspaceId, query: ExportQuery) =>
    exportableKeywords(db, actor, site, query)
  // The sums per day of the other websites are built in the background. A file never lacks some.
  const compared = async (actor: Principal, site: WorkspaceId, { period, filter }: RankingQuery) => {
    await selected(actor, site, ExportQuery.parse({ period, filter }))
    if (rankings.hostSums(filter))
      await moduleQuery('keywords', db, actor, site, z.null(), async (tx, s) => {
        if (await rankings.pendingDays(tx, s, period)) throw new Fault('unavailable', { retryAfter: 60 })
        return null
      })
  }
  const kindOf = (fixed: boolean) => (fixed ? ('chosen' as const) : ('found' as const))
  return [
    exportSource({
      kind: 'rankings.keywords',
      filter: ExportQuery,
      open: ({ actor, owner, filter }) => ({
        file: 'rankings',
        columns: table,
        pages: pagesOf(async function* () {
          for (let page = 1; ; page++) {
            const { rows, more } = await service.exportPage(actor, siteOf(owner), filter, page)
            yield rows
            if (!more) return
          }
        }),
      }),
    }),
    exportSource({
      kind: 'rankings.history',
      filter: CourseFilter,
      open: ({ actor, owner, filter: { interval, ...query } }) => ({
        file: 'rankings-history',
        columns: course,
        pages: pagesOf(async function* () {
          const site = siteOf(owner)
          const ids = await selected(actor, site, query)
          for (let at = 0; at < ids.length; at += coursePage)
            yield await moduleQuery('keywords', db, actor, site, z.custom<Point[]>(), (tx, s) =>
              rankings.courses(tx, s, query.period, interval, ids.slice(at, at + coursePage)),
            )
        }),
      }),
    }),
    exportSource({
      kind: 'rankings.groups',
      filter: GroupFilter,
      open: ({ actor, owner, filter }) => ({
        file: 'rankings-groups',
        columns: groups,
        pages: pagesOf(async function* () {
          const site = siteOf(owner)
          const { period, filter: chosen } = filter
          await selected(actor, site, ExportQuery.parse({ period, filter: chosen }))
          for (let page = 1; ; page++) {
            const { items, total } = await service.groups(actor, site, {
              ...filter,
              ...{ page, pageSize: rankingPageLimit },
            })
            yield items
            if (page * rankingPageLimit >= total) return
          }
        }),
      }),
    }),
    exportSource({
      kind: 'rankings.competitors',
      filter: RankingQuery,
      open: ({ actor, owner, filter }) => ({
        file: 'rankings-competitors',
        columns: competitors,
        pages: pagesOf(async function* () {
          await compared(actor, siteOf(owner), filter)
          const { own, items } = await service.competitors(actor, siteOf(owner), {
            ...filter,
            limit: 100,
          })
          yield [
            { ...own, kind: 'own' as const },
            ...items.map((item) => ({ ...item, kind: kindOf(item.fixed) })),
          ]
        }),
      }),
    }),
    exportSource({
      kind: 'rankings.competitor_history',
      filter: CompetitorTimelineQuery,
      open: ({ actor, owner, filter }) => ({
        file: 'rankings-competitor-history',
        columns: hostCourse,
        pages: pagesOf<HostPoint>(async function* () {
          await compared(actor, siteOf(owner), filter)
          const { own, items } = await service.competitorTimeline(actor, siteOf(owner), filter)
          yield own.points.map((day) => ({ ...day, host: own.host, label: null, kind: 'own' as const }))
          for (const { points, host, label, fixed } of items)
            yield points.map((day) => ({ ...day, host, label, kind: kindOf(fixed) }))
        }),
      }),
    }),
  ]
}
