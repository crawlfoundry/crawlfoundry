import { createHash } from 'node:crypto'
import type { CrawlData } from '@crawlfoundry/contracts/evidence'
import {
  LinkOrigin,
  externalLinkHops,
  externalLinkHosts,
  externalLinkLimit,
  externalLinkRetryTimeout,
  externalLinkReuse,
  externalLinkTimeout,
  externalLinkWindow,
  externalUrlBytes,
  linkPath,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import type { ExternalTargets } from '@crawlfoundry/contracts/external-links'
import { applyExternal, externalTargets, type ExternalResult } from '@crawlfoundry/core/worker'

// Definite answers of earlier runs, per organization, in this worker's memory only.
// The key is a hash of organization and address, so the map holds no addresses.
// Unverified targets are never reused: the next run asks them again.
const reuseLimit = 50_000
const reused = new Map<string, { result: ExternalResult; until: number }>()
const reuseKey = (tenant: string, url: string) =>
  createHash('sha256').update(tenant).update('\0').update(url).digest('base64url')
function recall(tenant: string | undefined, url: string) {
  if (!tenant) return undefined
  const key = reuseKey(tenant, url)
  const hit = reused.get(key)
  if (hit && hit.until > Date.now()) return hit.result
  if (hit) reused.delete(key)
  return undefined
}
function remember(tenant: string | undefined, url: string, result: ExternalResult) {
  if (!tenant || result.state === 'unverified') return
  const key = reuseKey(tenant, url)
  reused.delete(key)
  reused.set(key, { result, until: Date.now() + externalLinkReuse })
  // The oldest entry leaves first. Map keeps insertion order.
  while (reused.size > reuseLimit) reused.delete(reused.keys().next().value!)
}
// Test hook: forgets every reused answer.
export function forgetExternalStatus() {
  reused.clear()
}

// Rule set 10. Checks each distinct external link target of a run once, in page order
// up to externalLinkLimit, externalLinkHosts hosts at a time with the hosts that have
// the most targets first, and one request at a time per host (the gateway paces each
// host from one request per second up to externalLinkRate, see fetch.ts). A redirect
// is followed as a new, separately validated job for up to externalLinkHops hops.
// 401, 403, 429, 503, timeouts and refused addresses leave a target unverified, never
// broken. A missing public address is broken. A target without any answer (timeout,
// busy or paused host) is asked once more at the end with a longer timeout. Definite
// answers of the same organization from the last externalLinkReuse are reused without
// a request. The checks end with the shared window, the run's stop time or the first
// denial (a revoked permission or a fetch service without link checks), the rest stays
// unverified. A denial never sends another request, and publication checks the
// permission again. Cancelling the run throws.
// `progress` hears the checked and chosen targets once at the start and after each.
export async function externalStatus(
  run: string,
  details: CrawlData,
  targets: readonly (readonly string[])[],
  fetch: FetchPage,
  signal: AbortSignal,
  stopAt?: number,
  progress?: (checked: number, total: number) => void,
  // The organization of the run. Without it nothing is reused.
  tenant?: string,
): Promise<{ details: CrawlData; external: ExternalTargets }> {
  const chosen: string[] = []
  const seen = new Set<string>()
  for (const list of targets)
    for (const url of list) {
      if (seen.has(url)) continue
      seen.add(url)
      if (chosen.length < externalLinkLimit) chosen.push(url)
    }
  const results = new Map<string, ExternalResult>()
  const outcome = () => ({
    details: applyExternal(details, targets, results),
    external: externalTargets(targets, results),
  })
  if (!chosen.length) return outcome()
  for (const url of chosen) {
    const known = recall(tenant, url)
    if (known) results.set(url, known)
  }
  progress?.(results.size, chosen.length)
  const window = Math.max(0, Math.min(externalLinkWindow, (stopAt ?? Infinity) - Date.now()))
  const budget = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, window))])
  const byHost = new Map<string, string[]>()
  for (const url of chosen) {
    if (results.has(url)) continue
    const origin = new URL(url).origin
    const list = byHost.get(origin)
    if (list) list.push(url)
    else byHost.set(origin, [url])
  }
  let denied = false
  // retry: no answer at all, worth one more request at the end.
  const one = async (url: string, timeout: number): Promise<ExternalResult & { retry?: true }> => {
    let current = url
    let permanent = false
    let first = 0
    for (let hop = 0; hop <= externalLinkHops; hop++) {
      const parsed = new URL(current)
      const path = current.slice(parsed.origin.length)
      const limit = AbortSignal.any([budget, AbortSignal.timeout(timeout)])
      const reply = await fetch({ origin: parsed.origin, run, path, resource: 'link' }, limit).catch(
        () => ({ ok: false, reason: 'unreachable' }) as const,
      )
      signal.throwIfAborted()
      if (!reply.ok) {
        if (reply.reason === 'denied') denied = true
        // No public address: nobody can open the link.
        if (reply.reason === 'dns') return { state: 'broken' }
        const silent = ['unreachable', 'busy', 'throttled'].includes(reply.reason)
        return silent && hop === 0 ? { state: 'unverified', retry: true } : { state: 'unverified' }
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
  const retries: string[] = []
  const check = async (url: string, timeout: number, last: boolean) => {
    const { retry, ...result } = await one(url, timeout)
    if (retry && !last && !budget.aborted) retries.push(url)
    results.set(url, result)
    remember(tenant, url, result)
    progress?.(results.size, chosen.length)
  }
  const pass = async (hosts: string[][], timeout: number, last: boolean) => {
    const worker = async () => {
      for (let next = hosts.shift(); next; next = hosts.shift())
        for (const url of next) {
          if (denied || budget.aborted) return
          await check(url, timeout, last)
          if (denied) return
        }
    }
    await Promise.all(Array.from({ length: Math.min(externalLinkHosts, hosts.length) }, worker))
  }
  // A host with many targets takes longest at its own pace, so it starts first.
  await pass(
    [...byHost.values()].sort((a, b) => b.length - a.length),
    externalLinkTimeout,
    false,
  )
  if (retries.length && !denied && !budget.aborted) {
    const again = new Map<string, string[]>()
    for (const url of retries) {
      const origin = new URL(url).origin
      again.set(origin, [...(again.get(origin) ?? []), url])
    }
    await pass([...again.values()], externalLinkRetryTimeout, true)
  }
  signal.throwIfAborted()
  return outcome()
}
