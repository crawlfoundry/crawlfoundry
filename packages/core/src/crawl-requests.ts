import { setTimeout as delay } from 'node:timers/promises'
import {
  crawlPulseEvery,
  crawlSeriesPoints,
  type CrawlPulse,
  type CrawlSeriesPoint,
} from '@crawlfoundry/contracts/audit-crawl-log'
import {
  crawlConnections,
  throttlePauseLimit,
  withinCrawl,
  type FetchPage,
  type Fetched,
} from '@crawlfoundry/contracts/fetch'
import { hostKey, splitKey } from '@crawlfoundry/contracts/site-hosts'
import { analyze, PageBudgetExceeded, type SiteScope } from './rules.ts'
import type { Analysis, Observation, StoredSitemap, ThrottleState } from './crawl-journal.ts'
import type { CrawlQueue } from './crawl-queue.ts'
import type { Discovery } from './crawl.ts'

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

type Refusal = Fetched & { ok: false }
export function networkFailure(reason: Refusal['reason']) {
  return reason === 'unreachable' || reason === 'dns' || reason === 'busy'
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

export function crawlRequests(
  origin: string,
  run: string,
  fetch: FetchPage,
  signal: AbortSignal,
  discovery: Discovery,
  queue: CrawlQueue,
) {
  const { scope, hosts, stopAt } = discovery
  const pauses = discovery.retries ?? retryPauses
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

  function observe(reply: Fetched & { ok: true }, at: number, ms: number, tries: number): Observation {
    let analysis: Analysis | 'oversize' | undefined
    let resources: unknown
    const page = located(reply.path)
    if (reply.status === 200 && withinCrawl(scope, page.path) && !queue.visited.has(reply.path)) {
      try {
        analysis = analyze(reply.html, page.origin, page.path, {
          robots: reply.robots,
          scope,
          site: page.site,
          headLinks: reply.headLinks,
          mobileTarget:
            'mobileTarget' in reply && typeof reply.mobileTarget === 'string'
              ? reply.mobileTarget
              : undefined,
          inspect: (tree) => {
            // Additional hosts do not contribute to the performance sample.
            if (!page.host) resources = discovery.measure?.(reply.path, reply.html, tree)
          },
        })
        // Response time and security headers belong to the measured page.
        const technical = analysis.facts.technical
        if (technical) {
          technical.elapsed = Math.min(86_400_000, reply.elapsed ?? ms)
          if (reply.headers !== undefined) technical.headers = reply.headers
          if (reply.response) {
            technical.response = reply.response
            if (reply.response.decodedBytes !== undefined) technical.bytes = reply.response.decodedBytes
          }
        }
      } catch (error) {
        if (!(error instanceof PageBudgetExceeded)) throw error
        analysis = 'oversize'
      }
    }
    const { path: final, status, redirects: hops } = reply
    return {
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

  // Rate limits: the current number of parallel requests, the pauses of this mode
  // and of the run, the doubling backoff and the answers since the last limit.
  const parallel = Math.max(1, Math.floor(discovery.parallel ?? 1))
  const pauseBudget = discovery.pauseBudget ?? throttleBudget
  let window = parallel
  let phasePaused = 0
  let paused = 0
  let throttled = 0
  let known = true
  function restore(state: ThrottleState | undefined) {
    if (!state) {
      // A legacy entry cannot prove how much time is left in this mode.
      known = false
      phasePaused = pauseBudget
      queue.limited = true
      return
    }
    paused = Math.max(paused, state.paused)
    throttled = Math.max(throttled, state.throttled)
    phasePaused = Math.max(phasePaused, state.phasePaused)
  }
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

  function completed(observed: Observation, fromJournal: boolean, planned: number) {
    if (!observed.ok) outcomes.failed++
    else if (observed.status >= 400) outcomes.errors++
    else if (observed.redirects > 0) outcomes.redirected++
    else outcomes.ok++
    // A replayed failure carries no time. Its counts join the next point.
    const done = observed.ok && observed.at !== undefined ? observed.at + (observed.ms ?? 0) : undefined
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

  // Only called on a fresh fetch after replay has ended. The current page
  // already reserves its slots in both the request and report budgets.
  function prefetch(from: number, remaining: number) {
    if (window < 2 || Date.now() < resumeAt) return
    if (stopAt !== undefined && Date.now() >= stopAt) return
    for (let at = from; inflight.size < window - 1 && inflight.size < remaining; at++) {
      const next = queue.at(at)
      if (next === undefined) break
      if (queue.skipped(next) || inflight.has(next)) continue
      inflight.set(next, request(next))
    }
  }

  function fallBack(extra: StoredSitemap) {
    fellBack = true
    phasePaused = 0
    window = 1
    queue.fallBack(extra)
  }

  function throttle(reply: Refusal, tries: number) {
    // A strict crawl delay only paces. It never uses the rate limit budget.
    streak = 0
    brake = reply.paced ? 'crawl_delay' : 'rate_limit'
    window = reply.paced ? 1 : Math.max(1, Math.floor(window / 2))
    const now = Date.now()
    const wait = Math.min(throttlePauseLimit, reply.retryAfter ?? 1000)
    if (!reply.paced) throttled++
    if (stopAt !== undefined && now + wait >= stopAt) return 'time'
    // One persistent 429 or 503 is an error page while the mode has budget.
    if (reply.status && tries >= pathThrottleTries && phasePaused + wait <= pauseBudget)
      return { status: reply.status }
    if (!reply.paced) {
      if (phasePaused + wait > pauseBudget || tries >= throttleTries) return 'throttled'
      phasePaused += wait
      paused += wait
    }
    resumeAt = now + wait
    return { wait }
  }

  function recover() {
    if (++streak >= recoverAfter && window < (fellBack ? 1 : parallel)) {
      window++
      streak = 0
    }
  }

  async function read(
    path: string,
    index: number,
    remaining: number,
    fallback: (() => Promise<StoredSitemap>) | undefined,
  ): Promise<Observation | 'dropped' | 'time' | 'throttled' | 'denied'> {
    let retries = 0
    for (let tries = 1; ; tries++) {
      const pending = inflight.get(path) ?? request(path)
      inflight.delete(path)
      prefetch(index + 1, remaining)
      const { reply, at, ms } = await pending
      signal.throwIfAborted()
      if (reply.ok) {
        recover()
        return observe(reply, at, ms, tries)
      }
      if (reply.reason === 'throttled') {
        const action = throttle(reply, tries)
        if (action === 'time') return action
        if (action === 'throttled') {
          if (queue.mode !== 'links' || !fallback) return action
          const extra = await fallback()
          fallBack(extra)
          if ('denied' in extra) return 'denied'
          if (queue.skipped(path)) return 'dropped'
          continue
        }
        if ('status' in action)
          return { ok: true, path, status: action.status, redirects: 0, at, ms, tries }
        await delay(action.wait, undefined, { signal })
        continue
      }
      recover()
      const pause = pauses[retries]
      if (
        !networkFailure(reply.reason) ||
        pause === undefined ||
        (stopAt !== undefined && Date.now() + pause >= stopAt)
      )
        return {
          ok: false,
          reason: reply.reason,
          ...(reply.unreadable && { unreadable: true as const }),
          ...(reply.redirectCause && { redirectCause: reply.redirectCause }),
        }
      retries++
      await delay(pause, undefined, { signal })
    }
  }

  async function finish() {
    ahead.abort()
    clearInterval(timer)
    // The last live state shows the finished page crawl, so a later phase such as
    // the external link checks starts from final counts. Nothing after the return.
    await pulsing
    if (!signal.aborted) beat()
    await pulsing
  }

  return {
    read,
    fallBack,
    completed,
    forget: (path: string) => inflight.delete(path),
    finish,
    restore,
    snapshot: () => ({ paused, throttled, phasePaused }),
    get paused() {
      return known ? paused : null
    },
    get throttled() {
      return known ? throttled : null
    },
  }
}
