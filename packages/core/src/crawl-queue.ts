import type { CrawlChoice, CrawlMode, CrawlStop } from '@crawlfoundry/contracts/audit'
import type { Observations } from '@crawlfoundry/contracts/evidence'
import {
  depthLimit,
  pathOnly,
  queryVariantLimit,
  withinCrawl,
  type CrawlScope,
} from '@crawlfoundry/contracts/fetch'
import type { SitemapState } from './crawl-evidence.ts'
import type { Analysis, SitemapResult, StoredSitemap } from './crawl-journal.ts'

const stopRank: Record<CrawlStop, number> = {
  skipped: 1,
  limit: 2,
  time: 3,
  unreachable: 3,
  throttled: 3,
}
// Requests of one run: twice the page limit (rule set 7, see collect).
export function requestLimit(limit: number) {
  return limit * 2
}

// Crawl trap guards beyond the clean path rules. Fragments, credentials, other
// origins and queries with a secret never become paths (see pageLink).
const repeatLimit = 2
// Without a chosen click depth, stop following links this far from the homepage.
// Paginated archives that link only their neighbours still fit a large run.
export const defaultClickDepth = 100
export function trapPath(path: string) {
  const segments = path.split('/').filter(Boolean)
  if (segments.length > depthLimit) return true
  const counts = new Map<string, number>()
  for (const segment of segments) {
    const count = (counts.get(segment) ?? 0) + 1
    if (count > repeatLimit) return true
    counts.set(segment, count)
  }
  return false
}
// Paths that differ only in two or more numbers, such as calendar days or nested
// paging, share one variant budget. Single numeric ids stay unbounded.
export function variantKey(path: string) {
  const numbers = path.match(/\d+/g)
  return numbers && numbers.length >= 2 ? path.replace(/\d+/g, '#') : undefined
}
export function variantBudget(limit: number) {
  return Math.max(50, Math.ceil(limit / 20))
}

type Sitemap = Exclude<SitemapResult | StoredSitemap, { denied: true }>

// The queue is append-only. A fallback can drop a pending path, but never changes
// indices already used by the journal or requests in flight.
export class CrawlQueue {
  readonly limit: number
  readonly requestCap: number
  readonly scope: CrawlScope | undefined
  #linksRun: boolean
  readonly visited = new Map<string, number>()
  readonly first: string
  mode: CrawlMode
  limited: boolean
  stop?: CrawlStop
  sitemaps?: Set<string>
  sitemapState?: Omit<SitemapState, 'blocked' | 'failed'>
  #queue: string[] = []
  #depths = new Map<string, number>()
  #dropped = new Set<string>()
  #variants = new Map<string, number>()
  #queryVariants = new Map<string, number>()
  #skippedVariants = new Set<string>()
  #listed = new Set<string>()
  #held: string[] = []
  #ignored = 0

