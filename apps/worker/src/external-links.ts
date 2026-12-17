import type { CrawlData } from '@crawlfoundry/contracts/evidence'
import {
  LinkOrigin,
  externalLinkHops,
  externalLinkHosts,
  externalLinkLimit,
  externalLinkTimeout,
  externalLinkWindow,
  externalUrlBytes,
  linkPath,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import { applyExternal, type ExternalResult } from '@crawlfoundry/core/worker'

// Rule set 10. Checks each distinct external link target of a run once, in page order
// up to externalLinkLimit, ten hosts at a time and one request at a time per host
// (the gateway paces each host to one request per second). A redirect is followed as
// a new, separately validated job for up to externalLinkHops hops. 401, 403, 429,
// 503, timeouts and refused addresses leave a target unverified, never broken. A
// missing public address is broken. The checks end with the shared window, the
// run's stop time or the first denial (a revoked permission or a fetch service
// without link checks), the rest stays unverified. A denial never sends another
// request, and publication checks the permission again. Cancelling the run throws.
// `progress` hears the checked and chosen targets once at the start and after each.
export async function externalStatus(
  run: string,
  details: CrawlData,
  targets: readonly (readonly string[])[],
  fetch: FetchPage,
  signal: AbortSignal,
  stopAt?: number,
  progress?: (checked: number, total: number) => void,
): Promise<CrawlData> {
  const chosen: string[] = []
  const seen = new Set<string>()
  for (const list of targets)
    for (const url of list) {
      if (seen.has(url)) continue
      seen.add(url)
      if (chosen.length < externalLinkLimit) chosen.push(url)
    }
  if (!chosen.length) return applyExternal(details, targets, new Map())
  progress?.(0, chosen.length)
  const window = Math.max(0, Math.min(externalLinkWindow, (stopAt ?? Infinity) - Date.now()))
  const budget = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, window))])
  const byHost = new Map<string, string[]>()
  for (const url of chosen) {
    const origin = new URL(url).origin
    byHost.set(origin, [...(byHost.get(origin) ?? []), url])
  }
  const results = new Map<string, ExternalResult>()
  let denied = false
  const one = async (url: string): Promise<ExternalResult> => {
    let current = url
    let permanent = false
    let first = 0
    for (let hop = 0; hop <= externalLinkHops; hop++) {
      const parsed = new URL(current)
      const path = current.slice(parsed.origin.length)
      const limit = AbortSignal.any([budget, AbortSignal.timeout(externalLinkTimeout * 2)])
      const reply = await fetch({ origin: parsed.origin, run, path, resource: 'link' }, limit).catch(
        () => ({ ok: false, reason: 'unreachable' }) as const,
      )
      signal.throwIfAborted()
      if (!reply.ok) {
        if (reply.reason === 'denied') denied = true
        // No public address: nobody can open the link.
        return reply.reason === 'dns' ? { state: 'broken' } : { state: 'unverified' }
      }
      const status = reply.status
      if (status >= 300 && status < 400) {
        if (hop === 0) {
          first = status
          permanent = status === 301 || status === 308
        }
        const next = reply.location && URL.parse(reply.location, current)
        const nextPath = next && linkPath(next.href, next.origin)
        if (
          !next ||
          !nextPath ||
          !LinkOrigin.safeParse(next.origin).success ||
          next.origin.length + nextPath.length > externalUrlBytes
        )
          return permanent ? { state: 'redirect', status: first } : { state: 'unverified', status }
        current = next.origin + nextPath
        continue
      }
      if (status === 401 || status === 403 || status === 429 || status === 503)
        return { state: 'unverified', status }
      if (status >= 400) return { state: 'broken', status }
      return permanent ? { state: 'redirect', status: first } : { state: 'ok', status }
    }
    // Too many hops: a permanent first hop is still worth updating.
    return permanent ? { state: 'redirect', status: first } : { state: 'unverified' }
  }
  const hosts = [...byHost.values()]
  const worker = async () => {
    for (let next = hosts.shift(); next; next = hosts.shift())
      for (const url of next) {
        if (denied || budget.aborted) return
        results.set(url, await one(url))
        progress?.(results.size, chosen.length)
        if (denied) return
      }
  }
  await Promise.all(Array.from({ length: Math.min(externalLinkHosts, hosts.length) }, worker))
  signal.throwIfAborted()
  return applyExternal(details, targets, results)
}
