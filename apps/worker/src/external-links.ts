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

type ReuseScope = {
  organizationId: string
  workspaceId: string
  approvalId: string
  revision: string
  authorize: () => Promise<boolean>
  fresh: boolean
}
// Only successes can be reused. A later check replaces or invalidates the entry.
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
  if (!tenant) return
  const key = reuseKey(tenant, url)
  reused.delete(key)
  if (result.state !== 'ok') return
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
// Refusals, timeouts and refused addresses leave a target unverified, never
// broken. A silent target is asked once more at the end with a longer timeout.
// Stop on the first denial (a revoked permission or a fetch service without link checks), the rest stays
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
  reuse?: ReuseScope,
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
  signal.throwIfAborted()
  const tenant =
    reuse && JSON.stringify([reuse.organizationId, reuse.workspaceId, reuse.approvalId, reuse.revision])
  if (reuse && !(await reuse.authorize())) return outcome()
  signal.throwIfAborted()
  for (const url of chosen) {
    if (reuse?.fresh) break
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
    const visited = new Set<string>()
    let current = url
    let permanent = false
    let first = 0
    for (let hop = 0; hop <= externalLinkHops; hop++) {
      if (denied || budget.aborted) return { state: 'unverified' }
      visited.add(current)
      const parsed = new URL(current)
      const path = current.slice(parsed.origin.length)
      const limit = AbortSignal.any([budget, AbortSignal.timeout(timeout)])
      const reply = await fetch({ origin: parsed.origin, run, path, resource: 'link' }, limit).catch(
        () => ({ ok: false, reason: 'unreachable' }) as const,
      )
      signal.throwIfAborted()
      if (!reply.ok) {
        if (reply.reason === 'denied') denied = true
        if (reply.reason === 'dns') return { state: 'unverified', reason: 'dns' }
        if (reply.reason === 'robots')
          return { state: 'unverified', reason: reply.unreadable ? 'policy' : 'robots' }
        if (hop > 0) return { state: 'unverified', reason: 'open' }
        const silent = ['unreachable', 'busy', 'throttled'].includes(reply.reason)
        return silent ? { state: 'unverified', retry: true } : { state: 'unverified' }
      }
      const status = reply.status
      if (status >= 300 && status < 400) {
        if (hop === 0) {
          first = status
          permanent = status === 301 || status === 308
        }
        if (![301, 302, 303, 307, 308].includes(status) || reply.unclearLocation)
          return { state: 'unverified', reason: 'open', status }
        if (!reply.location?.trim()) return { state: 'broken', reason: 'missing', status }
        const next = URL.parse(reply.location, current)
        const nextPath = next && linkPath(next.href, next.origin)
        if (
          !next ||
          !nextPath ||
          !LinkOrigin.safeParse(next.origin).success ||
          next.origin.length + nextPath.length > externalUrlBytes
        )
          return { state: 'unverified', reason: 'open', status }
        current = next.origin + nextPath
        if (visited.has(current)) return { state: 'broken', reason: 'loop', status }
        continue
      }
      if (status < 200 || [400, 401, 403, 405, 429, 503, 999].includes(status))
        return {
          state: 'unverified',
          ...(status <= 599 && { status }),
          ...(hop > 0 && { reason: 'open' as const }),
        }
      if (status >= 400) return { state: 'broken', status }
      return permanent ? { state: 'redirect', status: first } : { state: 'ok', status }
    }
    return { state: 'unverified', reason: 'open', status: first }
  }
  const retries: string[] = []
  const check = async (url: string, timeout: number, last: boolean) => {
    const { retry, ...answer } = await one(url, timeout)
    const result = { ...answer, measuredAt: Date.now() }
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
