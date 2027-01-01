import { clicks as localClicks } from './source-actions.ts'
import { bingDisconnect, bingSync, bingTools } from './bing.ts'
import type { z } from 'zod'
import { SearchTableQuery, type SearchTable } from '@crawlfoundry/contracts/agent/search'
import { FileReady } from '@crawlfoundry/contracts/agent/items'
import { instant, sorted } from '@crawlfoundry/contracts/agent/common'
import {
  Breakdown,
  BreakdownInput,
  ConnectInput,
  ConnectLink,
  Disconnected,
  IndexChange,
  IndexChecked,
  IndexCheckInput,
  IndexExportInput,
  IndexHistory,
  IndexOverview,
  IndexPageDetails,
  IndexPageIdInput,
  IndexPageInput,
  IndexPages,
  IndexPagesInput,
  Movers,
  MoversInput,
  NoInput,
  Opportunities,
  OpportunitiesInput,
  Pages,
  Properties,
  Queries,
  QueriesInput,
  QueryPages,
  QueryPagesInput,
  SearchConnection,
  SearchConsoleChange,
  SearchExportInput,
  SearchSeriesInput,
  SearchSummary,
  SearchSummaryInput,
  Sitemaps,
  Synced,
  SyncInput,
  type SearchFigures,
} from '@crawlfoundry/contracts/agent/search-api'
import { googleUpdateCoverage, updatesIn } from '@crawlfoundry/contracts/rankings'
import { IndexCheck, type IndexPage, type IndexWatch } from '@crawlfoundry/contracts/index-monitor'
import type { SavedInspection } from '@crawlfoundry/contracts/google'
import {
  connectedSource,
  currentSource,
  dropSource,
  editSource,
  Fault,
  measurementOf,
  placeOf,
  searchBreakdown,
  searchIndexPage,
  searchMovers,
  searchOpportunities,
  searchPerformance,
  searchSitemaps,
  searchTable,
  syncSource,
} from '../index.ts'
import { paths, time, windowed } from './audit-parts.ts'
import { wrong } from './execute.ts'
import { measurementFile } from './items.ts'
import {
  accepted,
  choiceOf,
  connectionOf,
  connectLink,
  course,
  gone,
  lastOf,
  propertiesOf,
  removingLast,
  reported,
  round,
  sourceEdit,
  synced,
} from './measured-parts.ts'
import { pages, slice } from './paging.ts'
import { area, capability, tool, type Call } from './registry.ts'

// Search Console and the Google index for programs (docs/adr/0020-agent-access.md). All of
// it answers from stored reports. Only syncs, checks and the list of properties ask Google.
const feature = 'googleSearch' as const
const read = { right: 'read' } as const
const base = '/search-console'
const about = (found: Parameters<typeof reported>[0], ...fields: string[]) =>
  reported(found, 'search_console', paths.search, fields)

const figures = ({ clicks, impressions, ctr, position }: SearchFigures) => ({
  ...{ clicks, impressions, ctr: round(ctr), position: round(position) },
})
const rounded = <K extends string>(change: Record<K, number | null>) =>
  Object.fromEntries(
    Object.entries<number | null>(change).map(([name, value]) => [name, round(value)]),
  ) as Record<K, number | null>
const before = (value: SearchFigures | null) => ({
  clicksBefore: value?.clicks ?? null,
  impressionsBefore: value?.impressions ?? null,
  positionBefore: round(value?.position),
})

async function performance(call: Call, input: z.infer<typeof SearchSummaryInput>) {
  const { db, actor, site } = call
  // Without a word about it the period before stands beside the figures, not its whole course.
  const { compare = 'previous' } = input
  const choice = choiceOf(call, { ...input, compare })
  const found = await searchPerformance(db, actor, site.id, choice)
  if (gone(found))
    return {
      data: {
        ...{ figures: null, before: null, change: null, days: 0, known: 0 },
        ...{ series: null, seriesBefore: null },
        ...(input.interval && {
          googleUpdateCoverage,
          googleUpdates: choice.period ? updatesIn(choice.period) : [],
        }),
      },
      ...about(found, 'figures'),
    }
  const { current, compare: earlier, change, source } = found
  const unmatched = compare !== 'none' && !earlier?.values
  return {
    data: {
      ...(found.searchAi && { searchAi: found.searchAi }),
      figures: current.values && figures(current.values),
      before: earlier?.values ? figures(earlier.values) : null,
      change: change && rounded(change),
      ...{ days: current.days, known: current.known },
      ...(earlier && earlier.known < earlier.days && { knownBefore: earlier.known }),
      ...(input.interval && { googleUpdateCoverage, googleUpdates: updatesIn(current) }),
      series: course(found.series, figures),
      seriesBefore: input.compare && !unmatched ? course(found.compareSeries, figures) : null,
    },
    ...about({ source }, 'figures'),
    period: {
      period: { from: current.from, to: current.to },
      compare: earlier && { from: earlier.from, to: earlier.to },
      ...(input.interval && { interval: input.interval }),
    },
    coverage: { known: current.known, total: current.days },
    missing: [
      ...(current.missing ? [{ fields: ['figures'], reason: current.missing }] : []),
      ...(compare !== 'none' && !change
        ? [
            {
              fields: unmatched ? ['before', 'change'] : ['change'],
              reason: 'no_comparison' as const,
              availableFrom: found.availableFrom ?? null,
            },
          ]
        : []),
    ],
  }
}
const summary = capability({
  id: 'search_console.summary',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  title: { de: 'Klicks und Impressionen', en: 'Clicks and impressions' },
  text: {
    de: 'Summen eines Zeitraums mit der Veränderung zum Zeitraum davor, mit interval der Verlauf.',
    en: 'Totals of a period with the change against the period before, with interval the course.',
  },
  input: SearchSummaryInput,
  output: SearchSummary,
  untrusted: ['searchAi.pages.name'],
  rest: { method: 'GET', path: base + '/summary' },
  example: { period: '1m', compare: 'previous' },
  run: performance,
})
const series = capability({
  id: 'search_console.series',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  title: { de: 'Verlauf der Suche', en: 'Course of search' },
  text: {
    de: 'Klicks, Impressionen, CTR und Position je Tag, Woche oder Monat.',
    en: 'Clicks, impressions, CTR and position per day, week or month.',
  },
  input: SearchSeriesInput,
  output: SearchSummary,
  untrusted: ['searchAi.pages.name'],
  rest: { method: 'GET', path: base + '/series' },
  example: { period: '1m', interval: 'week' },
  run: performance,
})

