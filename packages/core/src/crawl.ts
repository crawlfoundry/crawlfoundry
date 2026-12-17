import { setTimeout as delay } from 'node:timers/promises'
import type { z } from 'zod'
import type { CrawlChoice, CrawlMode, CrawlStop } from '@crawlfoundry/contracts/audit'
import {
  crawlPulseEvery,
  crawlSeriesPoints,
  type CrawlPulse,
  type CrawlSeriesPoint,
} from '@crawlfoundry/contracts/audit-crawl-log'
import {
  CrawlData,
  runLinkLimit,
  type Edge,
  type PageRecord,
  type SitemapAudit,
} from '@crawlfoundry/contracts/evidence'
import {
  ProofPath,
  crawlConnections,
  depthLimit,
  pathOnly,
  queryVariantLimit,
  throttlePauseLimit,
  withinCrawl,
  type CrawlScope,
  type FetchFailure,
  type FetchPage,
  type Fetched,
} from '@crawlfoundry/contracts/fetch'
import { hostKey, splitKey } from '@crawlfoundry/contracts/site-hosts'
import { applyPageRelations, type PageSignals, type Redirect } from './page-relations.ts'
import { analyze, check, PageBudgetExceeded, ruleVersion, type SiteScope } from './rules.ts'

export { ruleVersion }
export const normalization = 1

type Link = ReturnType<typeof analyze>['links'][number] & { from: number }

