import {
  indexCheckLimit,
  IndexFilter,
  IndexSort,
  type IndexStatus,
  IndexStatusFilter,
  type IndexMove,
  type IndexPage,
  type IndexPageQuery,
  type IndexWatch,
} from '@crawlfoundry/contracts/index-monitor'
import { publicInspectionPage } from '@crawlfoundry/contracts/google'
import type { Connection } from '@crawlfoundry/contracts/sources'
import type { Search } from './context.ts'
import { auditedInspectionUrl } from './google-index-data.ts'

// Rows of the legend. The two rare ones appear only when a page has them.
const order = [
  'indexed',
  'crawled',
  'discovered',
  'canonical',
  'noindex',
  'redirect',
  'unknown',
  'missing',
  'robots',
  'fetch',
  'soft404',
  'other',
] as const satisfies readonly IndexStatus[]
const rare: readonly IndexStatus[] = ['soft404', 'other']

type Counts = IndexWatch['statuses']
export const countOf = (rows: Counts, status: IndexStatus) =>
  rows.find((row) => row.status === status)?.count ?? 0

// Pages of one list that match the status filter.
export function matching(rows: Counts, status: IndexStatusFilter | undefined) {
  if (status === 'unchecked') return 0
  return rows.reduce(
    (sum, row) =>
      !status || status === row.status || (status === 'excluded' && row.status !== 'indexed')
        ? sum + row.count
        : sum,
    0,
  )
}

export function legend(watch: IndexWatch, move: IndexMove | undefined) {
  return order
    .map((status) => {
      const all = countOf(watch.statuses, status)
      return { status, all, count: move ? countOf(watch.moves[move], status) : all }
    })
    .filter((row) => row.all > 0 || !rare.includes(row.status))
}

// The parts of the bar that a status filter covers. Undefined: no filter.
export function covered(status: IndexStatusFilter | undefined): readonly IndexStatus[] | undefined {
  if (!status) return undefined
  if (status === 'unchecked') return []
  return status === 'excluded' ? order.filter((id) => id !== 'indexed') : [status]
}

// The filter stands in the address, so Back and a shared link show the same pages.
export function readFilter(search: Search): IndexFilter {
  const status = IndexStatusFilter.safeParse(search.status).data
  const text = IndexFilter.shape.text.safeParse(search.ixText).data
  return {
    ...(status && { status }),
    ...(search.ixMove && { move: search.ixMove }),
    ...(search.ixAge && { age: search.ixAge }),
    ...(text && { text }),
  }
}

export function pageQuery(source: string, search: Search): IndexPageQuery {
  const filter = readFilter(search)
  const named = IndexSort.safeParse(search.ixSort?.replace('-', '')).data
  // "Since" exists for changes only.
  const sort = named && (named !== 'since' || filter.move) ? named : undefined
  return {
    source,
    filter,
    sort: sort ?? 'clicks',
    descending: sort ? search.ixSort?.startsWith('-') === true : true,
    page: Math.min(search.page ?? 1, 5000),
    size: Number(search.ixSize ?? 25),
  }
}

export type CheckInput =
  { urls: string[]; issue?: undefined } | { urls: string[]; issue: 'invalid' | 'many' }
// One address or path per line. A repeated line counts once.
export function checkInput(
  text: string,
  site: { domain: string; origin: string | null },
  source: Pick<Connection, 'target'>,
): CheckInput {
  const urls = new Set<string>()
  let invalid = false
  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim()
    if (!raw) continue
    const url = raw.startsWith('/')
      ? auditedInspectionUrl(raw, site, source)
      : publicInspectionPage(raw, site.domain, source.target)
    if (url) urls.add(url)
    else invalid = true
  }
  const list = [...urls]
  if (list.length > indexCheckLimit) return { urls: list, issue: 'many' }
  return invalid ? { urls: list, issue: 'invalid' } : { urls: list }
}

export const consoleUrl = (target: string, url: string) =>
  'https://search.google.com/search-console/inspect?' +
  new URLSearchParams({ resource_id: target, id: url }).toString()

export const isPending = (row: IndexPage) => row.move?.kind === 'pending'
