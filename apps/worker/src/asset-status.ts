import { setTimeout as wait } from 'node:timers/promises'
import type { AssetProof } from '@crawlfoundry/contracts/page-relations'
import { check } from '@crawlfoundry/core/worker'
import type { CrawlData } from '@crawlfoundry/contracts/evidence'
import {
  AssetRequestPath,
  assetKey,
  assetRequestLimit,
  assetRequestWindow,
  withinCrawl,
  type CrawlScope,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'

// Adds the status and header measurements of local images, scripts and styles. Only an exact,
// unredirected status reply marked as an asset counts. Anything unmeasured stays null and
// is never shown as a success or a 404. Each file is requested at most once, a page status
// is reused, and failures are cached as well. The checks share the global audit deadline
// and end within the shared resource window. The end of that window or an interrupted
// resource request only leaves the remaining files unknown. Cancelling the run throws.
// Returns null after a denial, so a revoked permission ends the run as before.
export async function assetStatus(
  origin: string,
  run: string,
  details: CrawlData,
  fetch: FetchPage,
  signal: AbortSignal,
  scope?: CrawlScope,
  // The crawl's stop time. The checks end there too, so publication keeps its reserve.
  stopAt?: number,
): Promise<CrawlData | null> {
  const window = Math.max(0, Math.min(assetRequestWindow, (stopAt ?? Infinity) - Date.now()))
  const until = Date.now() + window
  const budget = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, window))])
  // Files of further hosts (plan 13a) stay unchecked: the checks ask the run's origin.
  const own = details.pages.filter((page) => !page.host)
  const pages = new Map(own.map((page) => [page.path, page.status]))
  // The gateway admits one request per decoded NFC file. A visited page or an earlier
  // request under another spelling blocks a further request, which then stays unknown.
  const claimed = new Set(own.map((page) => assetKey(page.path)))
  type Result = Pick<AssetProof, 'httpStatus' | 'unchecked' | 'bytes' | 'delivery'>
  const results = new Map<string, Result>()
  let requested = 0
  let misses = 0
  let stopped: Result['unchecked']
  let resumeAt = 0
  async function measure(path: string): Promise<Result | null> {
    const unknown = { httpStatus: null, unchecked: 'unreachable' } as const
    if (!AssetRequestPath.safeParse(path).success || !withinCrawl(scope, path)) return unknown
    const measured = pages.get(path)
    if (measured !== undefined) return { httpStatus: measured }
    const key = assetKey(path)
    if (claimed.has(key)) return unknown
    if (stopped) return { httpStatus: null, unchecked: stopped }
    if (requested >= assetRequestLimit || Date.now() >= until)
      return { httpStatus: null, unchecked: 'limit' }
    if (resumeAt >= until) return { httpStatus: null, unchecked: 'throttled' }
    const delay = resumeAt - Date.now()
    if (delay > 0) await wait(delay, undefined, { signal: budget }).catch(() => undefined)
    signal.throwIfAborted()
    if (budget.aborted || Date.now() >= until) return { httpStatus: null, unchecked: 'limit' }
    requested++
    claimed.add(key)
    const reply = await fetch({ origin, run, path, resource: 'asset' }, budget).catch(
      () => ({ ok: false, reason: 'unreachable' }) as const,
    )
    signal.throwIfAborted()
    if (!reply.ok) {
      if (reply.reason === 'denied') return null
      misses = ['unreachable', 'busy'].includes(reply.reason) ? misses + 1 : 0
      if (reply.reason === 'interrupted' || misses >= 5) stopped = 'unreachable'
      if (reply.reason === 'throttled') resumeAt = Date.now() + (reply.retryAfter ?? 0)
      return {
        httpStatus: null,
        unchecked:
          (reply.reason === 'robots' && !reply.unreadable) || reply.reason === 'throttled'
            ? reply.reason
            : 'unreachable',
      }
    }
    misses = 0
    if (
      !reply.asset ||
      reply.path !== path ||
      reply.redirects ||
      reply.html !== '' ||
      reply.csp ||
      reply.robots
    )
      return unknown
    if (reply.status !== 200) return { httpStatus: reply.status }
    return {
      httpStatus: reply.status,
      ...(reply.delivery && { delivery: reply.delivery }),
      ...(reply.assetBytes !== undefined && { bytes: reply.assetBytes }),
    }
  }
  // A cut query cannot borrow a result from another variant of the same path.
  for (const page of own)
    for (const file of page.facts?.relations?.assets ?? [])
      if (file.variant) results.set(file.path, { httpStatus: null })
  for (const candidate of [false, true]) {
    for (const page of own) {
      for (const file of page.facts?.relations?.assets ?? []) {
        if ((file.kind === 'image' && !!file.candidate) !== candidate) continue
        const { path } = file
        if (results.has(path)) continue
        const result = await measure(path)
        if (!result) return null
        results.set(path, result)
      }
    }
  }
  return {
    ...details,
    pages: details.pages.map((page) => {
      const relations = page.facts?.relations
      if (!page.facts || !relations?.assets || page.host) return page
      const assets = relations.assets.map((asset) => ({ ...asset, ...results.get(asset.path) }))
      const facts = { ...page.facts, relations: { ...relations, assets } }
      return { ...page, facts, issues: check(facts, details.ruleVersion) }
    }),
  }
}
