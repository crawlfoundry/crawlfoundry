import type { PageInsight } from './audit-insights.ts'
import {
  ruleCategory,
  ruleLevel,
  type Observations,
  type Rule,
  type StructuredType,
  type TechnicalFacts,
} from './evidence.ts'
import type { KeywordRow } from './keywords.ts'
import type { GoogleReport } from './monitoring.ts'
import {
  lossWindow,
  positionChange,
  seasonalQuery,
  observedPages,
  queryPageGroups,
  searchCoverage,
  searchLoss,
  type QueryPage,
} from './search-comparison.ts'

import { firstIssue, searchPages, sitePath } from './content-pages.ts'
import { minimumWords, readingChecks, words } from './content-text.ts'

// What the assessment of a page reads. A page of the app and the slim row of
// the server (content_work.sql) both fit.
type Readable = Pick<
  NonNullable<Observations['content']>,
  'words' | 'sentences' | 'paragraphs' | 'subheadings' | 'paragraphWords'
>
export type ReadPage = Pick<PageInsight, 'urlId' | 'path' | 'status' | 'incoming' | 'issues'> & {
  facts:
    | (Pick<Observations, 'titles' | 'title' | 'heading' | 'noindex' | 'canonicals'> & {
        content?: Readable | undefined
        structured?: { types: readonly StructuredType[] } | undefined
        technical?: Pick<TechnicalFacts, 'canonical'> | undefined
      })
    | null
  graph: { depth: number | null; sources: number } | null
}

export type QueryMatch = {
  query: QueryPage
  others: string[]
  pairs: ReadonlyMap<string, QueryPage | null>
}

// A second result for a query is evidence of overlap, not of lost rankings.
function pageQueries(report: GoogleReport, pathFor: (name: string) => string | undefined) {
  const pages = new Map<string, QueryMatch[]>()
  for (const group of queryPageGroups(report, pathFor).values()) {
    const observed = observedPages(group)
    for (const [path, query] of group) {
      if (!query) continue
      const matches = pages.get(path) ?? []
      matches.push({
        query,
        pairs: group,
        others: query.impressions ? observed.filter((p) => p !== path) : [],
      })
      pages.set(path, matches)
    }
  }
  for (const matches of pages.values())
    matches.sort((a, b) => b.query.clicks - a.query.clicks || b.query.impressions - a.query.impressions)
  return pages
}

export function sharedQuery({ query, others, pairs }: QueryMatch) {
  return (
    query.impressions >= 10 &&
    others.some((path) => {
      const other = pairs.get(path)
      return other && other.impressions >= 10 && other.impressions * 5 >= query.impressions
    })
  )
}

export function searchIndex(
  report: GoogleReport | null,
  domain: string,
  stale: boolean,
  origin?: string | null,
) {
  const pages = report && searchPages(report, domain, origin)
  const queries =
    report &&
    pageQueries(report, (name) => {
      const path = sitePath(name, domain, origin)
      return path && pages?.get(path) !== null ? path : undefined
    })
  const period = report && !stale ? lossWindow(report) : 'coverage'
  const comparable = !!report && (period === 'matched' || period === 'year')
  const comparePages = comparable && searchCoverage(report, 'page')
  const comparePairs = comparable && searchCoverage(report, 'queryPage')
  const values = (path: string) => {
    const row = pages?.get(path)
    const previous = comparePages ? row?.previous : undefined
    const matches = queries?.get(path) ?? []
    const measured = !!row && !!previous && Math.min(row.impressions, previous.impressions) >= 30
    const shift = comparePairs && measured ? positionChange(matches) : null
    const declining = measured && row.clicks < previous.clicks
    const losingPosition = measured && row.clicks <= previous.clicks && shift !== null && shift >= 1
    const seasonal =
      period === 'season' ||
      (period !== 'year' && matches.some(({ query }) => seasonalQuery(query.name)))
    const overlap =
      comparePairs &&
      measured &&
      !seasonal &&
      row.clicks <= previous.clicks &&
      matches.find(
        (match) =>
          sharedQuery(match) &&
          match.query.previous &&
          match.query.clicks <= match.query.previous.clicks &&
          searchLoss(match.query, match.query.previous).lost &&
          match.others.some((other) => {
            const rival = match.pairs.get(other)
            const page = pages?.get(other)
            return (
              rival &&
              page &&
              page.clicks >= row.clicks &&
              page.impressions > row.impressions &&
              rival.clicks >= match.query.clicks &&
              rival.impressions > match.query.impressions
            )
          }),
      )
    return {
      row,
      previous,
      matches: overlap ? [overlap, ...matches.filter((match) => match !== overlap)] : matches,
      overlap,
      stale,
      seasonal,
      declining: !seasonal && declining,
      losingPosition: !seasonal && losingPosition,
    }
  }
  // A URL may only appear in the query/page breakdown. Keep its page total
  // unknown, and keep the original rows for server-side evidence selection.
  const landings = () => {
    const paths = new Set([...(pages?.keys() ?? []), ...(queries?.keys() ?? [])])
    return [...paths]
      .filter((path) => pages?.get(path) !== null)
      .map((path) => ({
        path,
        ...values(path),
      }))
  }
  return { values, landings }
}
export function searchReadings(...args: Parameters<typeof searchIndex>) {
  return searchIndex(...args).values
}
export type PageSearch = ReturnType<ReturnType<typeof searchReadings>>