type Listing = z.infer<typeof QueriesInput> & { query?: string | undefined; page?: string | undefined }
type Row = Extract<z.infer<typeof SearchTable>, { items: unknown }>['items'][number]
const fullAddress = (address: string) =>
  SearchTableQuery.shape.page.safeParse('https://' + address).success
async function table(call: Call, by: 'query' | 'page' | 'queryPage', input: Listing) {
  const { db, actor, site } = call
  const { period, places, sort = '-clicks', page, query, ...filter } = input
  const order = sorted(sort)
  const place = page === undefined ? undefined : placeOf(page, site.domain)
  if (page !== undefined && (!place || place.host)) throw wrong('page', 'other_website')
  // Escapes make an address longer than what was written.
  if (place?.paths.some((path) => !fullAddress(site.domain + path))) throw wrong('page', 'too_big')
  const ask = (address?: string) =>
    windowed(call, (range) =>
      searchTable(db, actor, site.id, {
        ...{ by, last: lastOf(period), ...filter, ...range, band: places, query, page: address },
        ...{ sort: order.by, descending: order.desc },
      }),
    )
  // The report names pages with protocol and host, a caller often only the path.
  const variants = place
    ? place.paths.flatMap((path) => ['https://', 'http://'].map((start) => start + site.domain + path))
    : [undefined]
  let found = await ask(variants[0])
  for (const address of variants.slice(1)) {
    if (found.total) break
    found = await ask(address)
  }
  const { first, items, total, next } = found
  return {
    rows: items,
    about: {
      limited: !gone(first) && first.limited,
      places: gone(first) ? null : first.bands,
    },
    frame: { ...about(first, 'items'), total: gone(first) ? null : total, next },
  }
}
const rest = (row: Row) => ({ ...figures(row), ...before(row.before) })
const queries = capability({
  id: 'search_console.queries',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  paged: true,
  title: { de: 'Suchanfragen', en: 'Search queries' },
  text: {
    de: 'Wonach Menschen gesucht haben, als Google die Website zeigte.',
    en: 'What people searched for when Google showed the website.',
  },
  input: QueriesInput,
  output: Queries,
  rest: { method: 'GET', path: base + '/queries' },
  untrusted: ['items.query'],
  example: { focus: 'near' },
  async run(call, input) {
    const { rows, about, frame } = await table(call, 'query', input)
    const items = rows.map((row) => ({
      ...{ query: row.query ?? '', ...rest(row), severalPages: row.shared },
    }))
    return { data: { items, ...about }, ...frame }
  },
})
const searchPages = capability({
  id: 'search_console.pages',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  paged: true,
  title: { de: 'Seiten in der Suche', en: 'Pages in search' },
  text: {
    de: 'Klicks, Impressionen und Position je Seite.',
    en: 'Clicks, impressions and position per page.',
  },
  input: QueriesInput,
  output: Pages,
  rest: { method: 'GET', path: base + '/pages' },
  untrusted: ['items.page'],
  example: { sort: '-impressions' },
  async run(call, input) {
    const { rows, about, frame } = await table(call, 'page', input)
    const items = rows.map((row) => ({
      page: row.page ?? '',
      ...rest(row),
      ...(row.searchAi && { searchAi: row.searchAi }),
    }))
    return { data: { items, ...about }, ...frame }
  },
})
const queryPages = capability({
  id: 'search_console.query_pages',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  paged: true,
  title: { de: 'Suchanfragen je Seite', en: 'Search queries per page' },
  text: {
    de: 'Welche Seite für welche Suchanfrage erschien. Mit page oder query nur dazu.',
    en: 'Which page appeared for which search query. With page or query only those.',
  },
  input: QueryPagesInput,
  output: QueryPages,
  rest: { method: 'GET', path: base + '/query-pages' },
  untrusted: ['items.query', 'items.page'],
  example: { page: '/rosen' },
  async run(call, input) {
    if (input.query && input.page) throw wrong('page', 'query_or_page')
    const { rows, about, frame } = await table(call, 'queryPage', input)
    const items = rows.map((row) => ({ query: row.query ?? '', page: row.page ?? '', ...rest(row) }))
    return { data: { items, ...about }, ...frame }
  },
})
const breakdown = capability({
  id: 'search_console.breakdown',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  paged: true,
  title: { de: 'Suche nach Gerät und Land', en: 'Search by device and country' },
  text: {
    de: 'Klicks und Impressionen nach Gerät, Land, Darstellung oder Suchart.',
    en: 'Clicks and impressions by device, country, appearance or type of search.',
  },
  input: BreakdownInput,
  output: Breakdown,
  rest: { method: 'GET', path: base + '/breakdowns' },
  untrusted: ['items.name', 'daily.parts.name'],
  example: { by: 'device' },
  async run(call, { period, by, daily }) {
    const { db, actor, site } = call
    const { first, ...found } = await windowed(call, (range) =>
      searchBreakdown(db, actor, site.id, { by, last: lastOf(period), ...range }),
    )
    return {
      data: {
        items: found.items.map((row) => ({ name: row.name, ...figures(row), ...before(row.before) })),
        daily: (daily && !gone(first) && first.daily) || null,
      },
      ...about(first, 'items'),
      total: gone(first) ? null : found.total,
      next: found.next,
    }
  },
})
const sitemaps = capability({
  id: 'search_console.sitemaps',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  paged: true,
  title: { de: 'Sitemaps bei Google', en: 'Sitemaps at Google' },
  text: {
    de: 'Eingereichte Sitemaps mit Lesezeit, Seiten und Fehlern.',
    en: 'Submitted sitemaps with the time of reading, pages and errors.',
  },
  input: NoInput,
  output: Sitemaps,
  rest: { method: 'GET', path: base + '/sitemaps' },
  untrusted: ['items.url'],
  example: {},
  async run({ db, actor, site, page }) {
    const found = await searchSitemaps(db, actor, site.id)
    const rows = gone(found) ? [] : found.items
    const { items, ...rest } = slice(
      page,
      rows.map(({ path, submittedAt, downloadedAt, ...row }) => ({
        ...{ url: path, submittedAt: time(submittedAt), readAt: time(downloadedAt), ...row },
      })),
    )
    return { data: { items }, ...rest, ...about(found, 'items') }
  },
})

