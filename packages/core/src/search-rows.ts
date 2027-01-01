import {
  positionBand,
  SearchRowPage,
  searchSummary,
  type SearchRowBandCounts,
  type SearchRowItem,
  type SearchRowQuery,
} from '@crawlfoundry/contracts/analytics'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  overlappingQueries,
  searchComparison,
  searchCoverage,
} from '@crawlfoundry/contracts/content-signals'
import { change, inFocus } from '@crawlfoundry/contracts/measures'
import type { GoogleReport, SearchResult } from '@crawlfoundry/contracts/monitoring'
import { besideSide, type Beside } from './search-beside.ts'

// Queries and pages out of one stored Search Console report, filtered, sorted and paged.
const zeroCounts = (): SearchRowBandCounts => ({
  all: 0,
  top: 0,
  first: 0,
  second: 0,
  beyond: 0,
  unranked: 0,
})

export function emptySearchRowPage(site: WorkspaceId, query: SearchRowQuery): SearchRowPage {
  return {
    workspaceId: site,
    source: 'none',
    fetchedAt: null,
    period: null,
    previousPeriod: null,
    dimension: query.dimension,
    page: query.page ?? 1,
    pageSize: query.pageSize ?? 50,
    total: 0,
    unfilteredTotal: 0,
    counts: zeroCounts(),
    hasComparison: false,
    ...(query.compare === 'year' && { comparisonReason: 'no_comparison' as const, availableFrom: null }),
    hasOverlap: false,
    limited: false,
    unavailable: false,
    availableDimensions: ['query', 'page', 'queryPage'],
    items: [],
  }
}

// A row only Bing names. Search Console leaves such rows out instead of counting zero.
const nothing: Omit<SearchResult, 'name'> & { page?: string } = {
  ...{ clicks: 0, impressions: 0, position: null, previous: null },
}
function measured(
  row: SearchResult & { page?: string },
  name: string,
  dimension: SearchRowQuery['dimension'],
  compared: boolean,
): SearchRowItem {
  const { clicks, impressions, ctr, position } = searchSummary([row])
  const previous = compared && row.previous ? row.previous : null
  const page = dimension === 'page' ? row.name : row.page
  return {
    id: dimension === 'queryPage' ? JSON.stringify([row.name, row.page]) : row.name,
    ...{ name, clicks, impressions, ctr, position, previous },
    ...(dimension === 'page' ? {} : { query: row.name }),
    ...(page !== undefined ? { page } : {}),
    clicksChange: previous ? change('clicks', clicks, previous.clicks) : null,
    impressionsChange: previous ? change('impressions', impressions, previous.impressions) : null,
    positionChange:
      previous && position !== null && previous.position !== null ? previous.position - position : null,
  }
}
function ordered(rows: SearchRowItem[], query: SearchRowQuery, withBing: boolean) {
  const { sort = 'clicks', direction = 'desc' } = query
  function value(row: SearchRowItem) {
    const { bing } = row
    const place = bing?.position ?? null
    if (sort === 'bingClicks') return bing?.clicks
    if (sort === 'bingClicksChange') return bing?.clicksChange
    if (sort === 'bingPosition') return place
    if (sort === 'gap') return row.position === null || place === null ? null : row.position - place
    return sort === 'clicks' && withBing && !row.impressions ? null : row[sort]
  }
  return rows.toSorted((a, b) => {
    const [x, y] = [value(a), value(b)]
    // Missing values sort last in both directions. All ties use the same fallback.
    if (x == null || y == null) {
      if (x != null || y != null) return Number(x == null) - Number(y == null)
    } else {
      const cmp =
        typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : Number(x) - Number(y)
      if (cmp !== 0) return direction === 'desc' ? -cmp : cmp
    }
    return (
      b.clicks - a.clicks ||
      b.impressions - a.impressions ||
      (a.query ?? a.name).localeCompare(b.query ?? b.name) ||
      (a.page ?? '').localeCompare(b.page ?? '')
    )
  })
}

function firstDay(report: GoogleReport) {
  const first = report.previous ?? report.current
  return first.availableFrom ?? first.period.from
}

