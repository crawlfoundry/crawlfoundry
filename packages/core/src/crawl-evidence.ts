import {
  CrawlData,
  runLinkLimit,
  type Edge,
  type PageRecord,
  type SitemapAudit,
} from '@crawlfoundry/contracts/evidence'
import { ProofPath } from '@crawlfoundry/contracts/fetch'
import { splitKey } from '@crawlfoundry/contracts/site-hosts'
import { applyPageRelations, type PageSignals, type Redirect } from './page-relations.ts'
import { type analyze, check, ruleVersion } from './rules.ts'

export const normalization = 1

export type Link = ReturnType<typeof analyze>['links'][number] & { from: number }

// Each new page can contribute at most 1,000 observations. On overflow,
// let smaller pages keep their evidence and split the rest across larger ones.
export function balanceLinks(rows: Link[][]) {
  const ordered = rows.toSorted((a, b) => a.length - b.length)
  let remaining = runLinkLimit
  for (const [index, row] of ordered.entries()) {
    const share = Math.floor(remaining / (ordered.length - index))
    if (row.length > share) {
      // Preserve a destination before a second placement and an identical link last.
      const targets = new Set<string>()
      const placements = new Set<string>()
      const primary: Link[] = [],
        other: Link[] = [],
        repeats: Link[] = []
      for (const link of row) {
        const key = link.placement + ':' + link.path
        if (!targets.has(link.path)) primary.push(link)
        else if (!placements.has(key)) other.push(link)
        else repeats.push(link)
        targets.add(link.path)
        placements.add(key)
      }
      row.splice(0, row.length, ...primary.concat(other, repeats).slice(0, share))
    }
    remaining -= row.length
  }
}
// Rule set 10. What finalize derives from the sitemaps beyond membership.
export type SitemapState = {
  // Read completely with at least one entry, so a missing page is conclusive.
  complete: boolean
  files: number
  filePaths: readonly string[]
  // Every path robots.txt refused and every path that failed after its retries.
  blocked: ReadonlySet<string>
  failed: ReadonlySet<string>
}

export function finalize(
  pages: PageRecord[],
  edges: readonly Link[][],
  visited: ReadonlyMap<string, number>,
  signals: ReadonlyMap<string, PageSignals>,
  redirects: ReadonlyMap<string, readonly Redirect[]>,
  resolve: (path: string) => string,
  sitemaps: ReadonlySet<string> | undefined,
  // True only when no page beyond the checked ones can link to them: the run
  // followed links without a selection and was not cut short. Otherwise incoming
  // counts are lower bounds and weak or orphan findings would be wrong.
  whole: boolean,
  state?: SitemapState,
  // Rule set 10. Requested paths whose redirect failed (loop, hops, no or foreign target).
  looped: ReadonlySet<string> = new Set(),
) {
  // A page is in a sitemap if its final path or a path redirecting to it is listed.
  if (sitemaps?.size)
    for (const [path, index] of visited) {
      const facts = pages[index]?.facts
      if (facts && sitemaps.has(path)) facts.inSitemap = true
    }
  if (sitemaps && state) sitemapFacts(pages, visited, redirects, sitemaps, state)
  const unique = new Map<string, Edge>()
  for (const edge of edges.flat()) {
    const to = visited.get(resolve(edge.path))
    if (to === undefined) continue
    const key = edge.from + '/' + to + '/' + edge.placement
    const current: Edge = unique.get(key) ?? {
      from: edge.from,
      to,
      placement: edge.placement,
      occurrences: [],
    }
    // A requested key of another host keeps its path when the target lies on that host.
    const target = pages[to]?.path
    const requested =
      target === edge.path
        ? null
        : !edge.path.startsWith('//')
          ? edge.path
          : target && splitKey(target).host === splitKey(edge.path).host
            ? splitKey(edge.path).path
            : null
    current.occurrences.push({
      flags: edge.flags,
      anchor: edge.anchor,
      requested,
      ...(edge.emptyAnchor ? { emptyAnchor: true } : {}),
    })
    unique.set(key, current)
  }
  for (const item of unique.values())
    item.occurrences.sort((left, right) => {
      const x = JSON.stringify(left),
        y = JSON.stringify(right)
      return x === y ? 0 : x < y ? -1 : 1
    })
  applyPageRelations(pages, signals, visited, resolve, redirects, whole, looped)
  // Relations exist only after every page was measured. The worker repeats this check.
  for (const page of pages) if (page.facts) page.issues = check(page.facts)
  // Plan 13a. A key of another host becomes its path and a small host number.
  const hosts: string[] = []
  const stored = pages.map((page) => {
    const { host, path } = splitKey(page.path)
    if (!host) return page
    const known = hosts.indexOf(host) + 1
    return { ...page, path, host: known || hosts.push(host) }
  })
  return CrawlData.parse({
    ...(hosts.length && { hosts }),
    pages: stored,
    links: [...unique.values()],
    ruleVersion,
    normalization,
  })
}
// Rule set 10. Pages missing from complete sitemaps, listed paths that redirect, and
// on the homepage the listed paths that failed or robots.txt blocks and the sitemap
// files that could not be read.
function sitemapFacts(
  pages: PageRecord[],
  visited: ReadonlyMap<string, number>,
  redirects: ReadonlyMap<string, readonly Redirect[]>,
  sitemaps: ReadonlySet<string>,
  state: SitemapState,
) {
  for (const page of pages) {
    const facts = page.facts
    if (!facts) continue
    if (state.complete && !facts.inSitemap) facts.unlisted = true
    const listed = (redirects.get(page.path) ?? []).filter((item) => sitemaps.has(item.path)).length
    if (listed) facts.listedRedirects = listed
  }
  const home = visited.get('/')
  const facts = home === undefined ? undefined : pages[home]?.facts
  if (!facts) return
  const errors: string[] = []
  const blocked: string[] = []
  for (const path of sitemaps) {
    const index = visited.get(path)
    const target = index === undefined ? undefined : pages[index]
    if ((target && target.status >= 400) || (!target && state.failed.has(path))) errors.push(path)
    else if (!target && state.blocked.has(path)) blocked.push(path)
  }
  const examples = (paths: readonly string[]) =>
    paths.filter((path) => ProofPath.safeParse(path).success).slice(0, 4)
  const listing: SitemapAudit = {
    errors: Math.min(errors.length, 10_000),
    blocked: Math.min(blocked.length, 10_000),
    files: Math.min(state.files, 1000),
    ...(errors.length && { errorPaths: examples(errors) }),
    ...(blocked.length && { blockedPaths: examples(blocked) }),
    ...(state.files && { filePaths: examples(state.filePaths) }),
  }
  if (listing.errors || listing.blocked || listing.files) facts.listing = listing
}
export function summarize(details: CrawlData, coverage: 'complete' | 'partial') {
  const issues = details.pages.flatMap((p) => p.issues)
  return {
    pagesChecked: details.pages.length,
    coverage,
    findingCount: issues.length,
    warningCount: issues.filter((i) => i.severity === 'warning').length,
  }
}
