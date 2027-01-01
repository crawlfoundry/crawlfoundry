import {
  CrawlData,
  checkedLinks,
  runLinkLimit,
  type Edge,
  type Observations,
  type PageRecord,
  type SitemapAudit,
} from '@crawlfoundry/contracts/evidence'
import { proofLimit } from '@crawlfoundry/contracts/page-relations'
import { ProofPath } from '@crawlfoundry/contracts/fetch'
import { splitKey } from '@crawlfoundry/contracts/site-hosts'
import { addPair, summarizeLanguages } from './alternates.ts'
import type { SitemapFiles } from './crawl-journal.ts'
import type { CrawlGraph } from './crawl-graph.ts'
import { applyPageRelations, type PageSignals, type Redirect } from './page-relations.ts'
import { type analyze, check, ruleVersion } from './rules.ts'

// The stored form of an address. Ambiguous parameter orders are left out, so every kept
// address still means the same page and earlier runs stay comparable by address.
export const normalization = 1

type Link = ReturnType<typeof analyze>['links'][number]
export type LinkRow = { from: number; links: Link[]; ordered: boolean }

// A footer or menu often contributes the same observation on every page.
// Keep only one candidate per address, bounded by the request budget.
export function linkRows(capacity: number) {
  const known = new Map<string, Link>()
  function share(link: Link) {
    const prior = known.get(link.path)
    if (
      prior &&
      prior.placement === link.placement &&
      prior.flags === link.flags &&
      prior.anchor === link.anchor &&
      prior.emptyAnchor === link.emptyAnchor
    )
      return prior
    if (!prior && known.size < capacity) known.set(link.path, link)
    return link
  }
  // Trim the longest rows first. Each step releases one occurrence, so work
  // across the run is linear in the number of links supplied.
  const buckets: LinkRow[][] = []
  let longest = 0
  let retained = 0
  function keep(row: LinkRow) {
    const size = row.links.length
    if (size) (buckets[size] ??= []).push(row)
    longest = Math.max(longest, size)
  }
  return (from: number, links: Link[]) => {
    const row = { from, links: links.map(share), ordered: false }
    keep(row)
    retained += links.length
    while (retained > runLinkLimit) {
      const largest = buckets[longest]!.pop()!
      if (!largest.ordered) {
        largest.links = prioritize(largest.links)
        largest.ordered = true
      }
      largest.links.pop()
      retained--
      if (!buckets[longest]!.length) longest--
      keep(largest)
    }
    return row
  }
}

// Preserve a destination before a second placement and an identical link last.
// Once ordered, every shorter prefix already has this property.
function prioritize(links: Link[]) {
  const targets = new Set<string>()
  const placements = new Set<string>()
  const primary: Link[] = [],
    other: Link[] = [],
    repeats: Link[] = []
  for (const link of links) {
    const key = link.placement + ':' + link.path
    if (!targets.has(link.path)) primary.push(link)
    else if (!placements.has(key)) other.push(link)
    else repeats.push(link)
    targets.add(link.path)
    placements.add(key)
  }
  return primary.concat(other, repeats)
}

// Group one source at a time, in order of first occurrence.
function* grouped(
  rows: LinkRow[],
  pages: PageRecord[],
  visited: ReadonlyMap<string, number>,
  resolve: (path: string) => string,
) {
  for (const { from, links } of rows) {
    const unique = new Map<string, Edge>()
    for (const edge of links) {
      const to = visited.get(resolve(edge.path))
      if (to === undefined) continue
      const key = to + '/' + edge.placement
      const target = pages[to]?.path
      const requested =
        target === edge.path
          ? null
          : !edge.path.startsWith('//')
            ? edge.path
            : target && splitKey(target).host === splitKey(edge.path).host
              ? splitKey(edge.path).path
              : null
      const occurrence = {
        flags: edge.flags,
        anchor: edge.anchor,
        requested,
        ...(edge.emptyAnchor ? { emptyAnchor: true } : {}),
      }
      const current = unique.get(key)
      if (current) current.occurrences.push(occurrence)
      else unique.set(key, { from, to, placement: edge.placement, occurrences: [occurrence] })
    }
    for (const item of unique.values()) {
      if (item.occurrences.length > 1)
        item.occurrences.sort((left, right) => {
          const x = JSON.stringify(left),
            y = JSON.stringify(right)
          return x === y ? 0 : x < y ? -1 : 1
        })
      yield item
    }
  }
}

// Rule set 10. What finalize derives from the sitemaps beyond membership.
export type SitemapState = Pick<SitemapFiles, 'otherScheme' | 'languages' | 'languageCut'> & {
  // Read completely with at least one entry, so a missing page is conclusive.
  complete: boolean
  files: number
  filePaths: readonly string[]
  // Every path robots.txt refused and every path that failed after its retries.
  blocked: ReadonlySet<string>
  failed: ReadonlySet<string>
  unknownPolicy?: ReadonlySet<string>
}