// Connection
const connected = ({ db, actor, site }: Call) => connectedSource(db, actor, site.id, feature)
async function state(call: Call) {
  const { source } = await connected(call)
  return {
    data: { connection: source && connectionOf(source) },
    source: 'search_console' as const,
    asOf: source?.fetchedAt ?? null,
    link: paths.search,
    ...(!source && {
      missing: [{ fields: ['connection'], reason: 'not_connected' as const }],
    }),
  }
}
const connection = capability({
  id: 'search_console.connection',
  ...read,
  title: { de: 'Search-Console-Verbindung', en: 'Search Console connection' },
  text: {
    de: 'Verbundene Property, letzter Abruf, vorhandene Zeiträume und täglicher Abruf.',
    en: 'Connected property, last read, stored periods and the daily read.',
  },
  input: NoInput,
  output: SearchConnection,
  rest: { method: 'GET', path: base },
  untrusted: ['connection.name', 'connection.target'],
  example: {},
  run: (call) => state(call),
})
const properties = capability({
  id: 'search_console.properties',
  ...read,
  paged: true,
  outward: true,
  title: { de: 'Mögliche Properties', en: 'Available properties' },
  text: {
    de: 'Properties der angemeldeten Google-Konten, die zu dieser Website passen. Fragt Google.',
    en: 'Properties of the signed-in Google accounts that fit this website. Asks Google.',
  },
  input: NoInput,
  output: Properties,
  rest: { method: 'GET', path: base + '/properties' },
  untrusted: ['items.name', 'items.target'],
  example: {},
  async run(call) {
    const { db, actor, site, page } = call
    const { finder } = measurementOf(db)
    const found = await finder.find(actor, site.id, { provider: 'gsc', fresh: false })
    const all = propertiesOf(found, (await connected(call)).source?.target)
    const { items, ...rest } = slice(page, all.items)
    return { data: { items, failures: all.failures }, ...rest, link: paths.search }
  },
})
const searchTool = tool(
  {
    name: 'search_performance',
    title: { de: 'Suchleistung', en: 'Search performance' },
    text: {
      de: 'Echte Klicks und Impressionen aus der Search Console. summary zeigt auch Google-KI-Antworten als Teil der Summe mit eigenen Zeiträumen. Mit interval auch Tageswerte. Dazu Suchanfragen, Seiten, Paare aus beiden, Geräte und Länder, Sitemaps und die Verbindung. Kostet nichts. Fehlt ein Zeitraum (not_measured), holt ihn search_sync. Für eine einzelne Seite nimm page_details. Geordnete Chancen zeigt search_opportunities.',
      en: 'Real clicks and impressions from Search Console. summary includes Google AI answers within overall figures with their own dates. Set interval for daily values. Also search queries, pages, pairs of both, devices and countries, sitemaps and the connection. Costs nothing. If a period is missing (not_measured), search_sync reads it. For a single page use page_details. For prioritized opportunities use search_opportunities.',
    },
  },
  {
    view: {
      ...{ summary, queries, pages: searchPages, query_pages: queryPages },
      ...{ breakdown, sitemaps, connection, properties },
    },
  },
)

