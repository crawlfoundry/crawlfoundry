import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { ruleLevel, type Observations, type StructuredType } from '@crawlfoundry/contracts/evidence'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import {
  comparableClicks,
  firstIssue,
  minimumWords,
  readingChecks,
  searchPages,
  sitePath,
  words,
} from './content-data.ts'

type Pair = NonNullable<GoogleReport['queryPages']>[number]
export type QueryMatch = {
  query: Pair
  others: string[]
  pairs: ReadonlyMap<string, Pair | null>
}

// A second result for a query is evidence of overlap, not of lost rankings.
function pageQueries(report: GoogleReport, pathFor: (name: string) => string | undefined) {
  const groups = new Map<string, Map<string, Pair | null>>()
  for (const row of report.queryPages ?? []) {
    const path = pathFor(row.page)
    if (!path) continue
    const group = groups.get(row.name) ?? new Map<string, Pair | null>()
    group.set(path, group.has(path) ? null : row)
    groups.set(row.name, group)
  }
  const pages = new Map<string, QueryMatch[]>()
  for (const group of groups.values()) {
    const observed = [...group.keys()].filter((path) => group.get(path)?.impressions)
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
  const comparable = !stale && !!report && comparableClicks(report)
  const values = (path: string) => {
    const row = pages?.get(path)
    const previous = comparable ? row?.previous : undefined
    const matches = queries?.get(path) ?? []
    const overlap =
      comparable &&
      matches.find(
        ({ query, others }) =>
          others.length > 0 &&
          query.previous &&
          (query.clicks < query.previous.clicks ||
            (query.position !== null &&
              query.previous.position !== null &&
              query.position > query.previous.position)),
      )
    return {
      row,
      previous,
      matches: overlap ? [overlap, ...matches.filter((match) => match !== overlap)] : matches,
      overlap,
      stale,
      declining: !!(row && previous && row.clicks < previous.clicks),
      losingPosition:
        row?.position != null && previous?.position != null && row.position > previous.position,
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

export function contentKind(page: PageInsight) {
  if (page.status !== null && page.status >= 400) return 'ctURL'
  if (page.path === '/') return 'ctHome'
  const types = page.facts?.structured?.types
  return kinds.find(([type]) => types?.includes(type))?.[1] ?? 'ctPage'
}

export function structureChecks(data: Observations['content']) {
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

export function recommendation(page: PageInsight, search: PageSearch) {
  if (page.status === 410 && page.incoming > 0) return { action: 'ctRemove', reason: 'ctGone' } as const
  if (page.status === 404 && !search.stale && (search.row?.clicks ?? 0) > 0)
    return { action: 'ctRedirect', reason: 'ctMissingTarget' } as const
  // Notices are hints in the audit. Only errors and warnings make a refresh the next step.
  const issue = firstIssue(page.issues.filter((rule) => ruleLevel(rule) !== 'info'))
  if (issue) return { action: 'ctRefresh', reason: issue } as const
  if (search.overlap && (search.declining || search.losingPosition))
    return { action: 'ctMerge', reason: 'ctOverlapReview' } as const
  if (search.declining) return { action: 'ctRefresh', reason: 'ctCompareHint' } as const
  if (search.losingPosition) return { action: 'ctRefresh', reason: 'ctPositionDown' } as const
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
    previous.depth === position.depth &&
    previous.observedAt >= since &&
    previous.observedAt < position.observedAt
    ? previous.organic
    : null
}

// Suggestions use only literal terms already present in observed titles and paths.
const stop = new Set([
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
function topicWords(page: PageInsight) {
  return new Set(
    words([page.facts?.title, decodeURIComponent(page.path)].join(' ')).filter(
      (w) => w.length > 2 && !stop.has(w) && /\p{L}/u.test(w),
    ),
  )
}

// The page title becomes the anchor, so only a clean, indexable 2xx page qualifies.
export function linkTitle(page: PageInsight) {
  const facts = page.facts
  if (
    facts?.titles === 1 &&
    !facts.noindex &&
    facts.canonicals <= 1 &&
    (!facts.technical || ['none', 'self'].includes(facts.technical.canonical)) &&
    (page.status === null || (page.status >= 200 && page.status < 300))
  )
    return facts.title
  return null
}

export function linkTargets(
  page: PageInsight,
  pages: PageInsight[],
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
