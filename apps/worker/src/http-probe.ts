import type { CrawlData, HttpFacts } from '@crawlfoundry/contracts/evidence'
import { pageLink, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { hostKey } from '@crawlfoundry/contracts/site-hosts'
import { applyHttp, httpStep, type HttpHop } from '@crawlfoundry/core/worker'

// Rule set 12. Plain http addresses a run asks at most, and how long the check may take.
export const httpProbeLimit = 100
export const httpProbeWindow = 60_000

// Asks the plain http address of each crawled host's homepage and of the pages other
// pages link over http, once each, through the same fetch path as the crawl: the
// gateway checks permission, robots.txt of the http host, public DNS and the pinned
// address for every hop. A hop to another http address of the website is followed
// as a new request (httpHopLimit). The outcome lands on the https page of the report
// with the same host and path. Pages missing from the report are not asked. A denial
// ends the check and leaves the remaining pages without http facts: a gateway bound to
// one https origin (scheduled public runs) refuses every probe, and a revoked
// permission still ends the run in the next phase or at publication.
export async function httpStatus(
  run: string,
  // The run's own https origin and the further https hosts of the report.
  origin: string,
  details: CrawlData,
  // Absolute plain http addresses of the website the crawled pages link.
  linked: readonly string[],
  fetch: FetchPage,
  signal: AbortSignal,
  stopAt?: number,
): Promise<CrawlData> {
  const own = new URL(origin).hostname
  const bare = own.replace(/^www\./, '')
  const hosts = details.hosts ?? []
  const site = (host: string) => host === bare || host === 'www.' + bare || hosts.includes(host)
  // The report index of each page by host and path, keyed like the crawl.
  const index = new Map<string, number>()
  details.pages.forEach((page, at) => {
    index.set(hostKey(page.host ? hosts[page.host - 1] : undefined, page.path), at)
  })
  // The report page an http address stands for, or undefined.
  const pageOf = (url: URL) => {
    const path = pageLink(url.pathname + url.search, url.origin, '/')
    if (!path) return undefined
    const host =
      url.hostname === own || url.hostname === (own === bare ? 'www.' + bare : bare)
        ? undefined
        : hosts.includes(url.hostname)
          ? url.hostname
          : null
    return host === null ? undefined : index.get(hostKey(host, path))
  }
  const wanted = new Map<number, string>()
  for (const host of [own, ...hosts]) {
    const at = pageOf(new URL('http://' + host + '/'))
    if (at !== undefined) wanted.set(at, 'http://' + host + '/')
  }
  for (const href of linked) {
    if (wanted.size >= httpProbeLimit) break
    const url = URL.parse(href)
    if (!url || url.protocol !== 'http:' || url.port || !site(url.hostname)) continue
    const at = pageOf(url)
    if (at !== undefined && !wanted.has(at)) wanted.set(at, url.href)
  }
  if (!wanted.size) return details
  const window = Math.max(0, Math.min(httpProbeWindow, (stopAt ?? Infinity) - Date.now()))
  const budget = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, window))])
  const results = new Map<number, HttpFacts>()
  let refused = false
  for (const [at, start] of wanted) {
    if (budget.aborted || refused) break
    let current = start
    const hops: HttpHop[] = []
    const visited = new Set<string>()
    for (;;) {
      const url = new URL(current)
      url.hash = ''
      if (visited.has(url.href)) {
        results.set(at, { state: 'unverified' })
        break
      }
      visited.add(url.href)
      const reply = await fetch(
        { origin: url.origin, run, path: url.pathname + url.search, resource: 'probe' },
        budget,
      ).catch(() => ({ ok: false, reason: 'unreachable' }) as const)
      signal.throwIfAborted()
      if (!reply.ok) {
        if (reply.reason === 'denied') {
          refused = true
          break
        }
        // robots.txt of the http host, a timeout or a busy host: nothing is known.
        results.set(at, { state: 'unverified' })
        break
      }
      hops.push({ status: reply.status, location: reply.location })
      const step = httpStep(current, hops, site, (target) => {
        const destination = pageOf(target)
        if (destination === undefined) return undefined
        const page = details.pages[destination]
        if (!page || target.hostname !== (page.host ? hosts[page.host - 1] : own)) return undefined
        return destination === at && page.status === 200
      })
      if (step.next === undefined) {
        results.set(at, step.state)
        break
      }
      current = step.next
    }
  }
  signal.throwIfAborted()
  return applyHttp(details, results)
}
