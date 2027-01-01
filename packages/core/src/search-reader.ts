import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  IndexedPage,
  IndexPageAddress,
  opportunityKinds,
  SearchBreakdown,
  SearchBreakdownQuery,
  SearchByPage,
  SearchCompare,
  SearchCompareQuery,
  SearchMovers,
  SearchMoversQuery,
  SearchOpportunities,
  SearchOpportunityQuery,
  SearchPerformance,
  SearchSitemaps,
  SearchTable,
  SearchTableQuery,
} from '@crawlfoundry/contracts/agent/search'
import { searchSummary, type SearchRowItem, type SearchValue } from '@crawlfoundry/contracts/analytics'
import { PeriodChoice } from '@crawlfoundry/contracts/agent/measurement'
import {
  overlappingQueries,
  searchComparison,
  searchCoverage,
} from '@crawlfoundry/contracts/content-signals'
import { searchAdvice } from '@crawlfoundry/contracts/measure-advice'
import { change, inFocus, searchMetrics } from '@crawlfoundry/contracts/measures'
import {
  searchAiPage,
  searchAiSummary,
  type GoogleReport,
  type SearchResult,
} from '@crawlfoundry/contracts/monitoring'
import { searchKind } from '@crawlfoundry/contracts/measured-calendar'
import {
  bing,
  google,
  indexMonitor,
  measuredReports,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { placeOf } from './audit-reader.ts'
import { Fault } from './fault.ts'
import { listed, portion, windowOf } from './listing.ts'
import { performanceIn } from './measured.ts'
import { moduleQuery } from './modules.ts'
import { besideBing, noGoogle } from './search-beside.ts'
import { paginateSnapshot } from './search-rows.ts'

// Search Console and the Google index for programs. Everything is read from stored
// reports, the same ones the app shows. Nothing here asks Google.
const feature = 'googleSearch' as const
const unconnected = { missing: 'not_connected', source: null } as const

export function searchPerformance(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: PeriodChoice,
) {
  const choice = PeriodChoice.parse(input)
  return moduleQuery(feature, db, actor, site, SearchPerformance, async (tx, s) => {
    const found = performanceIn(await measuredReports.days(tx, s, feature), searchKind, choice)
    if (!('current' in found) || !found.current) return found
    const stored = await measuredReports.report(tx, s, feature, 30)
    const report = stored?.report
    if (stored?.source.id !== found.source.id || report?.kind !== 'search' || !report.searchAi)
      return found
    const searchAi = searchAiSummary(report.searchAi, choice.interval ? found.current : undefined)
    return { ...found, searchAi }
  })
}

type Pair = NonNullable<GoogleReport['queryPages']>[number]
type Figures = ReturnType<typeof searchSummary>
const figures = ({ clicks, impressions, position }: SearchValue) =>
  searchSummary([{ clicks, impressions, position }])
const changes = (now: Figures, before: Figures) =>
  Object.fromEntries(searchMetrics.map((key) => [key, change(key, now[key], before[key])])) as Record<
    keyof Figures,
    number | null
  >
function compared(row: SearchValue, previous: SearchValue | null) {
  const now = figures(row)
  const before = previous && figures(previous)
  return { ...now, before, change: before && changes(now, before) }
}

// The stored report of one length, with its breakdowns.
async function storedReport(tx: Tx, s: Scope, last = 30) {
  const found = await measuredReports.report(tx, s, feature, last)
  if (!found) return { answer: unconnected }
  const { source, report, period, readAt } = found
  const series = report?.kind === 'search' ? report : period?.kind === 'search' ? period : null
  if (!series || !readAt) return { answer: { missing: 'not_measured' as const, source } }
  const { current, previous } = series
  const value: GoogleReport = {
    kind: 'search',
    ...('groups' in series ? series : { groups: {}, partial: true, ...series.breakdown }),
    current,
    previous,
  }
  const about = (dimension: 'query' | 'page' | 'queryPage' | SearchBreakdownQuery['by']) => {
    const even = searchComparison(value) && searchCoverage(value, dimension)
    return {
      source,
      readAt,
      period: current.period,
      compare: even ? (previous?.period ?? null) : null,
      limited: !!value.limited?.includes(dimension),
    }
  }
  return { report: value, source, readAt, about }
}

const item = (row: SearchRowItem) => ({
  query: row.query ?? null,
  page: row.page ?? null,
  ...compared(row, row.previous),
  shared: !!row.overlap,
})
export function searchTable(db: Database, actor: Principal, site: WorkspaceId, input: SearchTableQuery) {
  const query = SearchTableQuery.parse(input)
  const { by, last = 30, search, focus, band, sort, descending = true } = query
  const window = windowOf(query)
  const pivot = query.query
    ? { field: 'query' as const, value: query.query }
    : query.page
      ? { field: 'page' as const, value: query.page }
      : undefined
  const wanted = {
    dimension: by,
    span: last,
    ...(search && { search }),
    ...(focus && { focus }),
    ...(band && { band }),
    ...(pivot && { pivot }),
    ...(sort && { sort }),
    direction: descending ? ('desc' as const) : ('asc' as const),
    page: window.page,
    pageSize: window.size,
  }
  return moduleQuery(feature, db, actor, site, SearchTable, async (tx, s) => {
    const stored = await storedReport(tx, s, last)
    if (stored.answer) return stored.answer
    const { report, source, readAt } = stored
    if (!(by === 'queryPage' ? report.queryPages : report.groups[by]))
      return { missing: 'not_delivered' as const, source }
    const rows = paginateSnapshot(s.site, report, readAt, wanted)
    const items = rows.items.map((row) => {
      const ai = by === 'page' && searchAiPage(report.searchAi, (name) => name === row.page)
      return { ...item(row), ...(ai && { searchAi: ai }) }
    })
    return {
      ...listed(window, rows.total, items),
      bands: rows.counts,
      ...stored.about(by),
    }
  })
}

// The same rows at Google and at Bing for programs, read like the table of the app.
export function searchCompare(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: SearchCompareQuery,
) {
  const { by, last, weeks, search, show = 'all', ...range } = SearchCompareQuery.parse(input)
  const window = windowOf(range)
  return moduleQuery(feature, db, actor, site, SearchCompare, async (tx, s) => {
    const stored = await storedReport(tx, s, last)
    const found = await bing.beside(tx, s, by, weeks)
    const report = stored.answer ? null : stored.report
    const period = found.from && found.to ? { from: found.from, to: found.to } : null
    const shown = report ?? (period && noGoogle(period))
    const counts = { all: 0, bing: 0, google: 0, only: 0 }
    const periods = { googlePeriod: report?.current.period ?? null, bingPeriod: period }
    if (!shown) return { ...listed(window, 0, []), counts, ...periods }
    const rows = paginateSnapshot(
      s.site,
      shown,
      null,
      {
        ...{ dimension: by, beside: show, page: window.page, pageSize: window.size },
        ...(search && { search }),
      },
      besideBing(s.domain, by, shown.groups[by] ?? [], found),
    )
    const items = rows.items.map(({ name, bing: other, ...row }) => {
      const { clicks, impressions, ctr, position, clicksChange } = row
      return {
        name,
        google: impressions ? { clicks, impressions, ctr, position, clicksChange } : null,
        bing: other
          ? {
              ...{ clicks: other.clicks, impressions: other.impressions, ctr: other.ctr },
              ...{ position: other.position, clicksChange: other.clicksChange },
            }
          : null,
      }
    })
    return { ...listed(window, rows.total, items), counts: rows.beside?.counts ?? counts, ...periods }
  })
}

export function searchBreakdown(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: SearchBreakdownQuery,
) {
  const query = SearchBreakdownQuery.parse(input)
  const { by } = query
  const window = windowOf(query)
  return moduleQuery(feature, db, actor, site, SearchBreakdown, async (tx, s) => {
    const stored = await storedReport(tx, s, query.last)
    if (stored.answer) return stored.answer
    const rows = stored.report.groups[by]
    if (!rows) return { missing: 'not_delivered' as const, source: stored.source }
    const about = stored.about(by)
    const ranked = rows.toSorted((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
    const daily = by === 'device' || by === 'country' ? stored.report.daily?.[by] : undefined
    const { items, ...page } = portion(window, ranked)
    return {
      ...page,
      items: items.map((row) => ({
        name: row.name,
        ...compared(row, about.compare && row.previous),
      })),
      ...about,
      daily: daily ?? null,
    }
  })
}

export function searchMovers(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: SearchMoversQuery,
) {
  const query = SearchMoversQuery.parse(input)
  const { by, direction, minimum = 1, locale = 'en' } = query
  const window = windowOf(query)
  return moduleQuery(feature, db, actor, site, SearchMovers, async (tx, s) => {
    const stored = await storedReport(tx, s, query.last)
    if (stored.answer) return stored.answer
    const { report, source } = stored
    const about = stored.about(by)
    const rows = report.groups[by]
    if (!rows || !about.compare) return { missing: 'not_delivered' as const, source }
    const overlap = overlappingQueries(report)
    const sign = direction === 'winners' ? 1 : -1
    const gone = report.gone?.[by]
    const zero = { clicks: 0, impressions: 0, position: null }
    const candidates = gone
      ? [
          ...rows.map((row) => ({ ...row, previous: row.previous ?? zero })),
          ...gone.map(({ name, ...previous }) => ({ name, ...zero, previous })),
        ]
      : rows
    const moved = candidates
      .flatMap((row) => {
        const difference = row.previous ? row.clicks - row.previous.clicks : 0
        return difference * sign >= minimum ? [{ row, difference }] : []
      })
      .sort((a, b) => sign * (b.difference - a.difference) || b.row.impressions - a.row.impressions)
    const { items, ...page } = portion(window, moved)
    return {
      ...page,
      items: items.map(({ row, difference }) => ({
        query: by === 'query' ? row.name : null,
        page: by === 'page' ? row.name : null,
        ...compared(row, row.previous),
        shared: by === 'query' && overlap.has(row.name),
        difference,
      })),
      ...about,
      limited: !gone,
      difference: moved.reduce((sum, row) => sum + row.difference, 0),
      advice: searchAdvice(direction === 'winners' ? 'growth' : 'decline', locale),
    }
  })
}

// Queries with room to grow: seen near the first page, seen there without clicks, or shown
// with several pages at once. A query counts for its first matching reason.
export function searchCases(report: GoogleReport, minImpressions = 1) {
  const overlap = overlappingQueries(report)
  const pairs = new Map<string, Pair[]>()
  for (const pair of report.queryPages ?? []) {
    const list = pairs.get(pair.name)
    if (list) list.push(pair)
    else pairs.set(pair.name, [pair])
  }
  const found = (report.groups.query ?? []).flatMap((row: SearchResult) => {
    if (row.impressions < minImpressions) return []
    const shared = row.impressions > 0 && overlap.has(row.name)
    const now = figures(row)
    return opportunityKinds.flatMap((kind) =>
      inFocus(now, row.previous, kind, shared) ? [{ kind, row, shared }] : [],
    )
  })
  return {
    found: found.sort((a, b) => b.row.impressions - a.row.impressions),
    pages: (query: string) =>
      (pairs.get(query) ?? [])
        .filter((pair) => pair.impressions > 0)
        .sort((a, b) => b.impressions - a.impressions)
        .slice(0, 10)
        .map(({ page, clicks, impressions }) => ({ page, clicks, impressions })),
  }
}
export function searchOpportunities(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: SearchOpportunityQuery,
) {
  const query = SearchOpportunityQuery.parse(input)
  const { kind, locale = 'en' } = query
  const window = windowOf(query)
  return moduleQuery(feature, db, actor, site, SearchOpportunities, async (tx, s) => {
    const stored = await storedReport(tx, s, query.last)
    if (stored.answer) return stored.answer
    const { report, source } = stored
    if (!report.groups.query) return { missing: 'not_delivered' as const, source }
    const about = stored.about('query')
    const { found, pages } = searchCases(report, query.minImpressions)
    const { items, ...page } = portion(window, kind ? found.filter((row) => row.kind === kind) : found)
    return {
      ...page,
      items: items.map(({ row, shared, ...entry }) => {
        const shown = pages(row.name)
        return {
          kind: entry.kind,
          query: row.name,
          page: shown[0]?.page ?? null,
          ...compared(row, about.compare && row.previous),
          shared,
          pages: shown,
          advice: searchAdvice(entry.kind, locale),
        }
      }),
      ...about,
      kinds: Object.fromEntries(
        opportunityKinds.map((name) => [name, found.filter((row) => row.kind === name).length]),
      ) as Record<(typeof opportunityKinds)[number], number>,
    }
  })
}

export function searchSitemaps(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery(feature, db, actor, site, SearchSitemaps, async (tx, s) => {
    const stored = await storedReport(tx, s)
    if (stored.answer) return stored.answer
    const { report, source, readAt } = stored
    if (!report.sitemaps) return { missing: 'not_delivered' as const, source }
    return { source, readAt, items: report.sitemaps }
  })
}

// One page of the website, found by its address with or without the slash at the end.
export function pathsOf(url: string, domain: string) {
  const place = placeOf(url, domain)
  if (!place || place.host) throw new Fault('not_found')
  return place.paths
}
export async function indexOf(tx: Tx, s: Scope, url: string) {
  const paths = pathsOf(url, s.domain)
  const found = await measuredReports.report(tx, s, feature)
  if (!found) return unconnected
  const { source } = found
  const saved = (await google.inspections(tx, s, source.id)) ?? []
  for (const path of paths) {
    const page = await measuredReports.indexPage(tx, s, source.id, path)
    const watch = page ? await indexMonitor.page(tx, s, { source: source.id, page }) : null
    const inspection = saved.find((row) => new URL(row.url).pathname === path) ?? null
    if (watch || inspection) return { source, path, watch, inspection }
  }
  return { missing: 'not_measured' as const, source }
}
export function searchIndexPage(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: IndexPageAddress,
) {
  const { url } = IndexPageAddress.parse(input)
  return moduleQuery(feature, db, actor, site, IndexedPage, (tx, s) => indexOf(tx, s, url))
}

// Without the slash at the end, so an address finds its page in either form.
export function pathKey(path: string) {
  const [name = '', ...query] = path.split('?')
  return [name.replace(/\/$/, ''), ...query].join('?')
}
export function searchByPage(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery(feature, db, actor, site, SearchByPage, async (tx, s) => {
    const stored = await storedReport(tx, s)
    if (stored.answer) return stored.answer
    const { report, source } = stored
    if (!report.groups.page) return { missing: 'not_delivered' as const, source }
    const about = stored.about('page')
    const pages = new Map<string, Extract<SearchByPage, { pages: unknown }>['pages'][number]>()
    for (const { name, clicks, impressions, previous } of report.groups.page) {
      const place = placeOf(name, s.domain)
      const [path] = place && !place.host ? place.paths : []
      if (path === undefined) continue
      const before = about.compare && previous ? previous.clicks : null
      const known = pages.get(pathKey(path))
      if (!known) pages.set(pathKey(path), { path, clicks, impressions, clicksBefore: before })
      else {
        known.clicks += clicks
        known.impressions += impressions
        if (before !== null) known.clicksBefore = (known.clicksBefore ?? 0) + before
      }
    }
    return { ...about, pages: [...pages.values()] }
  })
}

// What one page earns in search and with which queries, for the page record.
export async function searchOfPage(tx: Tx, s: Scope, url: string) {
  const paths = pathsOf(url, s.domain)
  const stored = await storedReport(tx, s)
  if (stored.answer) return stored.answer
  const { report, source } = stored
  // Search Console lists full addresses, also of other hosts in the same property.
  const own = (address: string) => {
    const place = placeOf(address, s.domain)
    return !!place && !place.host && place.paths.some((path) => paths.includes(path))
  }
  const about = stored.about('page')
  const rows = (report.groups.page ?? []).filter((row) => own(row.name))
  const [first] = rows
  if (!first)
    return { missing: about.limited ? ('not_delivered' as const) : ('not_measured' as const), source }
  const queries = (report.queryPages ?? [])
    .filter((row) => own(row.page))
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
  // Google counts variants of one address apart. Their clicks and impressions add up.
  const now = searchSummary(rows)
  const before = rows.length === 1 && about.compare && first.previous ? figures(first.previous) : null
  return {
    source,
    period: about.period,
    searchAi: searchAiPage(report.searchAi, own),
    ...now,
    before,
    change: before && changes(now, before),
    queries: {
      total: queries.length,
      items: queries.slice(0, 50).map((row) => ({ query: row.name, ...figures(row) })),
    },
  }
}