const kinds = [
  ['Article', 'ctArticle'],
  ['BlogPosting', 'ctArticle'],
  ['NewsArticle', 'ctArticle'],
  ['Product', 'ctProduct'],
  ['ProductGroup', 'ctProduct'],
  ['CollectionPage', 'ctCategory'],
  ['Service', 'ctService'],
  ['FAQPage', 'ctFAQ'],
  ['HowTo', 'ctGuide'],
  ['ContactPage', 'ctContact'],
  ['AboutPage', 'ctAbout'],
  ['SoftwareApplication', 'ctTool'],
] as const satisfies readonly (readonly [StructuredType, string])[]

export function contentKind(page: ReadPage) {
  if (page.status !== null && page.status >= 400) return 'ctURL'
  if (page.path === '/') return 'ctHome'
  const types = page.facts?.structured?.types
  return kinds.find(([type]) => types?.includes(type))?.[1] ?? 'ctPage'
}

export function structureChecks(data: Readable | undefined) {
  if (!data || data.words < minimumWords) return []
  const checks = []
  for (const check of readingChecks(data.words, data.sentences, data.paragraphs, data.paragraphWords)) {
    if (check.value !== null && check.pass !== null)
      checks.push({ ...check, pass: check.pass, value: check.value })
  }
  if (data.words > 400)
    checks.push({
      label: 'ctSubheadings',
      value: data.subheadings,
      pass: data.subheadings > 0,
      fix: 'ctHeadings',
    } as const)
  return checks
}

// Imprint, privacy and terms are written for lawyers, not for search.
export const legalPath =
  /\/(impressum|imprint|legal(-notice)?|datenschutz[\w-]*|privacy([-_]policy)?|agb|terms[\w-]*|widerruf[\w-]*)(\.\w+)?\/?$/i
// Every week moves a little. Work begins where a fifth of the clicks or a whole position is gone.
export function searchDrop({ row, previous, declining, losingPosition }: PageSearch) {
  const clicks = declining && row && previous ? previous.clicks - row.clicks : 0
  return {
    clicks: clicks >= 5 && clicks >= (previous?.clicks ?? 0) / 5,
    position: losingPosition,
  }
}
// The server and the certificate are no matter of the content. The audit lists them.
const forContent = (rule: Rule) =>
  ruleLevel(rule) !== 'info' && !['reach', 'security'].includes(ruleCategory(rule))

export function recommendation(page: ReadPage, search: PageSearch) {
  if (page.status === 410 && page.incoming > 0) return { action: 'ctRemove', reason: 'ctGone' } as const
  if (page.status === 404 && !search.stale && (search.row?.clicks ?? 0) > 0)
    return { action: 'ctRedirect', reason: 'ctMissingTarget' } as const
  // There is no text to refresh on a page that does not open.
  if ((page.status === 404 || page.status === 410) && page.issues.includes('http_error'))
    return { action: 'ctRedirect', reason: 'http_error' } as const
  if (legalPath.test(page.path)) return { action: 'ctLeave', reason: 'ctNoChanges' } as const
  // Notices are hints in the audit. Only errors and warnings make a refresh the next step.
  const issue = firstIssue(page.issues.filter(forContent))
  if (issue) return { action: 'ctRefresh', reason: issue } as const
  const drop = searchDrop(search)
  if (search.overlap && (drop.clicks || drop.position))
    return { action: 'ctMerge', reason: 'ctOverlapReview' } as const
  if (drop.clicks) return { action: 'ctRefresh', reason: 'ctCompareHint' } as const
  if (drop.position) return { action: 'ctRefresh', reason: 'ctPositionDown' } as const
  if (search.seasonal && search.row && searchLoss(search.row, search.row.previous).lost)
    return { action: 'ctLeave', reason: 'ctSeason' } as const
  const next = structureChecks(page.facts?.content).find((check) => !check.pass)
  if (next) return { action: 'ctRefresh', reason: next.fix } as const
  if (page.graph && page.graph.depth === null && page.graph.sources === 0)
    return { action: 'ctRefresh', reason: 'ctIsolated' } as const
  return { action: 'ctLeave', reason: 'ctNoChanges' } as const
}