  constructor(
    limit: number,
    scope: CrawlScope | undefined,
    mode: CrawlChoice | undefined,
    urls: readonly string[] | undefined,
    seeds: Iterable<string>,
  ) {
    this.limit = limit
    this.requestCap = requestLimit(limit)
    this.scope = scope
    this.mode = mode ?? 'links'
    this.#linksRun = this.mode === 'links'
    this.limited = !!scope || this.mode === 'list'
    // A list starts with its first path instead of the homepage. Explicit export
    // seeds stay as given, even when some of them will not fit the report.
    if (this.mode !== 'list') this.#enqueue('/', 0)
    const entries = this.mode === 'list' ? (urls ?? []).slice(0, limit) : seeds
    for (const entry of entries) if (!this.#depths.has(entry)) this.#enqueue(entry, 0)
    this.first = this.#queue[0] ?? '/'
  }

  // A skipped path, such as a robots refusal or a trap, keeps the run complete
  // unless missing evidence could hide further pages.
  note(reason: CrawlStop, cut = reason !== 'skipped') {
    if (cut) this.limited = true
    if (!this.stop || stopRank[reason] > stopRank[this.stop]) this.stop = reason
  }

  get whole() {
    return (
      this.mode === 'links' &&
      !this.scope &&
      !this.variantsSkipped &&
      (!this.stop || this.stop === 'skipped')
    )
  }

  get planned() {
    return Math.min(this.#depths.size - this.#dropped.size, this.limit)
  }

  // Reserve the current path before prefetching. A redirect to a known page
  // only costs a request. Dropping a path during fallback costs neither slot.
  remainingAfterCurrent(checked: number, reported: number, stopAt: number | undefined) {
    const available = Math.min(this.requestCap - checked, this.limit - reported)
    if (available <= 0) return this.note('limit')
    if (stopAt !== undefined && Date.now() >= stopAt && reported > 0) return this.note('time')
    return available - 1
  }

  get variantsSkipped() {
    return this.#skippedVariants.size
  }

  get sitemapUnchecked() {
    return (
      this.sitemaps &&
      [...this.sitemaps].filter((path) => !this.visited.has(path)).length + this.#ignored
    )
  }

  get canReadSitemap() {
    return this.mode !== 'list' && this.#depths.size < this.requestCap
  }

  skipped(path: string) {
    return this.#dropped.has(path) || this.visited.has(path)
  }

  // Lookahead must never release the held sitemap paths. Links found on the
  // current page and all later link depths still have priority.
  at(index: number) {
    return this.#queue[index]
  }

  *paths() {
    for (let index = 0; index < this.#queue.length || this.#held.length; index++) {
      if (index >= this.#queue.length) {
        for (const candidate of this.#held) {
          if (this.#depths.has(candidate)) continue
          this.#admitSitemapPath(candidate)
        }
        this.#held = []
      }
      const path = this.#queue[index]
      if (path !== undefined) yield { index, path }
    }
  }

  #enqueue(path: string, depth: number) {
    this.#depths.set(path, depth)
    this.#queue.push(path)
  }

  #admit(next: string, depth: number) {
    if (this.#depths.size >= this.requestCap) return this.note('limit')
    if (trapPath(next)) return this.note('skipped')
    // At most queryVariantLimit query variants of one path. The rest is counted.
    if (next.includes('?')) {
      const base = pathOnly(next)
      const used = this.#queryVariants.get(base) ?? 0
      if (used >= queryVariantLimit) {
        if (this.#skippedVariants.size < 100_000) this.#skippedVariants.add(next)
        return this.note('skipped', true)
      }
      this.#queryVariants.set(base, used + 1)
    }
    const key = variantKey(next)
    if (key !== undefined) {
      const used = this.#variants.get(key) ?? 0
      if (used >= variantBudget(this.limit)) return this.note('skipped')
      this.#variants.set(key, used + 1)
    }
    this.#enqueue(next, depth)
  }

  describe(path: string, final: string, facts: Observations) {
    if (this.#listed.has(final)) facts.fromSitemap = true
    // Only the homepage seeds the measured graph. Queue depths still bound discovery.
    if (this.#linksRun && path === '/') facts.depth = 0
    else delete facts.depth
  }

  follow(path: string, links: Analysis['links'], resolve: (path: string) => string) {
    if (this.mode !== 'links') return
    const depth = this.#depths.get(path) ?? 0
    const maxDepth = this.scope?.maxDepth ?? defaultClickDepth
    for (const link of links) {
      const next = resolve(link.path)
      if (this.#depths.has(next) || this.visited.has(next)) continue
      if (depth < maxDepth) this.#admit(next, depth + 1)
      else if (this.scope?.maxDepth === undefined) this.note('skipped')
    }
  }

  #admitSitemapPath(path: string) {
    this.#admit(path, 1)
  }

  // Discovery loads sitemaps once, so a fallback repeats the same ignored count.
  #admitListed(extra: Sitemap) {
    this.sitemaps ??= new Set()
    this.#ignored = Math.max(this.#ignored, extra.ignored ?? 0)
    let added = 0
    for (const candidate of extra.paths) {
      this.sitemaps.add(candidate)
      if (!withinCrawl(this.scope, candidate)) continue
      this.#listed.add(candidate)
      if (this.visited.has(candidate)) continue
      if (this.#depths.has(candidate)) {
        this.#dropped.delete(candidate)
        continue
      }
      added++
      if (this.mode === 'links') this.#held.push(candidate)
      else this.#admitSitemapPath(candidate)
    }
    this.sitemapState = {
      complete: !extra.limited && this.sitemaps.size > 0,
      files: extra.files ?? 0,
      filePaths: extra.filePaths ?? [],
      otherScheme: extra.otherScheme,
      languages: extra.languages,
      languageCut: extra.languageCut,
    }
    return added
  }

  sitemap(extra: Exclude<SitemapResult, { denied: true }>, facts: Observations | void) {
    const added = this.#admitListed(extra)
    // A links run reads the sitemaps only to add pages, so incomplete sitemaps
    // never cut it. Its orphan pages stay unassessed through facts.sitemap.
    if (extra.limited && this.mode !== 'links')
      this.note(extra.paths.size >= this.limit ? 'limit' : 'skipped', true)
    if (!facts) return
    facts.sitemap = !extra.paths.size
      ? 'unavailable'
      : extra.limited
        ? 'limited'
        : added
          ? 'added'
          : 'unchanged'
  }

  fallBack(extra: StoredSitemap) {
    this.mode = 'sitemap'
    this.note('throttled')
    if ('denied' in extra) return
    const keep = new Set(extra.paths)
    for (const path of this.#queue)
      if (!this.visited.has(path) && !keep.has(path)) this.#dropped.add(path)
    this.#held = []
    this.#admitListed(extra)
  }
}