const opportunities = capability({
  id: 'search_console.opportunities',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  paged: true,
  title: { de: 'Chancen in der Suche', en: 'Opportunities in search' },
  text: {
    de: 'Suchanfragen knapp hinter den ersten Plätzen, mit wenig Klicks oder mit mehreren eigenen Seiten. Klicks und Impressionen gelten für die ganze Suchanfrage, pageImpressions nur für page.',
    en: 'Search queries just behind the first places, with few clicks or with several own pages. Clicks and impressions are those of the whole query, pageImpressions those of page alone.',
  },
  input: OpportunitiesInput,
  output: Opportunities,
  rest: { method: 'GET', path: base + '/opportunities' },
  untrusted: ['items.query', 'items.page', 'items.otherPages'],
  example: { minImpressions: 10 },
  async run(call, { period, language, ...filter }) {
    const { db, actor, site } = call
    const { first, ...found } = await windowed(call, (range) =>
      searchOpportunities(db, actor, site.id, {
        ...{ ...filter, ...range, locale: language, last: lastOf(period) },
      }),
    )
    return {
      data: {
        items: found.items.map(({ kind, query, page, pages, ...row }) => ({
          ...{ kind, query: query ?? '', page, ...figures(row), ...before(row.before) },
          pageImpressions: pages[0]?.impressions ?? null,
          otherPages: pages.slice(1, 6),
        })),
        kinds: gone(first) ? null : first.kinds,
        advice: Object.fromEntries(found.items.map(({ kind, advice }) => [kind, advice])),
      },
      ...about(first, 'items'),
      total: gone(first) ? null : found.total,
      next: found.next,
    }
  },
})
const movers = capability({
  id: 'search_console.movers',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  paged: true,
  title: { de: 'Gewinner und Verlierer', en: 'Winners and losers' },
  text: {
    de: 'Suchanfragen oder Seiten, die gegenüber dem Zeitraum davor Klicks verloren oder gewonnen haben. difference zählt nur diese Verlierer oder Gewinner unter den gelesenen Zeilen, nicht die ganze Website.',
    en: 'Search queries or pages that lost or won clicks against the period before. difference adds up only these losers or winners among the rows that were read, not the whole website.',
  },
  input: MoversInput,
  output: Movers,
  rest: { method: 'GET', path: base + '/movers' },
  untrusted: ['items.name'],
  example: { by: 'page', direction: 'losers' },
  async run(call, { period, language, by = 'query', direction = 'losers', minClicks }) {
    const { db, actor, site } = call
    const { first, ...found } = await windowed(call, (range) =>
      searchMovers(db, actor, site.id, {
        ...{ by, direction, ...range, locale: language, last: lastOf(period) },
        ...(minClicks && { minimum: minClicks }),
      }),
    )
    return {
      data: {
        items: found.items.map(({ difference, ...row }) => ({
          ...{ name: row[by] ?? '', difference, ...figures(row), ...before(row.before) },
        })),
        difference: gone(first) ? null : first.difference,
        advice: gone(first) ? null : first.advice,
      },
      ...about(first, 'items'),
      ...(!gone(first) &&
        first.limited && {
          missing: [
            {
              fields: ['items', 'total', 'difference'],
              reason: 'no_comparison' as const,
              next:
                language === 'de'
                  ? 'Neue und verschwundene Zeilen sind im Vergleich nicht enthalten.'
                  : 'The comparison excludes rows that appeared or disappeared.',
            },
          ],
        }),
      total: gone(first) ? null : found.total,
      next: found.next,
    }
  },
})
const chances = tool(
  {
    name: 'search_opportunities',
    title: { de: 'Chancen und Verluste', en: 'Opportunities and losses' },
    text: {
      de: 'Wo sich Arbeit in der Google-Suche lohnt: Suchanfragen knapp vor den ersten Plätzen, mit schwacher Klickrate oder mit konkurrierenden eigenen Seiten. movers zeigt, was Klicks verloren oder gewonnen hat, difference darin nur die Summe dieser Verlierer oder Gewinner unter den gelesenen Zeilen. Zahlen und Verlauf der ganzen Website zeigt search_performance. Kostet nichts. Danach page_details für die betroffene Seite.',
      en: 'Where work pays off in Google search: search queries close to the first places, with a weak click rate or with own pages competing. movers shows what lost or won clicks, difference in it only adds up these losers or winners among the rows that were read. Use search_performance for site-wide figures and trends. Costs nothing. Then use page_details for the page concerned.',
    },
  },
  { view: { opportunities, movers } },
)