export function paginateSnapshot(
  site: WorkspaceId,
  report: GoogleReport,
  fetchedAt: number | null,
  query: SearchRowQuery,
  bing?: Beside,
): SearchRowPage {
  const dim = query.dimension
  const queryDimension = dim === 'query' || dim === 'queryPage'
  // A snapshot can still show current rows, but never a previous year's changes.
  const hasComparison =
    query.compare !== 'year' && searchComparison(report) && searchCoverage(report, dim)
  const overlap = overlappingQueries(report)
  const unavailableDims = new Set(report.unavailable ?? [])
  const limitedDims = new Set(report.limited ?? [])
  const reported: readonly (SearchResult & { page?: string })[] =
    dim === 'queryPage' ? (report.queryPages ?? []) : (report.groups[dim] ?? [])
  const rawList = bing ? [...reported, ...bing.only.map(({ name }) => ({ name, ...nothing }))] : reported
  const sides = { all: 0, bing: 0, google: 0, only: 0 }
  const needle = query.search?.trim().toLowerCase() ?? ''
  const focus = query.focus ?? 'all'
  const bandFilter = query.band ?? 'all'
  const pageNum = query.page ?? 1
  const pageSize = query.pageSize ?? 50
  const counts = zeroCounts()
  const filtered: SearchRowItem[] = []

  function label(row: SearchResult & { page?: string }) {
    const pairPage = row.page
    if (dim === 'queryPage' && query.pivot) {
      const target = query.pivot.field === 'query' ? row.name : pairPage
      if (target !== query.pivot.value) return undefined
    }
    const displayName =
      dim === 'queryPage' && query.pivot?.field === 'query' && pairPage ? pairPage : row.name
    if (needle) {
      const matched =
        dim === 'queryPage' && !query.pivot
          ? row.name.toLowerCase().includes(needle) ||
            (pairPage?.toLowerCase().includes(needle) ?? false)
          : displayName.toLowerCase().includes(needle)
      if (!matched) return undefined
    }
    return displayName
  }

  for (const row of rawList) {
    const displayName = label(row)
    if (displayName === undefined) continue
    const isOverlap = queryDimension && row.impressions > 0 && overlap.has(row.name)
    const item = measured(row, displayName, dim, hasComparison)
    if (!inFocus(item, item.previous, focus, isOverlap)) continue
    const band = positionBand(item.position)
    const beside = bing?.of.get(row.name) ?? null
    const side = besideSide(item.position, item.impressions, beside)
    const inBand = bandFilter === 'all' || bandFilter === band
    const inSide = !query.beside || query.beside === 'all' || query.beside === side
    if (inSide) {
      counts[band]++
      counts.all++
    }
    if (inBand) {
      sides.all++
      if (side) sides[side]++
    }
    if (!inBand || !inSide) continue
    filtered.push({
      ...item,
      ...(isOverlap ? { overlap: true } : {}),
      ...(bing ? { bing: beside } : {}),
    })
  }

  const sorted = ordered(filtered, query, !!bing)
  const offset = (pageNum - 1) * pageSize
  return SearchRowPage.parse({
    workspaceId: site,
    source: 'snapshot',
    fetchedAt,
    period: report.current.period,
    previousPeriod: hasComparison && report.previous ? report.previous.period : null,
    dimension: dim,
    page: pageNum,
    pageSize,
    total: counts[bandFilter],
    unfilteredTotal: rawList.length,
    counts,
    hasComparison,
    ...(query.compare === 'year' && {
      comparisonReason: 'no_comparison' as const,
      availableFrom: firstDay(report),
    }),
    hasOverlap: queryDimension && overlap.size > 0,
    limited: limitedDims.has(dim),
    unavailable: unavailableDims.has(dim),
    availableDimensions: (['query', 'page', 'queryPage'] as const).filter(
      (d) =>
        !unavailableDims.has(d) &&
        (d === 'queryPage' ? report.queryPages !== undefined : report.groups[d] !== undefined),
    ),
    ...(bing ? { beside: { period: bing.period, counts: sides } } : {}),
    items: sorted.slice(offset, offset + pageSize),
  })
}
