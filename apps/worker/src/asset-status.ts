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

// Adds the HTTP status of stored local image, script and style files. Only an exact,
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
): Promise<CrawlData | null> {
  const until = Date.now() + assetRequestWindow
  const budget = AbortSignal.any([signal, AbortSignal.timeout(assetRequestWindow)])
  const pages = new Map(details.pages.map((page) => [page.path, page.status]))
  // The gateway admits one request per decoded NFC file. A visited page or an earlier
  // request under another spelling blocks a further request, which then stays unknown.
  const claimed = new Set(details.pages.map((page) => assetKey(page.path)))
  const statuses = new Map<string, number | null>()
  let requested = 0
  let stopped = false
  for (const page of details.pages)
    for (const { path } of page.facts?.relations?.assets ?? []) {
      if (statuses.has(path)) continue
      let status: number | null = null
      if (AssetRequestPath.safeParse(path).success && withinCrawl(scope, path)) {
        const measured = pages.get(path)
        const key = assetKey(path)
        if (measured !== undefined) status = measured
        else if (!claimed.has(key) && !stopped && requested < assetRequestLimit && Date.now() < until) {
          requested++
          claimed.add(key)
          signal.throwIfAborted()
          // An adapter that throws on the resource deadline counts as unreachable.
          const reply = await fetch({ origin, run, path, resource: 'asset' }, budget).catch(
            () => ({ ok: false, reason: 'unreachable' }) as const,
          )
          signal.throwIfAborted()
          if (!reply.ok) {
            if (reply.reason === 'denied') return null
            stopped = ['unreachable', 'busy', 'interrupted'].includes(reply.reason)
          } else if (
            reply.asset === true &&
            reply.path === path &&
            reply.redirects === 0 &&
            reply.html === '' &&
            !reply.csp &&
            !reply.robots
          )
            status = reply.status
        }
      }
      statuses.set(path, status)
    }
  return {
    ...details,
    pages: details.pages.map((page) => {
      const relations = page.facts?.relations
      if (!page.facts || !relations?.assets) return page
      const assets = relations.assets.map((asset) => ({
        ...asset,
        httpStatus: statuses.get(asset.path) ?? null,
      }))
      return { ...page, facts: { ...page.facts, relations: { ...relations, assets } } }
    }),
  }
}