// The Google index
const watching = async (call: Call) => {
  const { db, actor, site } = call
  const { source } = await currentSource(db, actor, site.id, feature)
  if (!source) return null
  const { watch } = measurementOf(db)
  return { id: source.id, target: source.target, watch, asOf: source.fetchedAt }
}
type Watched = NonNullable<Awaited<ReturnType<typeof watching>>>
const unconnected = (...fields: string[]) => ({
  link: paths.index,
  missing: [{ fields, reason: 'not_connected' as const }],
})
const indexed = { source: 'search_console' as const, link: paths.index }
const overviewOf = (found: IndexWatch | null, offered: number) => {
  const { round, moves, quota } = found ?? {}
  return {
    ...{ watched: !!found, paused: found?.pause ?? null },
    ...{ pages: found?.pages ?? offered, checked: found?.checked ?? 0, skipped: found?.skipped ?? 0 },
    statuses: found?.statuses ?? [],
    ...{ dropped: moves?.dropped ?? [], gained: moves?.gained ?? [], pending: moves?.pending ?? [] },
    ...{ roundEndsAt: time(round?.endsAt), quota: quota ?? null },
  }
}
async function indexState(call: Call, found?: Watched | null) {
  const source = found ?? (await watching(call))
  if (!source) return { data: overviewOf(null, 0), ...unconnected('statuses') }
  const { watch, offer } = await source.watch.state(call.actor, call.site.id, { source: source.id })
  return {
    data: overviewOf(watch, offer?.pages ?? 0),
    ...indexed,
    ...(watch
      ? { coverage: { known: Math.min(watch.checked, watch.pages), total: watch.pages } }
      : { missing: [{ fields: ['statuses'], reason: 'not_measured' as const }] }),
  }
}
const indexOverview = capability({
  id: 'search_console.index',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  title: { de: 'Google-Index im Überblick', en: 'Google index at a glance' },
  text: {
    de: 'Wie viele Seiten Google aufgenommen hat, warum die anderen fehlen und was sich geändert hat.',
    en: 'How many pages Google has taken in, why the others are missing and what changed.',
  },
  input: NoInput,
  output: IndexOverview,
  rest: { method: 'GET', path: '/index' },
  example: {},
  run: (call) => indexState(call),
})
const indexRow = ({ move, checkedAt, crawledAt, ...row }: IndexPage) => ({
  ...{ ...row, checkedAt: time(checkedAt), crawledAt: time(crawledAt) },
  change: move && { ...move, at: instant(move.at) },
})
type IndexFilters = Pick<z.infer<typeof IndexPagesInput>, 'status' | 'change' | 'checked' | 'search'>
const indexFilter = ({ status, change, checked, search }: IndexFilters) => ({
  ...(status && { status }),
  ...(change && { move: change }),
  ...(checked && { age: checked }),
  ...(search && { text: search }),
})
const indexPages = capability({
  id: 'search_console.index_pages',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  paged: true,
  title: { de: 'Seiten im Index', en: 'Pages in the index' },
  text: {
    de: 'Indexstatus je Seite, filterbar nach Status und Veränderung.',
    en: 'Index status per page, filtered by status and change.',
  },
  input: IndexPagesInput,
  output: IndexPages,
  rest: { method: 'GET', path: '/index/pages' },
  untrusted: ['items.path'],
  example: { status: 'excluded' },
  async run(call, { sortBy = 'clicks', ascending = false, ...filter }) {
    const found = await watching(call)
    if (!found) return { data: { items: [] }, ...unconnected('items') }
    const { actor, site } = call
    const { items, ...rest } = await pages(
      call.page,
      100,
      async (page, size) => {
        const { rows, total } = await found.watch.pages(actor, site.id, {
          ...{ source: found.id, filter: indexFilter(filter), page, size },
          ...{ sort: sortBy, descending: !ascending },
        })
        return { items: rows, total }
      },
      10,
    ).catch(unwatched)
    if (!items) return { data: { items: [] }, ...indexed, ...unmeasured('items') }
    return { data: { items: items.map(indexRow) }, ...rest, ...indexed }
  },
})
const unmeasured = (...fields: string[]) => ({
  missing: [{ fields, reason: 'not_measured' as const }],
})
// Without a watch of the whole website there are no lists.
function unwatched(error: unknown): { items: null } {
  if (error instanceof Fault && error.code === 'not_found') return { items: null }
  throw error
}
const inspected = (saved: SavedInspection | null) => ({
  verdict: saved?.current.verdict ?? null,
  canonical: saved?.current.googleCanonical ?? null,
})
const indexPage = capability({
  id: 'search_console.index_page',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  title: { de: 'Eine Seite im Index', en: 'One page in the index' },
  text: {
    de: 'Indexstatus einer Adresse mit Verlauf und der von Google gewählten Adresse.',
    en: 'Index status of an address with its history and the address Google chose.',
  },
  input: IndexPageInput,
  output: IndexPageDetails,
  rest: { method: 'GET', path: '/index/pages/by-url' },
  untrusted: ['path', 'googleCanonical', 'verdict'],
  example: { url: '/rosen' },
  async run({ db, actor, site }, { url }) {
    const found = await searchIndexPage(db, actor, site.id, { url })
    const known = gone(found) ? null : found
    const row = known?.watch?.row
    const { verdict, canonical } = inspected(known?.inspection ?? null)
    const place = placeOf(url, site.domain)
    return {
      data: {
        ...{ id: row?.id ?? null, path: known?.path ?? place?.paths[0] ?? url },
        status: row?.status ?? null,
        checkedAt: time(row?.checkedAt ?? known?.inspection?.checkedAt),
        crawledAt: time(row?.crawledAt ?? known?.inspection?.current.crawledAt),
        ...{ clicks: row?.clicks ?? null, impressions: row?.impressions ?? null },
        change: row?.move ? { ...row.move, at: instant(row.move.at) } : null,
        googleCanonical: known?.watch?.canonical ?? canonical,
        verdict,
        nextCheckAt: time(known?.watch?.nextAt),
        history: (known?.watch?.history ?? []).map(({ at, status }) => ({ at: instant(at), status })),
      },
      ...indexed,
      ...(gone(found) && {
        missing: [{ fields: ['status', 'clicks', 'impressions'], reason: found.missing }],
      }),
      ...(known && !row && { missing: [{ fields: ['clicks', 'impressions'], reason: 'not_measured' }] }),
    }
  },
})
async function connectedWatch(call: Call) {
  const found = await watching(call)
  if (!found) throw new Fault('conflict', { reason: 'not_connected' })
  return found
}
const indexPageById = capability({
  id: 'search_console.index_page_by_id',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  title: { de: 'Eine beobachtete Seite', en: 'One watched page' },
  text: {
    de: 'Eine Seite aus der Liste des Index mit Verlauf.',
    en: 'A page from the list of the index with its history.',
  },
  input: IndexPageIdInput,
  output: IndexPageDetails,
  rest: { method: 'GET', path: '/index/pages/{pageId}' },
  untrusted: ['path', 'googleCanonical', 'verdict'],
  example: { pageId: 1 },
  async run(call, { pageId }) {
    const found = await watching(call)
    if (!found) throw new Fault('not_found')
    const { row, canonical, nextAt, history } = await found.watch.page(call.actor, call.site.id, {
      ...{ source: found.id, page: pageId },
    })
    return {
      data: {
        ...indexRow(row),
        ...{ googleCanonical: canonical, verdict: null, nextCheckAt: time(nextAt) },
        history: history.map(({ at, status }) => ({ at: instant(at), status })),
      },
      ...indexed,
    }
  },
})
const indexHistory = capability({
  id: 'search_console.index_history',
  own: ['strategist', 'watcher', 'content_maker'],
  ...read,
  paged: true,
  title: { de: 'Verlauf des Index', en: 'History of the index' },
  text: {
    de: 'Aufgenommene und verlorene Seiten je Tag, höchstens 28 Tage.',
    en: 'Pages taken in and lost per day, 28 days at most.',
  },
  input: NoInput,
  output: IndexHistory,
  rest: { method: 'GET', path: '/index/history' },
  example: {},
  async run(call) {
    const found = await watching(call)
    if (!found) return { data: { items: [] }, ...unconnected('items') }
    const { watch } = await found.watch.state(call.actor, call.site.id, { source: found.id })
    const { items, ...rest } = slice(call.page, watch?.days ?? [])
    return { data: { items }, ...rest, ...indexed, ...(!watch && unmeasured('items')) }
  },
})
const indexTool = tool(
  {
    name: 'index_status',
    title: { de: 'Google-Index', en: 'Google index' },
    text: {
      de: 'Welche Seiten Google aufgenommen hat und warum andere fehlen, aus der gespeicherten Beobachtung. overview zuerst, dann pages mit status oder change, page für eine Adresse, history für den Verlauf. Kostet nichts. Den Stand jetzt prüft search_sync mit index.',
      en: 'Which pages Google has taken in and why others are missing, from the stored watch. Start with overview, then pages with status or change, page for one address, history for the course. Costs nothing. search_sync with index asks for the state now.',
    },
  },
  {
    view: { overview: indexOverview, pages: indexPages, page: indexPage, history: indexHistory },
  },
)
const check = capability({
  id: 'search_console.index_check',
  right: 'run',
  additive: true,
  title: { de: 'Index jetzt prüfen', en: 'Check the index now' },
  text: {
    de: 'Fragt Google nach dem Indexstatus von bis zu 25 Adressen.',
    en: 'Asks Google for the index status of up to 25 addresses.',
  },
  input: IndexCheckInput,
  output: IndexChecked,
  rest: { method: 'POST', path: '/index/checks' },
  untrusted: [
    ...['items.url', 'items.googleCanonical', 'items.userCanonical'],
    ...['items.coverage', 'items.richIssues'],
  ],
  example: { urls: ['/rosen'] },
  async run(call, { urls }) {
    const { actor, site } = call
    const found = await connectedWatch(call)
    const start = found.target.startsWith('http://') ? 'http://' : 'https://'
    const wanted = urls.map((url) => {
      const place = placeOf(url, site.domain)
      if (!place || place.host || place.paths[0] === undefined) throw wrong('urls', 'other_website')
      const address = start + site.domain + place.paths[0]
      if (!IndexCheck.shape.paths.element.safeParse(address).success)
        throw wrong('urls', 'invalid_value')
      return address
    })
    const checked = await found.watch.check(actor, site.id, {
      ...{ source: found.id, paths: [...new Set(wanted)] },
    })
    if (!checked.ok) return { data: { issue: checked.issue, items: [] }, link: paths.index }
    return {
      data: {
        issue: null,
        items: checked.items.map(({ status, inspection }) => ({
          ...{ url: inspection.url, status, coverage: inspection.coverage },
          crawledAt: time(inspection.crawledAt),
          ...{ googleCanonical: inspection.googleCanonical, userCanonical: inspection.userCanonical },
          richIssues: (inspection.richIssues ?? []).map(({ category, item, severity, message }) => ({
            ...{ item: item ?? category, severity, message },
          })),
        })),
      },
      ...indexed,
      asOf: checked.at,
    }
  },
})
// Reading, connecting and disconnecting
const sync = capability({
  id: 'search_console.sync',
  right: 'run',
  additive: true,
  title: { de: 'Search Console abrufen', en: 'Read Search Console' },
  text: {
    de: 'Holt die neuesten Tage und auf Wunsch einen ganzen Zeitraum.',
    en: 'Reads the newest days and, if asked, a whole period.',
  },
  input: SyncInput,
  output: Synced,
  rest: { method: 'POST', path: base + '/runs' },
  example: {},
  async run({ db, actor, site }, { period }) {
    const choice = { feature, ...(period && { span: lastOf(period) }) }
    const found = await syncSource(db, actor, site.id, choice)
    return { data: synced(found), asOf: found.fetchedAt, link: paths.search }
  },
})
const syncTool = tool(
  {
    name: 'search_sync',
    title: { de: 'Google und Bing abrufen', en: 'Read Google and Bing' },
    text: {
      de: 'Holt neue Werte, kostet nichts und ist fertig, wenn die Antwort kommt. google: neue Tage aus der Search Console, mit period auch einen längeren Zeitraum mit Suchanfragen und Seiten. Google liefert Tage meist zwei bis drei Tage später. Danach search_performance. index: fragt Google sofort nach dem Indexstatus von bis zu 25 Adressen, etwa nach einer Korrektur. Das zählt zu den 2.000 Prüfungen, die Google je Property und Tag erlaubt, issue quota heißt, das Kontingent ist verbraucht. bing: neue Werte aus Bing Webmaster Tools, höchstens einmal je Minute. Danach bing_performance.',
      en: 'Reads new values, costs nothing and is done when the answer arrives. google: new days from Search Console, with period also a longer period with search queries and pages. Google usually delivers days two to three days later. Then use search_performance. index: asks Google right away for the index status of up to 25 addresses, such as after a fix. That counts towards the 2,000 checks Google allows per property and day, issue quota means none are left. bing: new values from Bing Webmaster Tools, once a minute at most. Then use bing_performance.',
    },
  },
  { action: { google: sync, index: check, bing: bingSync } },
)
const connect = capability({
  id: 'search_console.connect_link',
  right: 'write',
  idempotent: true,
  additive: true,
  title: { de: 'Link zum Verbinden', en: 'Link to connect' },
  text: {
    de: 'Adresse, unter der eine Person die Search Console verbindet.',
    en: 'Address where a person connects Search Console.',
  },
  input: ConnectInput,
  output: ConnectLink,
  rest: { method: 'POST', path: base + '/connect-link' },
  example: {},
  run: (call) => Promise.resolve(connectLink(call, paths.search)),
})
const property = capability({
  id: 'search_console.change',
  right: 'write',
  idempotent: true,
  title: { de: 'Property und täglicher Abruf', en: 'Property and daily read' },
  text: {
    de: 'Wählt eine andere Property eines angemeldeten Kontos oder schaltet den täglichen Abruf.',
    en: 'Chooses another property of a signed-in account or switches the daily read.',
  },
  input: SearchConsoleChange,
  output: SearchConnection,
  rest: { method: 'PATCH', path: base },
  untrusted: ['connection.name', 'connection.target'],
  example: { dailyFetch: false },
  async run(call, change) {
    const edit = { provider: 'gsc' as const, ...sourceEdit(change) }
    accepted(await editSource(call.db, call.actor, call.site.id, { feature }, edit))
    return state(call)
  },
})
const watch = capability({
  id: 'search_console.index_watch',
  right: 'write',
  idempotent: true,
  title: { de: 'Indexbeobachtung schalten', en: 'Switch the index watch' },
  text: {
    de: 'Startet, pausiert oder setzt die Beobachtung aller Seiten fort.',
    en: 'Starts, pauses or resumes the watch of all pages.',
  },
  input: IndexChange,
  output: IndexOverview,
  rest: { method: 'PATCH', path: '/index' },
  example: { watch: 'pause' },
  async run(call, { watch: action }) {
    const found = await connectedWatch(call)
    await found.watch.command(call.actor, call.site.id, { source: found.id, action })
    return indexState(call, found)
  },
})
const startWatch = capability({
  id: 'search_console.index_start',
  right: 'write',
  additive: true,
  title: { de: 'Indexbeobachtung starten', en: 'Start the index watch' },
  text: {
    de: 'Beobachtet bis zu 50.000 Seiten im Google-Index. Kostet nichts.',
    en: 'Watches up to 50,000 pages in the Google index. Costs nothing.',
  },
  input: NoInput,
  output: IndexOverview,
  rest: { method: 'POST', path: '/index' },
  example: {},
  async run(call) {
    const found = await connectedWatch(call)
    const { watch } = await found.watch.state(call.actor, call.site.id, { source: found.id })
    // Asking twice leaves one watch.
    if (!watch)
      await found.watch.command(call.actor, call.site.id, { source: found.id, action: 'start' })
    return indexState(call, found)
  },
})
const saveTool = tool(
  {
    name: 'search_console_save',
    title: { de: 'Search Console einrichten', en: 'Set up Search Console' },
    text: {
      de: 'connect liefert den Link, unter dem eine Person die Search Console verbindet. property wählt eine Property aus search_performance view properties oder schaltet den täglichen Abruf. index startet, pausiert oder setzt die Beobachtung aller Seiten im Google-Index fort. Kostet nichts.',
      en: 'connect returns the link where a person connects Search Console. property chooses a property from search_performance view properties or switches the daily read. index starts, pauses or resumes the watch of all pages in the Google index. Costs nothing.',
    },
  },
  { action: { connect, property, index: watch } },
)
const disconnect = capability({
  id: 'search_console.disconnect',
  right: 'delete',
  title: { de: 'Search Console trennen', en: 'Disconnect Search Console' },
  text: {
    de: 'Trennt die Property. Gespeicherte Werte und die Indexbeobachtung gehen verloren.',
    en: 'Disconnects the property. Stored values and the index watch are lost.',
  },
  input: NoInput,
  output: Disconnected,
  rest: { method: 'DELETE', path: base },
  example: {},
  async run({ db, actor, site }) {
    await dropSource(db, actor, site.id, { feature })
    return { data: { disconnected: true as const }, link: paths.search }
  },
})
const disconnectTool = tool(
  {
    name: 'search_disconnect',
    title: { de: 'Search Console oder Bing trennen', en: 'Disconnect Search Console or Bing' },
    text: {
      de: 'Trennt eine Quelle von der Website. google: Search Console mit gespeicherten Berichten und Indexbeobachtung. bing: Bing mit allen gespeicherten Werten. Die Werte gehen endgültig verloren, der Papierkorb hilft nicht. Neu verbinden kann nur eine Person in der App. Frage vorher nach.',
      en: 'Disconnects a source from the website. google: Search Console with its stored reports and the index watch. bing: Bing with every stored value. The values are lost for good, the trash does not help. Only a person can connect again in the app. Ask before.',
    },
  },
  { action: { google: disconnect, bing: bingDisconnect } },
)