// Each new page can contribute at most 1,000 observations. On overflow,
// let smaller pages keep their evidence and split the rest across larger ones.
function balanceLinks(rows: Link[][]) {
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

type Analysis = ReturnType<typeof analyze>
type Failure = z.infer<typeof FetchFailure>
// One fetch outcome per requested path. Fetching yields facts, the crawl decides
// only from them. An analysis exists for an in-scope 200 page seen for the first
// time, 'oversize' when its markup exceeded the parser budget. `at` (UTC ms), `ms`
// and `tries` describe the final request and feed the per-page request log.
// `resources` are the counts measure returned, kept for a replay.
export type Observation =
  | { ok: false; reason: Failure }
  | {
      ok: true
      path: string
      status: number
      redirects: number
      analysis?: Analysis | 'oversize' | undefined
      at?: number
      ms?: number
      tries?: number
      resources?: unknown
    }
// `limited`: the sitemaps were cut or partly unreadable. `ignored`: listed
// entries that no request may check, such as foreign or unsafe URLs. `files`:
// declared or child sitemap files that could not be read, with example paths.
type SitemapFiles = { files?: number | undefined; filePaths?: string[] | undefined }
type SitemapResult =
  | ({ paths: ReadonlySet<string>; limited: boolean; ignored?: number | undefined } & SitemapFiles)
  | { denied: true }
type StoredSitemap =
  ({ paths: string[]; limited: boolean; ignored?: number | undefined } & SitemapFiles) | { denied: true }
const storedSitemap = (extra: SitemapResult): StoredSitemap =>
  'denied' in extra
    ? extra
    : {
        paths: [...extra.paths],
        limited: extra.limited,
        ignored: extra.ignored,
        ...(extra.files ? { files: extra.files, filePaths: extra.filePaths?.slice(0, 4) } : {}),
      }
// Rule set 10. What finalize derives from the sitemaps beyond membership.
type SitemapState = {
  // Read completely with at least one entry, so a missing page is conclusive.
  complete: boolean
  files: number
  filePaths: readonly string[]
  // Every path robots.txt refused and every path that failed after its retries.
  blocked: ReadonlySet<string>
  failed: ReadonlySet<string>
}
// A journal entry is plain JSON. `checked` and `planned` describe the bounded
// queue when the entry was written and feed the progress display. A fallback entry
// marks the switch of a rate-limited links run to its sitemap URLs.
export type JournalEntry =
  | { v: number; path: string; observation: unknown; checked: number; planned: number }
  | { v: number; sitemap: StoredSitemap; fallback?: true }
export type Journal = {
  // Entries of an earlier attempt of the same effect, in fetch order. Checked on use.
  replay: readonly unknown[]
  // Persists one entry at its position. Idempotent per position.
  record: (seq: number, entry: JournalEntry) => Promise<boolean>
}

export type Discovery = {
  scope?: CrawlScope | undefined
  sitemap?: (() => Promise<SitemapResult>) | undefined
  // Receives a finished interim report of the pages measured so far. It never
  // changes the final observations and a failed save does not stop the run.
  progress?: ((details: CrawlData) => Promise<boolean>) | undefined
  // Lets a later attempt continue without fetching a recorded path again.
  journal?: Journal | undefined
  // After this time no new path is fetched and the run ends as partial.
  stopAt?: number | undefined
  // Requests kept in flight ahead of the page being processed. Results are still
  // processed in queue order, so the report, journal and order stay the same.
  parallel?: number | undefined
  // 'sitemap' checks the homepage and its sitemap URLs without following links.
  // 'list' checks exactly `urls` in the given order.
  mode?: CrawlChoice | undefined
  urls?: readonly string[] | undefined
  // Sitemap URLs for a links run whose host kept rate limiting after every pause.
  fallback?: (() => Promise<SitemapResult>) | undefined
  // Total pause per mode for rate limits. Defaults to throttleBudget.
  pauseBudget?: number | undefined
  // Pauses before asking an unanswered page again. Defaults to retryPauses.
  retries?: readonly number[] | undefined
  // Receives the HTML of each freshly analyzed page and returns its resource
  // counts. The journal keeps them, and a replayed page hands them to restore.
  measure?: ((path: string, html: string) => unknown) | undefined
  restore?: ((path: string, resources: unknown) => void) | undefined
  // Receives the live state about every crawlPulseEvery ms while the crawl runs.
  // A slow or failed write is skipped and never stops the crawl.
  pulse?: ((state: CrawlPulse) => Promise<unknown>) | undefined
  // Plan 13a. Further https hosts the run follows links to (subdomainOf). Their pages
  // are crawl keys '//host/path' inside the crawl and the report numbers the hosts.
  hosts?: ((host: string) => boolean) | undefined
}
// [fetched at (UTC ms), duration (ms), redirects, tries] of each report page in order.
// Null for a page replayed from a journal written before the log existed.
export type FetchLog = [number, number, number, number] | null
export type CrawlOutcome = {
  mode: CrawlMode
  stop?: CrawlStop | undefined
  // Total waiting for rate limited answers and how many answers asked for it.
  paused: number
  throttled: number
  log: FetchLog[]
  // Paths robots.txt refused, counted per run with up to four examples.
  blocked: number
  blockedPaths: string[]
  // Pages that failed after their retries (no answer, no public address, a broken
  // or foreign redirect), counted per run with up to failedExamples examples.
  failed: number
  failedPages: FailedPage[]
  // Distinct query variants beyond queryVariantLimit per path that were not checked.
  variantsSkipped: number
  // Sitemap entries the run read but did not check. Absent when it read no sitemap.
  sitemapUnchecked?: number | undefined
}
export const blockedExamples = 4
// A page that could not be measured. 'unreachable': no answer within the request
// time after two retries. 'dns': no usable public address. 'redirect': a redirect
// loop, more than five hops, a missing target or a target on another website.
export type FailedPage = { path: string; reason: 'unreachable' | 'dns' | 'redirect' }
export const failedExamples = 50
// Distinct external link targets a run keeps for the status check (rule set 10).
export const externalInternLimit = 20_000
// Network failures in a row that end a run. A single slow or broken page never does.
export const failureStreakLimit = 20
// Plan 13a. Network failures in a row on a further host before the run stops asking it.
// They never end the run: one dead subdomain says nothing about the website.
export const hostFailureLimit = 3
// Retries of a page without an answer, after these pauses in milliseconds.
export const retryPauses = [2_000, 5_000] as const
// Rate limited answers of one path before it is stored with that status.
const pathThrottleTries = 3
// A rate limited host pauses the crawl for its Retry-After or a doubling backoff.
// The pauses of one mode stop at this total: a links run then checks only its
// sitemap URLs at one request at a time, a sitemap or list run ends as partial.
export const throttleBudget = 300_000
// Rate limited answers for one path before its mode counts as exhausted.
const throttleTries = 8
// Answers in a row before the crawl dares one more parallel request again.
const recoverAfter = 25
const stopRank: Record<CrawlStop, number> = {
  skipped: 1,
  limit: 2,
  time: 3,
  unreachable: 3,
  throttled: 3,
}
export const journalAbove = 25
// Requests of one run: twice the page limit (rule set 7, see collect).
export function requestLimit(limit: number) {
  return limit * 2
}
// Adds a point of the live series. Points stay at least `spacing` ms apart, the
// newest one follows the crawl. Above the limit every second point goes and the
// spacing doubles, so the series covers the whole run. Returns the spacing.
export function addPoint(series: CrawlSeriesPoint[], point: CrawlSeriesPoint, spacing: number) {
  const before = series.at(-2)
  if (series.length > 1 && before && point.at - before.at < spacing) series[series.length - 1] = point
  else series.push(point)
  if (series.length <= crawlSeriesPoints) return spacing
  const kept = series.filter((_, index) => index % 2 === 0 || index === series.length - 1)
  series.splice(0, series.length, ...kept)
  return spacing * 2
}
export function checkpointDue(pages: number, saved: number, limit: number) {
  if (pages <= saved) return false
  if (limit > journalAbove) return pages === 1
  return pages === 1 || pages % 5 === 0 || pages >= limit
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

const encodeSignals = (signals: PageSignals) => ({
  ...signals,
  alternates: signals.alternates ? [...signals.alternates] : null,
})
function encode(observation: Observation): unknown {
  if (!observation.ok || !observation.analysis || observation.analysis === 'oversize') return observation
  const { analysis } = observation
  return { ...observation, analysis: { ...analysis, signals: encodeSignals(analysis.signals) } }
}
// Entries come from the bound worker's own table. Shape checks keep a damaged
// row from entering the run. CrawlData.parse validates the final report again.
function decode(value: unknown): Observation | undefined {
  if (!value || typeof value !== 'object' || !('ok' in value) || !('path' in value)) return undefined
  if (value.ok === false)
    return 'reason' in value && typeof value.reason === 'string' ? (value as Observation) : undefined
  if (
    value.ok !== true ||
    typeof value.path !== 'string' ||
    !('status' in value) ||
    !Number.isInteger(value.status) ||
    !('redirects' in value) ||
    !Number.isInteger(value.redirects)
  )
    return undefined
  const entry = value as Observation & { ok: true }
  const analysis: unknown = 'analysis' in value ? value.analysis : undefined
  if (analysis === undefined || analysis === 'oversize') return entry
  if (
    !analysis ||
    typeof analysis !== 'object' ||
    !('links' in analysis && Array.isArray(analysis.links)) ||
    !('issues' in analysis && Array.isArray(analysis.issues)) ||
    !('facts' in analysis && typeof analysis.facts === 'object') ||
    !('signals' in analysis && typeof analysis.signals === 'object' && analysis.signals)
  )
    return undefined
  const signals = analysis.signals
  const alternates: unknown = 'alternates' in signals ? signals.alternates : null
  if (alternates !== null && !Array.isArray(alternates)) return undefined
  return {
    ...entry,
    analysis: {
      ...(analysis as Analysis),
      signals: {
        ...(signals as PageSignals),
        alternates: alternates ? new Map(alternates as [string, string][]) : null,
      },
    },
  }
}

// A stored entry with an unknown shape ends the replay like a rule change.
function journalEntry(value: unknown): JournalEntry | undefined {
  if (!value || typeof value !== 'object' || !('v' in value) || typeof value.v !== 'number')
    return undefined
  if ('sitemap' in value)
    return value.sitemap && typeof value.sitemap === 'object' ? (value as JournalEntry) : undefined
  return 'path' in value &&
    typeof value.path === 'string' &&
    'checked' in value &&
    Number.isInteger(value.checked) &&
    'planned' in value &&
    Number.isInteger(value.planned) &&
    'observation' in value
    ? (value as JournalEntry)
    : undefined
}

function finalize(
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
export async function collect(
  origin: string,
  run: string,
  limit: number,
  fetch: FetchPage,
  signal: AbortSignal,
  included: Iterable<string> | Discovery = [],
  resolve: (path: string) => string = (path) => path,
) {
  const discovery: Discovery = Symbol.iterator in included ? {} : included
  const { scope, sitemap, progress, journal, stopAt, fallback, hosts } = discovery
  // Plan 13a. The analysis scope of a page key: its own origin and how links map to keys.
  const located = (key: string) => {
    const { host, path } = splitKey(key)
    const site: SiteScope | undefined = hosts && {
      prefix: host ? '//' + host : '',
      origin,
      includes: hosts,
    }
    return { origin: host ? 'https://' + host : origin, path, host, site }
  }
  const failedHosts = new Map<string, number>()
  const deadHosts = new Set<string>()
  const pauses = discovery.retries ?? retryPauses
  const list = discovery.mode === 'list' ? (discovery.urls ?? []) : undefined
  // A sitemap entry is one step from the homepage. Redirects do not add a click.
  // The page limit also caps the queue. Explicit export seeds stay as given. A
  // list starts with its first path instead of the homepage.
  const queue: string[] = []
  const paths = new Map<string, number>()
  const enqueue = (path: string, depth: number) => {
    paths.set(path, depth)
    queue.push(path)
  }
  if (list) {
    for (const entry of list.slice(0, limit)) if (!paths.has(entry)) enqueue(entry, 0)
  } else {
    enqueue('/', 0)
    if (Symbol.iterator in included)
      for (const entry of included) if (!paths.has(entry)) enqueue(entry, 0)
  }
  const first = queue[0] ?? '/'
  let mode: CrawlMode = list ? 'list' : discovery.mode === 'sitemap' ? 'sitemap' : 'links'
  const maxDepth = scope?.maxDepth ?? defaultClickDepth
  const variants = new Map<string, number>()
  const queryVariants = new Map<string, number>()
  const skippedVariants = new Set<string>()
  const budget = variantBudget(limit)
  const listed = new Set<string>()
  // Every sitemap path the run read, admitted or not, and robots.txt refusals.
  let sitemaps: Set<string> | undefined
  let ignored = 0
  let blocked = 0
  const blockedPaths: string[] = []
  const dropped = new Set<string>()
  const visited = new Map<string, number>()
  // Rule set 10. Paths admitted from a sitemap have no click depth. Every robots
  // refusal and failed page of the run, bounded by the request cap.
  const viaSitemap = new Set<string>()
  const blockedAll = new Set<string>()
  const failedAll = new Set<string>()
  const looped = new Set<string>()
  let sitemapState: Omit<SitemapState, 'blocked' | 'failed'> | undefined
  const linksRun = !list && discovery.mode !== 'sitemap'
  // One string per distinct external target across the run, so repeated footer
  // links cost one address. Beyond the bound new targets stay unchecked.
  const interned = new Map<string, string>()
  const pages: PageRecord[] = []
  const log: FetchLog[] = []
  const signals = new Map<string, PageSignals>()
  const redirects = new Map<string, Redirect[]>()
  const edges: Link[][] = []
  let captured = 0
  let limited = !!scope || !!list
  let stop: CrawlStop | undefined
  // Only a limit, the run time or an aborted crawl cut the run short. A skipped
  // path, such as a robots refusal or a trap, keeps it complete unless a cut link
  // list or sitemap may hide further pages.
  const note = (reason: CrawlStop, cut = reason !== 'skipped') => {
    if (cut) limited = true
    if (!stop || stopRank[reason] > stopRank[stop]) stop = reason
  }
  // The page limit bounds reported pages. Requests are bounded separately by twice
  // the limit, so redirects to known pages, refusals and skipped documents do not
  // take page slots. The journal and live state are bounded by the request cap.
  const requestCap = requestLimit(limit)
  let count = 0
  let failed = 0
  const failedPages: FailedPage[] = []
  let failures = 0
  // Sitemap paths no link reached yet. A links run checks them only after every
  // page found by links, so the selection follows click depth (see release).
  let held: string[] = []
  let saved = 0
  let checked = 0
  // Rate limits: the current number of parallel requests, the pauses of this mode
  // and of the run, the doubling backoff and the answers since the last limit.
  const parallel = Math.max(1, Math.floor(discovery.parallel ?? 1))
  const pauseBudget = discovery.pauseBudget ?? throttleBudget
  let window = parallel
  let phasePaused = 0
  let paused = 0
  let throttled = 0
  let streak = 0
  let resumeAt = 0
  let fellBack = false
  // Live state: requests in flight, cumulative outcomes and the thinned series.
  const active = new Map<Promise<unknown>, { path: string; at: number }>()
  const outcomes = { ok: 0, redirected: 0, errors: 0, failed: 0 }
  const series: CrawlSeriesPoint[] = []
  let spacing = 1000
  let brake: 'rate_limit' | 'crawl_delay' | null = null
  const pulse = discovery.pulse
  let pulsing: Promise<unknown> | undefined
  const beat = () => {
    if (!pulse || pulsing) return
    const now = Date.now()
    const slowed = now < resumeAt || window < parallel
    const most = crawlConnections.maximum
    const state: CrawlPulse = {
      v: 1,
      at: now,
      active: [...active.values()]
        .slice(0, most)
        .map(({ path, at }) => ({ path: path.slice(0, 600), startedAt: at })),
      concurrency: {
        current: Math.min(window, most),
        maximum: Math.min(parallel, most),
        limited: slowed ? (brake ?? 'rate_limit') : null,
      },
      outcomes: { ...outcomes },
      series: series.slice(),
    }
    pulsing = pulse(state)
      .catch(() => undefined)
      .finally(() => {
        pulsing = undefined
      })
  }
  const timer = pulse ? setInterval(beat, crawlPulseEvery) : undefined
  timer?.unref()
  // Replay continues an earlier attempt of the same effect in identical order.
  // The first mismatch ends replay. Later positions are fetched and recorded.
  let seq = 0
  let replaying = !!journal?.replay.length
  let replayedPages = 0
  const stopReplay = () => {
    if (replaying) replayedPages = pages.length
    replaying = false
  }
  const replayed = () => {
    const entry = replaying ? journalEntry(journal?.replay[seq]) : undefined
    if (!entry || entry.v !== ruleVersion) stopReplay()
    return replaying ? entry : undefined
  }
  const record = async (entry: JournalEntry) => {
    const position = seq++
    if (journal && !replaying) await journal.record(position, entry)
  }
  const admit = (next: string, depth: number) => {
    if (paths.size >= requestCap) {
      note('limit')
      return false
    }
    if (trapPath(next)) {
      note('skipped')
      return false
    }
    // At most queryVariantLimit (50) query variants of one path. The rest is counted.
    if (next.includes('?')) {
      const base = pathOnly(next)
      const used = queryVariants.get(base) ?? 0
      if (used >= queryVariantLimit) {
        if (skippedVariants.size < 100_000) skippedVariants.add(next)
        note('skipped')
        return false
      }
      queryVariants.set(base, used + 1)
    }
    const key = variantKey(next)
    if (key !== undefined) {
      const used = variants.get(key) ?? 0
      if (used >= budget) {
        note('skipped')
        return false
      }
      variants.set(key, used + 1)
    }
    enqueue(next, depth)
    return true
  }
  // Reads sitemap paths after the homepage or for the fallback. Every listed path
  // marks its page as listed. A links run holds unknown paths back until its links
  // are exhausted. Sitemap mode and the fallback admit them now. Returns how many
  // paths are new to the run.
  const admitListed = (
    extra: {
      paths: ReadonlySet<string> | readonly string[]
      ignored?: number | undefined
      limited?: boolean | undefined
    } & SitemapFiles,
    hold = false,
  ) => {
    sitemaps ??= new Set()
    // Discovery loads the sitemaps once, so a fallback repeats the same count.
    ignored = Math.max(ignored, extra.ignored ?? 0)
    for (const candidate of extra.paths) sitemaps.add(candidate)
    let added = 0
    for (const candidate of extra.paths) {
      if (!withinCrawl(scope, candidate)) continue
      listed.add(candidate)
      if (visited.has(candidate)) continue
      if (paths.has(candidate)) {
        dropped.delete(candidate)
        continue
      }
      added++
      if (hold) held.push(candidate)
      else {
        viaSitemap.add(candidate)
        admit(candidate, 1)
      }
    }
    sitemapState = {
      complete: !extra.limited && sitemaps.size > 0,
      files: extra.files ?? 0,
      filePaths: extra.filePaths ?? [],
    }
    return added
  }
  // Admits the held sitemap paths once the link frontier is exhausted. Returns
  // whether the queue continues beyond `index`.
  const release = (index: number) => {
    const waiting = held
    held = []
    for (const candidate of waiting)
      if (!paths.has(candidate)) {
        viaSitemap.add(candidate)
        admit(candidate, 1)
      }
    return index < queue.length
  }
  // The fallback keeps the checked pages, drops every queued path outside the
  // sitemaps and continues with one request at a time.
  const fallBack = (extra: StoredSitemap) => {
    mode = 'sitemap'
    fellBack = true
    phasePaused = 0
    window = 1
    note('throttled')
    if ('denied' in extra) return
    const keep = new Set(extra.paths)
    for (const path of queue) if (!visited.has(path) && !keep.has(path)) dropped.add(path)
    // Held sitemap paths belong to the same sitemaps and are admitted now.
    held = []
    admitListed(extra)
  }
  // Requests ahead of the current page share the run signal and end with the crawl.
  const ahead = new AbortController()
  const requestSignal = AbortSignal.any([signal, ahead.signal])
  type Attempt = { reply: Fetched; at: number; ms: number }
  const inflight = new Map<string, Promise<Attempt>>()
  const request = (path: string) => {
    const at = Date.now()
    const started = performance.now()
    // A page of another host asks that host. Its answer keeps the key form.
    const target = located(path)
    const pending = fetch({ origin: target.origin, run, path: target.path }, requestSignal).then(
      (reply) => ({
        reply: reply.ok && target.host ? { ...reply, path: hostKey(target.host, reply.path) } : reply,
        at,
        ms: Math.round(performance.now() - started),
      }),
    )
    active.set(pending, { path, at })
    pending.finally(() => active.delete(pending)).catch(() => undefined)
    return pending
  }
  const state = (): SitemapState | undefined =>
    sitemapState && { ...sitemapState, blocked: blockedAll, failed: failedAll }
  const prefetch = (from: number) => {
    if (replaying || window < 2 || Date.now() < resumeAt) return
    if (stopAt !== undefined && Date.now() >= stopAt) return
    for (let at = from; at < queue.length && inflight.size < window - 1; at++) {
      const next = queue[at]
      if (next === undefined || dropped.has(next) || visited.has(next) || inflight.has(next)) continue
      // The page being processed counts as one more page, so no request goes past the limit.
      if (count + inflight.size >= requestCap || pages.length + 1 + inflight.size >= limit) return
      inflight.set(next, request(next))
    }
  }
  try {
    // Queue order is breadth first: the homepage, then each click depth in the order
    // its links were found. Answers are processed in this order whatever the
    // parallel requests return first, so the same site yields the same selection.
    for (let index = 0; index < queue.length || (held.length > 0 && release(index)); index++) {
      const path = queue[index] ?? '/'
      const depth = paths.get(path) ?? 0
      signal.throwIfAborted()
      // A small continued run saves its replayed state once, then follows the usual rule.
      const resumed = limit <= 25 && !replaying && replayedPages > 0 && saved < replayedPages
      if (progress && (resumed || checkpointDue(pages.length, saved, limit))) {
        saved = pages.length
        if (!replaying) {
          // Derive relations and issues on shallow copies. The measured pages stay untouched.
          const copies = pages.map((page) => (page.facts ? { ...page, facts: { ...page.facts } } : page))
          await progress(
            finalize(
              copies,
              edges,
              visited,
              signals,
              redirects,
              resolve,
              sitemaps,
              false,
              state(),
              looped,
            ),
          )
          signal.throwIfAborted()
        }
      }
      // A recorded fallback replays at the position where the first attempt took it.
      let prior = replayed()
      if (prior && 'fallback' in prior) {
        fallBack(prior.sitemap)
        seq++
        if ('denied' in prior.sitemap) return { ok: false, reason: 'denied' } as const
        prior = replayed()
      }
      if (dropped.has(path) || visited.has(path)) {
        inflight.delete(path)
        continue
      }
      const away = splitKey(path).host
      if (away && deadHosts.has(away)) {
        inflight.delete(path)
        note('skipped')
        continue
      }
      if (pages.length >= limit || count++ >= requestCap) {
        note('limit')
        break
      }
      if (!prior && stopAt !== undefined && Date.now() >= stopAt && pages.length > 0) {
        note('time')
        break
      }
      let observed =
        prior && 'path' in prior && prior.path === path ? decode(prior.observation) : undefined
      if (!observed) stopReplay()
      const fromJournal = !!observed
      let tries = 0
      let retries = 0
      while (!observed) {
        const pending = inflight.get(path) ?? request(path)
        inflight.delete(path)
        prefetch(index + 1)
        const { reply, at, ms } = await pending
        signal.throwIfAborted()
        tries++
        if (!reply.ok && reply.reason === 'throttled') {
          // Fewer parallel requests, then a pause. A strict crawl delay only paces.
          streak = 0
          brake = reply.paced ? 'crawl_delay' : 'rate_limit'
          window = reply.paced ? 1 : Math.max(1, Math.floor(window / 2))
          const now = Date.now()
          // The gateway already chose Retry-After or its doubling backoff.
          const wait = Math.min(throttlePauseLimit, reply.retryAfter ?? 1000)
          if (!reply.paced) throttled++
          const late = stopAt !== undefined && now + wait >= stopAt
          // One path that keeps answering 429 or 503 becomes an error page with that
          // status. Only the pause budget of the mode switches a links run.
          if (!late && reply.status && tries >= pathThrottleTries && phasePaused + wait <= pauseBudget) {
            observed = { ok: true, path, status: reply.status, redirects: 0, at, ms, tries }
            break
          }
          const spent = !reply.paced && (phasePaused + wait > pauseBudget || tries >= throttleTries)
          if (late || spent) {
            if (!late && mode === 'links' && fallback) {
              // Rate limited links run: continue with the sitemap URLs only.
              const extra = await fallback()
              signal.throwIfAborted()
              const stored = storedSitemap(extra)
              await record({ v: ruleVersion, sitemap: stored, fallback: true })
              signal.throwIfAborted()
              fallBack(stored)
              if ('denied' in stored) return { ok: false, reason: 'denied' } as const
              if (dropped.has(path)) break
              continue
            }
            if (pages.length === 0) return { ok: false, reason: 'unreachable' } as const
            note(late ? 'time' : 'throttled')
            break
          }
          if (!reply.paced) {
            phasePaused += wait
            paused += wait
          }
          resumeAt = now + wait
          await delay(wait, undefined, { signal })
          continue
        }
        if (++streak >= recoverAfter && window < (fellBack ? 1 : parallel)) {
          window++
          streak = 0
        }
        if (
          !reply.ok &&
          (reply.reason === 'unreachable' || reply.reason === 'dns' || reply.reason === 'busy') &&
          retries < pauses.length &&
          !(stopAt !== undefined && Date.now() + pauses[retries]! >= stopAt)
        ) {
          // GET is idempotent. Ask again after a pause before giving the page up.
          await delay(pauses[retries++], undefined, { signal })
          continue
        }
        if (!reply.ok)
          observed = { ok: false, reason: reply.reason === 'throttled' ? 'unreachable' : reply.reason }
        else {
          let analysis: Analysis | 'oversize' | undefined
          let resources: unknown
          const page = located(reply.path)
          if (reply.status === 200 && withinCrawl(scope, page.path) && !visited.has(reply.path)) {
            try {
              analysis = analyze(reply.html, page.origin, page.path, reply.robots, scope, page.site)
              // Language alternates of another host are paths of that host (plan 13a).
              const alternates = analysis.signals.alternates
              if (page.host && alternates)
                analysis.signals.alternates = new Map(
                  [...alternates].map(([url, lang]) => [hostKey(page.host, url), lang]),
                )
              // Response time and security headers belong to the measured page.
              const technical = analysis.facts.technical
              if (technical) {
                technical.elapsed = Math.min(86_400_000, reply.elapsed ?? ms)
                if (reply.headers !== undefined) technical.headers = reply.headers
                if (reply.response) technical.response = reply.response
              }
              // Resource counts belong to pages of the run's own origin (audit_performance.sql).
              if (!page.host) resources = discovery.measure?.(reply.path, reply.html)
            } catch (error) {
              if (!(error instanceof PageBudgetExceeded)) throw error
              analysis = 'oversize'
            }
          }
          const { path: final, status, redirects: hops } = reply
          observed = {
            ok: true,
            path: final,
            status,
            redirects: hops,
            ...(analysis && { analysis }),
            ...(resources !== undefined && { resources }),
            at,
            ms,
            tries,
          }
        }
      }
      if (!observed) {
        // Throttled until the end of the run or this path left the fallback selection.
        if (!dropped.has(path)) break
        count--
        continue
      }
      checked++
      const planned = Math.min(paths.size - dropped.size, limit)
      if (!observed.ok) outcomes.failed++
      else if (observed.status >= 400) outcomes.errors++
      else if (observed.redirects > 0) outcomes.redirected++
      else outcomes.ok++
      // A replayed failure carries no time. Its counts join the next point.
      const done =
        observed.ok && observed.at !== undefined ? observed.at + (observed.ms ?? 0) : undefined
      const pointAt = done ?? (fromJournal ? undefined : Date.now())
      if (pointAt !== undefined && pointAt > 0)
        spacing = addPoint(
          series,
          {
            at: pointAt,
            planned,
            ok: outcomes.ok + outcomes.redirected,
            failed: outcomes.errors + outcomes.failed,
          },
          spacing,
        )
      await record({
        v: ruleVersion,
        path,
        observation: encode(observed),
        // Requests may reach twice the limit. Progress never shows more than the limit.
        checked: Math.min(checked, limit),
        planned,
      })
      signal.throwIfAborted()
      const reply = observed
      const network = !reply.ok && ['unreachable', 'busy', 'dns'].includes(reply.reason)
      // Plan 13a. A further host that keeps failing is left out, never the run.
      if (away) {
        const misses = network ? (failedHosts.get(away) ?? 0) + 1 : 0
        failedHosts.set(away, misses)
        if (misses >= hostFailureLimit) deadHosts.add(away)
      } else failures = network ? failures + 1 : 0
      if (!reply.ok) {
        // Keep verified pages if a later document is unavailable. A failed
        // start, cancellation or loss of permission still stops publication.
        if (path !== first && (network || reply.reason === 'redirect')) {
          // The page is stored as failed and the run continues. A series of
          // network failures means the host is gone and ends the run.
          failed++
          failedAll.add(path)
          if (reply.reason === 'redirect') looped.add(path)
          if (!away && failedPages.length < failedExamples)
            failedPages.push({
              path,
              reason:
                reply.reason === 'redirect'
                  ? 'redirect'
                  : reply.reason === 'dns'
                    ? 'dns'
                    : 'unreachable',
            })
          if (failures >= failureStreakLimit) {
            note('unreachable')
            break
          }
          // An unanswered page may hide further links, a broken redirect does not.
          note('skipped', network)
          continue
        }
        if (
          path !== first &&
          (reply.reason === 'robots' || reply.reason === 'unsupported' || reply.reason === 'oversize')
        ) {
          if (reply.reason === 'robots') blockedAll.add(path)
          if (reply.reason === 'robots' && ++blocked <= blockedExamples && !away) blockedPaths.push(path)
          note('skipped')
          continue
        }
        return { ok: false, reason: reply.reason } as const
      }
      if (!withinCrawl(scope, splitKey(reply.path).path)) return { ok: false, reason: 'denied' } as const
      if (reply.redirects && reply.path !== path) {
        const known = redirects.get(reply.path) ?? []
        known.push({ path, hops: reply.redirects })
        redirects.set(reply.path, known)
      }
      const known = visited.get(reply.path)
      if (known !== undefined) {
        visited.set(path, known)
        continue
      }
      const from = pages.length
      visited.set(path, from)
      visited.set(reply.path, from)
      const entry: FetchLog =
        reply.at !== undefined && reply.ms !== undefined
          ? [reply.at, reply.ms, reply.redirects, reply.tries ?? 1]
          : null
      if (reply.status !== 200) {
        pages.push({
          path: reply.path,
          status: reply.status,
          facts: null,
          outgoing: 0,
          issues: [{ rule: 'http_error', severity: 'error' }],
        })
        log.push(entry)
        continue
      }
      const data = reply.analysis
      if (!data || data === 'oversize') {
        if (path === first) return { ok: false, reason: 'oversize' } as const
        visited.delete(path)
        visited.delete(reply.path)
        note('skipped')
        continue
      }
      data.signals.external = (data.signals.external ?? []).flatMap((url) => {
        const known = interned.get(url)
        if (known !== undefined) return [known]
        if (interned.size >= externalInternLimit) return []
        interned.set(url, url)
        return [url]
      })
      signals.set(reply.path, data.signals)
      const { facts, issues, links, limited: trimmed } = data
      if (listed.has(path)) facts.fromSitemap = true
      // Rule set 10. Breadth first order makes this the shortest click path found.
      if (linksRun && !viaSitemap.has(path)) facts.depth = Math.min(depth, 100)
      if (trimmed) note('skipped', true)
      pages.push({ path: reply.path, status: 200, facts, issues, outgoing: links.length })
      log.push(entry)
      // A replayed page gets the resource counts its first fetch measured.
      if (fromJournal && reply.resources !== undefined) discovery.restore?.(reply.path, reply.resources)
      // Only a links run follows links. Sitemap and list runs keep them as evidence.
      if (mode === 'links')
        for (const link of links) {
          // Bound the frontier separately from evidence. Repeated links must never
          // consume all discovery slots.
          const next = resolve(link.path)
          if (!paths.has(next) && !visited.has(next)) {
            if (depth >= maxDepth) {
              if (scope?.maxDepth === undefined) note('skipped')
              continue
            }
            admit(next, depth + 1)
          }
        }
      edges.push(links.map((link) => ({ from, ...link })))
      captured += links.length
      if (captured > runLinkLimit) {
        note('skipped', true)
        balanceLinks(edges)
        captured = runLinkLimit
      }
      // Pages found by links take precedence. Discovery can fill the unused
      // budget but never allocates a page slot or an edge of its own.
      if (path === '/' && !list && sitemap && paths.size < requestCap) {
        const prior = replayed()
        let extra: SitemapResult
        if (prior && 'sitemap' in prior && !('fallback' in prior)) {
          extra =
            'denied' in prior.sitemap
              ? prior.sitemap
              : { ...prior.sitemap, paths: new Set(prior.sitemap.paths) }
          seq++
        } else {
          stopReplay()
          extra = await sitemap()
          signal.throwIfAborted()
          await record({ v: ruleVersion, sitemap: storedSitemap(extra) })
        }
        if ('denied' in extra) return { ok: false, reason: 'denied' } as const
        const added = admitListed(extra, mode === 'links')
        if (listed.has(path)) facts.fromSitemap = true
        // A links run reads the sitemaps only to add pages, so incomplete sitemaps
        // never cut it. Its orphan pages stay unassessed through facts.sitemap.
        // A sitemap run is cut by the page limit only when the sitemaps held more paths.
        if (extra.limited && mode !== 'links')
          note(extra.paths.size >= limit ? 'limit' : 'skipped', true)
        facts.sitemap = !extra.paths.size
          ? 'unavailable'
          : extra.limited
            ? 'limited'
            : added
              ? 'added'
              : 'unchanged'
      }
    }
  } finally {
    ahead.abort()
    clearInterval(timer)
    // The last live state shows the finished page crawl, so a later phase such as
    // the external link checks starts from final counts. Nothing after the return.
    await pulsing
    if (!signal.aborted) beat()
    await pulsing
  }
  const whole = mode === 'links' && !list && !scope && (!stop || stop === 'skipped')
  const details = finalize(
    pages,
    edges,
    visited,
    signals,
    redirects,
    resolve,
    sitemaps,
    whole,
    state(),
    looped,
  )
  // Without a further candidate the loop ends before its next checkpoint.
  // Save the finished report once if the rule is due. A copy keeps the result intact.
  if (progress && checkpointDue(pages.length, saved, limit)) {
    signal.throwIfAborted()
    await progress(structuredClone(details))
    signal.throwIfAborted()
  }
  const unchecked = sitemaps && [...sitemaps].filter((path) => !visited.has(path)).length + ignored
  const crawl: CrawlOutcome = {
    mode,
    ...(stop && { stop }),
    paused,
    throttled,
    log,
    blocked,
    blockedPaths,
    failed,
    failedPages,
    variantsSkipped: skippedVariants.size,
    ...(unchecked !== undefined && { sitemapUnchecked: unchecked }),
  }
  // Rule set 10. The requestable external targets of each report page, for the
  // worker's status check (see externalStatus). Not part of the report.
  const external = pages.map((page) => signals.get(page.path)?.external ?? [])
  // Rule set 12. The crawl key of each report page and the plain http addresses of the
  // site the pages link, for the worker's http check (http-probe.ts).
  const keys = pages.map((page) => page.path)
  const http = [...new Set(pages.flatMap((page) => signals.get(page.path)?.http ?? []))]
  return {
    ok: true,
    details,
    coverage: limited ? 'partial' : 'complete',
    crawl,
    external,
    keys,
    http,
  } as const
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
