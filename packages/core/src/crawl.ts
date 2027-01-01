import type { CrawlChoice, CrawlMode, CrawlStop } from '@crawlfoundry/contracts/audit'
import type { CrawlPulse } from '@crawlfoundry/contracts/audit-crawl-log'
import {
  type CrawlData,
  type Observations,
  runLinkLimit,
  type PageRecord,
} from '@crawlfoundry/contracts/evidence'
import { withinCrawl, type CrawlScope, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { splitKey } from '@crawlfoundry/contracts/site-hosts'
import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { CrawlGraph } from './crawl-graph.ts'
import type { PageSignals, Redirect } from './page-relations.ts'
import { ruleVersion } from './rules.ts'
import { CrawlQueue } from './crawl-queue.ts'
import { crawlRequests, networkFailure } from './crawl-requests.ts'
import {
  type Observation,
  type SitemapResult,
  storedSitemap,
  type JournalEntry,
  type Journal,
  checkpointDue,
  encode,
  decode,
  journalEntry,
} from './crawl-journal.ts'
import { type LinkRow, linkRows, finalize } from './crawl-evidence.ts'

export { requestLimit, defaultClickDepth, trapPath, variantKey, variantBudget } from './crawl-queue.ts'
export { retryPauses, throttleBudget, addPoint } from './crawl-requests.ts'
export {
  type Observation,
  type JournalEntry,
  type Journal,
  journalAbove,
  checkpointDue,
} from './crawl-journal.ts'
export { normalization, summarize } from './crawl-evidence.ts'

export { ruleVersion }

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
  measure?: ((path: string, html: string, nodes?: Tree.Element[]) => unknown) | undefined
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
  paused: number | null
  throttled: number | null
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

function crawlFailures(queue: CrawlQueue) {
  const failedHosts = new Map<string, number>()
  const blockedPaths: string[] = []
  const failedPages: FailedPage[] = []
  const blocked = new Set<string>()
  const unknownPolicy = new Set<string>()
  const failed = new Set<string>()
  const looped = new Set<string>()
  let streak = 0

  function track(host: string | undefined, network: boolean) {
    // A further host that keeps failing is left out, never the run.
    if (host) failedHosts.set(host, network ? (failedHosts.get(host) ?? 0) + 1 : 0)
    else streak = network ? streak + 1 : 0
  }

  function refused(
    path: string,
    host: string | undefined,
    { reason, redirectCause, unreadable }: Observation & { ok: false },
  ) {
    // A failed start, cancellation or loss of permission stops publication.
    if (path === queue.first)
      return { ok: false, reason, ...(redirectCause && { redirectCause }) } as const
    const network = networkFailure(reason)
    track(host, network)
    // The end stays open, so nothing is known about the page. Older journals name no cause.
    if (redirectCause && redirectCause !== 'loop' && redirectCause !== 'missing') {
      // Only a chain cut by our limit can hide a page. Another host is not part of the crawl.
      queue.note('skipped', redirectCause === 'limit')
      return 'next'
    }
    if (network || reason === 'redirect') {
      failed.add(path)
      if (redirectCause === 'loop' || redirectCause === 'missing') looped.add(path)
      if (!host && failedPages.length < failedExamples)
        failedPages.push({
          path,
          reason: reason === 'redirect' || reason === 'dns' ? reason : 'unreachable',
        })
      if (streak >= failureStreakLimit) {
        queue.note('unreachable')
        return 'stop'
      }
      // An unanswered page may hide further links, a broken redirect does not.
      queue.note('skipped', network)
      return 'next'
    }
    if (reason === 'robots' || reason === 'unsupported' || reason === 'oversize') {
      // An unreadable policy proves no rule for this path, but hides the page.
      if (unreadable) {
        unknownPolicy.add(path)
        queue.note('unreachable')
        return 'next'
      }
      if (reason === 'robots') {
        blocked.add(path)
        if (blocked.size <= blockedExamples && !host) blockedPaths.push(path)
      }
      queue.note('skipped')
      return 'next'
    }
    return { ok: false, reason } as const
  }

  return {
    recovered: (host: string | undefined) => track(host, false),
    refused,
    blocked,
    unknownPolicy,
    blockedPaths,
    failed,
    failedPages,
    looped,
    retired: (host: string) => (failedHosts.get(host) ?? 0) >= hostFailureLimit,
  }
}

function crawlReport(queue: CrawlQueue, discovery: Discovery, resolve: (path: string) => string) {
  const { visited } = queue
  const failures = crawlFailures(queue)
  // One string per distinct external target across the run, so repeated footer
  // links cost one address. Beyond the bound new targets stay unchecked.
  const interned = new Map<string, string>()
  const pages: PageRecord[] = []
  const log: FetchLog[] = []
  const signals = new Map<string, PageSignals>()
  const redirects = new Map<string, Redirect[]>()
  const edges: LinkRow[] = []
  const row = linkRows(queue.requestCap)
  const graph = new CrawlGraph(queue.requestCap)
  let captured = 0

  function snapshot(interim: boolean) {
    // Derive interim relations and issues on shallow copies. The measured pages stay untouched.
    const records = interim
      ? pages.map((page) => (page.facts ? { ...page, facts: { ...page.facts } } : page))
      : pages
    const { sitemaps, sitemapState } = queue
    const { blocked, failed, looped } = failures
    const state = sitemapState && {
      ...sitemapState,
      blocked,
      failed,
      unknownPolicy: failures.unknownPolicy,
    }
    // A page robots.txt blocks passes no link on, so it leaves the link graph whole.
    const whole = !interim && queue.whole && !queue.limited
    return finalize(
      records,
      edges,
      graph,
      visited,
      signals,
      redirects,
      resolve,
      sitemaps,
      whole,
      state,
      looped,
    )
  }

  function accept(
    path: string,
    reply: Observation & { ok: true },
    fromJournal: boolean,
  ): Observations | 'denied' | 'oversize' | void {
    if (!withinCrawl(queue.scope, splitKey(reply.path).path)) return 'denied'
    if (reply.redirects && reply.path !== path) {
      const known = redirects.get(reply.path) ?? []
      known.push({ path, hops: reply.redirects })
      redirects.set(reply.path, known)
    }
    const known = visited.get(reply.path)
    if (known !== undefined) {
      visited.set(path, known)
      return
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
        // An empty answer (204) is no error, but it holds no page either.
        issues: reply.status === 204 ? [] : [{ rule: 'http_error', severity: 'error' }],
      })
      log.push(entry)
      return
    }
    const data = reply.analysis
    if (!data || data === 'oversize') {
      if (path === queue.first) return 'oversize'
      visited.delete(path)
      visited.delete(reply.path)
      queue.note('skipped')
      return
    }
    data.signals.external = (data.signals.external ?? []).flatMap((url) => {
      const known = interned.get(url)
      if (known !== undefined) return [known]
      if (interned.size >= externalInternLimit) return []
      interned.set(url, url)
      return [url]
    })
    graph.add(from, data.signals, resolve)
    signals.set(reply.path, { ...data.signals, links: null, layout: [], nofollow: [] })
    const { facts, issues, links, limited: trimmed } = data
    queue.describe(path, reply.path, facts)
    if (trimmed) queue.note('skipped', true)
    pages.push({ path: reply.path, status: 200, facts, issues, outgoing: links.length })
    log.push(entry)
    // A replayed page gets the resource counts its first fetch measured.
    if (fromJournal && reply.resources !== undefined) discovery.restore?.(reply.path, reply.resources)
    queue.follow(path, links, resolve)
    edges.push(row(from, links))
    captured += links.length
    return facts
  }

  function finish(details: CrawlData, requests: ReturnType<typeof crawlRequests>) {
    // The evidence cap limits stored examples, not the measured link graph.
    if (captured > runLinkLimit) queue.note('skipped', true)
    const { mode, stop, limited, variantsSkipped, sitemapUnchecked } = queue
    const { paused, throttled } = requests
    const crawl: CrawlOutcome = {
      mode,
      ...(stop && { stop }),
      paused,
      throttled,
      log,
      blocked: failures.blocked.size,
      blockedPaths: failures.blockedPaths,
      failed: failures.failed.size,
      failedPages: failures.failedPages,
      variantsSkipped,
      ...(sitemapUnchecked !== undefined && { sitemapUnchecked }),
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
      profiles: pages.map((page) => signals.get(page.path)?.profile ?? null),
      external,
      keys,
      http,
    } as const
  }

  return { pages, failures, accept, snapshot, finish }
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
  const { scope, sitemap, progress, journal, stopAt, fallback } = discovery
  const seeds = Symbol.iterator in included ? included : []
  const queue = new CrawlQueue(limit, scope, discovery.mode, discovery.urls, seeds)
  const report = crawlReport(queue, discovery, resolve)
  const { pages, failures } = report
  const requests = crawlRequests(origin, run, fetch, signal, discovery, queue)
  let checked = 0
  let saved = 0
  // Replay continues an earlier attempt of the same effect in identical order.
  // The first mismatch ends replay. Later positions are fetched and recorded.
  let seq = 0
  let replaying = !!journal?.replay.length
  let replayedPages = 0
  const stopReplay = () => {
    if (replaying) replayedPages = pages.length
    replaying = false
  }
  let batch = journal?.replay ?? []
  let offset = 0
  const replayed = async () => {
    if (!replaying) return
    if (seq === offset + batch.length && journal?.read) {
      batch = await journal.read(seq)
      signal.throwIfAborted()
      offset = seq
    }
    const entry = journalEntry(batch[seq - offset])
    if (!entry || entry.v !== ruleVersion) stopReplay()
    return replaying ? entry : undefined
  }
  const record = async (entry: JournalEntry) => {
    const position = seq++
    if (journal && !replaying)
      await journal.record(position, { ...entry, throttle: requests.snapshot() })
  }

  function checkpointDueNow() {
    // A small continued run saves its replayed state once, then follows the usual rule.
    const resumed = limit <= 25 && !replaying && replayedPages > 0 && saved < replayedPages
    if (!resumed && !checkpointDue(pages.length, saved, limit)) return false
    saved = pages.length
    return !replaying
  }

  const loadFallback =
    fallback &&
    (async () => {
      const extra = await fallback()
      signal.throwIfAborted()
      const stored = storedSitemap(extra)
      await record({ v: ruleVersion, sitemap: stored, fallback: true })
      signal.throwIfAborted()
      return stored
    })

  async function loadSitemap(read: () => Promise<SitemapResult>): Promise<SitemapResult> {
    const prior = await replayed()
    if (prior && 'sitemap' in prior && !('fallback' in prior)) {
      seq++
      return 'denied' in prior.sitemap
        ? prior.sitemap
        : { ...prior.sitemap, paths: new Set(prior.sitemap.paths) }
    }
    stopReplay()
    const extra = await read()
    signal.throwIfAborted()
    await record({ v: ruleVersion, sitemap: storedSitemap(extra) })
    return extra
  }

  // Bound retained language pairs before writing a checkpoint or keeping the page.
  let pairs = 0
  function limitAlternates(reply: Observation) {
    if (!reply.ok || !reply.analysis || reply.analysis === 'oversize') return
    const { signals, facts } = reply.analysis
    pairs += signals.pairs ?? signals.alternates?.size ?? 0
    if (pairs > 50_000 && signals.pairs) {
      signals.alternates = null
      if (facts.technical) facts.technical.incompleteAlternates = true
    }
  }

  async function applyObservation(
    path: string,
    host: string | undefined,
    reply: Observation,
    fromJournal: boolean,
  ) {
    checked++
    const { planned } = queue
    limitAlternates(reply)
    requests.completed(reply, fromJournal, planned)
    await record({
      v: ruleVersion,
      path,
      observation: encode(reply),
      checked: Math.min(checked, limit),
      planned,
    })
    signal.throwIfAborted()
    if (!reply.ok) return failures.refused(path, host, reply)
    if (reply.status === 204 && path === queue.first)
      return { ok: false, reason: 'unsupported' } as const
    failures.recovered(host)
    const facts = report.accept(path, reply, fromJournal)
    if (typeof facts === 'string') return { ok: false, reason: facts } as const
    if (path === '/' && sitemap && queue.canReadSitemap) {
      const extra = await loadSitemap(sitemap)
      if ('denied' in extra) return { ok: false, reason: 'denied' } as const
      queue.sitemap(extra, facts)
    }
    return 'next'
  }

  async function visit(path: string, index: number, prior: JournalEntry | undefined) {
    const host = splitKey(path).host
    if (queue.skipped(path)) {
      requests.forget(path)
      return 'next'
    }
    if (host && failures.retired(host)) {
      requests.forget(path)
      queue.note('skipped')
      return 'next'
    }
    const remaining = queue.remainingAfterCurrent(checked, pages.length, prior ? undefined : stopAt)
    if (remaining === undefined) return 'stop'
    const replay =
      prior && 'path' in prior && prior.path === path ? decode(prior.observation) : undefined
    if (replay) {
      requests.restore(prior?.throttle)
      return applyObservation(path, host, replay, true)
    }
    stopReplay()
    const reply = await requests.read(path, index, remaining, loadFallback)
    if (typeof reply !== 'string') return applyObservation(path, host, reply, false)
    if (reply === 'dropped') return 'next'
    if (reply === 'denied') return { ok: false, reason: reply } as const
    if (pages.length === 0) return { ok: false, reason: 'unreachable' } as const
    queue.note(reply)
    return 'stop'
  }

  try {
    // Only the queue order determines the report and journal, regardless of
    // which of the parallel requests completes first.
    for (const { path, index } of queue.paths()) {
      signal.throwIfAborted()
      if (progress && checkpointDueNow()) {
        await progress(report.snapshot(true))
        signal.throwIfAborted()
      }
      let prior = await replayed()
      if (prior && 'fallback' in prior) {
        requests.restore(prior.throttle)
        requests.fallBack(prior.sitemap)
        seq++
        if ('denied' in prior.sitemap) return { ok: false, reason: 'denied' } as const
        prior = await replayed()
      }
      const result = await visit(path, index, prior)
      if (result === 'stop') break
      if (result !== 'next') return result
    }
  } finally {
    await requests.finish()
  }

  if (queue.mode === 'sitemap' && !queue.sitemaps?.size) queue.note('skipped', true)
  const details = report.snapshot(false)
  // Without a further candidate the loop ends before its next checkpoint.
  // Save the finished report once if the rule is due. A copy keeps the result intact.
  if (progress && checkpointDue(pages.length, saved, limit)) {
    signal.throwIfAborted()
    await progress(structuredClone(details))
    signal.throwIfAborted()
  }
  return report.finish(details, requests)
}