export function previousRank(
  { position, previous }: Pick<KeywordRow, 'position' | 'previous'>,
  since = 0,
) {
  return previous &&
    position &&
    previous.url &&
    position.url &&
    new URL(previous.url).href === new URL(position.url).href &&
    previous.source === position.source &&
    previous.organic !== null &&
    position.organic !== null &&
    Math.min(previous.depth, position.depth) >= Math.max(previous.organic, position.organic) &&
    previous.observedAt >= since &&
    previous.observedAt < position.observedAt
    ? previous.organic
    : null
}

// Suggestions use only literal terms already present in observed titles and paths.
export const stop = new Set([
  'und',
  'mit',
  'für',
  'von',
  'die',
  'der',
  'das',
  'den',
  'des',
  'ein',
  'eine',
  'auf',
  'the',
  'for',
  'and',
  'with',
  'from',
  'www',
  'html',
  'index',
])
// A planned address is what somebody wrote, also with a broken escape.
export function readablePath(path: string) {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}
// Read once per page, because every page is compared with all the others.
const topics = new WeakMap<ReadPage, Set<string>>()
function topicWords(page: ReadPage) {
  const known = topics.get(page)
  if (known) return known
  const found = new Set(
    words([page.facts?.title, readablePath(page.path)].join(' ')).filter(
      (w) => w.length > 2 && !stop.has(w) && /\p{L}/u.test(w),
    ),
  )
  topics.set(page, found)
  return found
}

// Nobody should link to a page that is broken, hidden or points elsewhere.
export function linkable({ facts, status }: ReadPage) {
  return (
    !!facts &&
    !facts.noindex &&
    facts.canonicals <= 1 &&
    (!facts.technical || ['none', 'self'].includes(facts.technical.canonical)) &&
    (status === null || (status >= 200 && status < 300))
  )
}
// The page title becomes the anchor, so there has to be exactly one.
export const linkTitle = (page: ReadPage) =>
  linkable(page) && page.facts?.titles === 1 ? page.facts.title : null

export function linkTargets<P extends ReadPage>(
  page: P,
  pages: P[],
  linked: Set<string>,
  incoming = false,
) {
  const targetTitle = incoming ? linkTitle(page) : undefined
  if (incoming && !targetTitle) return []
  const source = topicWords(page)
  const common = new Set(source)
  for (const candidate of pages) {
    const tokens = topicWords(candidate)
    for (const term of common) if (!tokens.has(term)) common.delete(term)
  }
  return pages
    .flatMap((candidate) => {
      const title = linkTitle(candidate)
      if (!title || candidate.urlId === page.urlId || linked.has(candidate.urlId)) return []
      if (incoming && candidate.path !== '/' && !candidate.incoming) return []
      const shared = [...topicWords(candidate)].filter((term) => source.has(term) && !common.has(term))
      return shared.length ? [{ candidate, anchor: targetTitle ?? title, shared }] : []
    })
    .sort(
      (a, b) => b.shared.length - a.shared.length || a.candidate.path.localeCompare(b.candidate.path),
    )
    .slice(0, 5)
}

// Only the present query/page pairs have prior readings. The result describes
// these pages, never the entire property or pages seen only in the prior period.
export function queryShare(report: GoogleReport, match: QueryMatch, compare: boolean) {
  const rows = [...match.pairs].flatMap(([path, row]) => (row?.impressions ? [{ path, row }] : []))
  function summarize(period: 'current' | 'previous') {
    let total = 0
    let maximum = 0
    let leader: string | null = null
    for (const { path, row } of rows) {
      const impressions = (period === 'current' ? row : row.previous)?.impressions
      if (impressions === undefined) return null
      total += impressions
      if (impressions === maximum) leader = null
      if (impressions > maximum) {
        leader = path
        maximum = impressions
      }
    }
    return total ? { total, leader } : null
  }
  const current = summarize('current')
  if (!current || rows.length < 2) return null
  const paired =
    compare &&
    report.previous &&
    (!report.partial || report.totals === 'direct') &&
    !report.limited?.includes('queryPage') &&
    !report.unavailable?.includes('queryPage') &&
    !report.limited?.includes('previous') &&
    rows.length === report.queryPages?.filter((row) => row.name === match.query.name).length
  const previous = paired ? summarize('previous') : null
  return {
    current,
    previous,
    changed: !!current.leader && !!previous?.leader && current.leader !== previous.leader,
  }
}