function responseEvidence(
  pages: PageRecord[],
  visited: ReadonlyMap<string, number>,
  signals: ReadonlyMap<string, PageSignals>,
  redirects: ReadonlyMap<string, readonly Redirect[]>,
  sitemaps?: ReadonlySet<string>,
) {
  const templates = new Map<string, number>()
  for (const { errorTemplate } of signals.values())
    if (errorTemplate) templates.set(errorTemplate, (templates.get(errorTemplate) ?? 0) + 1)
  const home = pages[visited.get('/') ?? -1]?.facts
  const examples: NonNullable<Observations['failedRedirects']>['examples'] = []
  let chains = 0
  let listed = 0
  for (const page of pages) {
    if (page.facts) {
      const key = signals.get(page.path)?.errorTemplate
      // One page alone proves no template, but it cannot settle an earlier finding.
      if (key) page.facts[(templates.get(key) ?? 0) > 1 ? 'soft404' : 'errorText'] = true
      continue
    }
    for (const { path, hops } of redirects.get(page.path) ?? []) {
      const inList = sitemaps?.has(path) ?? false
      if (hops > 1) chains++
      if (inList) listed++
      if ((hops > 1 || inList) && examples.length < proofLimit && ProofPath.safeParse(path).success)
        examples.push({ path, hops, status: page.status, listed: inList })
    }
  }
  if (home && (chains || listed)) home.failedRedirects = { chains, listed, examples }
}

export function finalize(
  pages: PageRecord[],
  edges: LinkRow[],
  graph: CrawlGraph,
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
  if (sitemaps && state) sitemapFacts(pages, visited, redirects, sitemaps, state, looped)
  responseEvidence(pages, visited, signals, redirects, sitemaps)
  const combined = sitemapLanguages(pages, signals, visited, state)
  applyPageRelations(pages, combined, visited, resolve, graph, redirects, whole, looped)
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
    links: checkedLinks(grouped(edges, pages, visited, resolve)),
    ruleVersion,
    normalization,
  })
}
// Work on copies so an interim report never mutates the journal or a later report.
function sitemapLanguages(
  pages: PageRecord[],
  signals: ReadonlyMap<string, PageSignals>,
  visited: ReadonlyMap<string, number>,
  state?: SitemapState,
) {
  if (!state?.languages?.length && !state?.languageCut) return signals
  const combined = new Map(signals)
  for (const [path, lang, target] of state.languages ?? []) {
    const index = visited.get(path)
    const page = index === undefined ? undefined : pages[index]
    const input = combined.get(path)
    if (!input || page?.path !== path || !page.facts?.technical) continue
    const t = page.facts.technical
    let current = input
    if (input === signals.get(path)) {
      current = {
        ...input,
        alternates: input.alternates && structuredClone(input.alternates),
      }
      combined.set(path, current)
      const sources = t.alternateSources ?? (input.pairs || t.invalidAlternates ? ['html' as const] : [])
      page.facts.technical = { ...t, alternateSources: [...sources, 'sitemap'] }
    }
    if (lang) addPair(current, lang, target)
    else page.facts.technical.invalidAlternates = Math.min(50_000, t.invalidAlternates + 1)
  }
  for (const { path, facts } of pages) {
    if (!facts?.technical || splitKey(path).host) continue
    if (state.languageCut) facts.technical = { ...facts.technical, incompleteAlternates: true }
    const input = combined.get(path)
    if (input && input !== signals.get(path)) summarizeLanguages(facts.technical, input, path)
  }
  return combined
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
  looped: ReadonlySet<string>,
) {
  for (const page of pages) {
    const facts = page.facts
    if (!facts) continue
    if (sitemaps.has(page.path)) facts.fromSitemap = true
    if (state.complete && !splitKey(page.path).host && !facts.inSitemap) facts.unlisted = true
    const listed = (redirects.get(page.path) ?? []).filter((item) => sitemaps.has(item.path)).length
    if (listed) facts.listedRedirects = listed
  }
  const home = visited.get('/')
  const facts = home === undefined ? undefined : pages[home]?.facts
  if (!facts) return
  const errors: string[] = []
  const blocked: string[] = []
  let transport = 0
  let unknownPolicy = 0
  let unchecked = false
  for (const path of sitemaps) {
    const index = visited.get(path)
    const target = index === undefined ? undefined : pages[index]
    if (target?.path === path && target.status !== 200) errors.push(path)
    else if (!target && state.unknownPolicy?.has(path)) unknownPolicy++
    else if (!target && !looped.has(path) && state.failed.has(path)) transport++
    else if (!target && state.blocked.has(path)) blocked.push(path)
    else if (!target && !looped.has(path)) unchecked = true
  }
  facts.sitemapTargetsChecked = !unchecked
  const examples = (paths: readonly string[]) =>
    paths.filter((path) => ProofPath.safeParse(path).success).slice(0, 4)
  const listing: SitemapAudit = {
    errors: Math.min(errors.length, 10_000),
    blocked: Math.min(blocked.length, 10_000),
    files: Math.min(state.files, 1000),
    ...(state.otherScheme && { otherScheme: state.otherScheme }),
    ...(transport && { transport }),
    ...(unknownPolicy && { unknownPolicy }),
    ...(errors.length && { errorPaths: examples(errors) }),
    ...(blocked.length && { blockedPaths: examples(blocked) }),
    ...(state.files && { filePaths: examples(state.filePaths) }),
  }
  if (
    listing.errors ||
    listing.blocked ||
    listing.files ||
    transport ||
    unknownPolicy ||
    state.otherScheme
  )
    facts.listing = listing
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