const file = capability({
  id: 'search_console.export',
  ...read,
  title: { de: 'Suche als Datei', en: 'Search as a file' },
  text: {
    de: 'Suchanfragen, Seiten, Paare, Chancen oder Tage als CSV, Excel oder JSON.',
    en: 'Search queries, pages, pairs, opportunities or days as CSV, Excel or JSON.',
  },
  input: SearchExportInput,
  output: FileReady,
  rest: { method: 'GET', path: base + '/export' },
  example: { type: 'pages' },
  run: (call, { type = 'queries', format, period }) =>
    measurementFile(call, 'search_console.' + type, format, { last: lastOf(period) }),
})
const indexFile = capability({
  id: 'search_console.index_export',
  ...read,
  title: { de: 'Index als Datei', en: 'Index as a file' },
  text: {
    de: 'Der Indexstatus aller beobachteten Seiten als CSV, Excel oder JSON.',
    en: 'The index status of all watched pages as CSV, Excel or JSON.',
  },
  input: IndexExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/index/export' },
  example: { status: 'excluded' },
  run: (call, { format, ...filter }) =>
    measurementFile(call, 'search_console.index', format, indexFilter(filter)),
})

export const searchConsole = removingLast(
  area(
    'search_console',
    { de: 'Search Console und Google-Index', en: 'Search Console and Google index' },
    {
      tools: [...[searchTool, chances, indexTool, syncTool, saveTool, disconnectTool], ...bingTools],
      rest: [series, indexPageById, startWatch, file, indexFile, localClicks],
    },
  ),
)
