import type { HttpFacts, Observations, Rule } from '@crawlfoundry/contracts/evidence'

// Rule set 12. Plain http pages of the crawled hosts, as Google meets them through
// old links and bookmarks. The run asks the http address of each host's homepage and
// of the pages other pages link over http once (http-probe.ts) and stores the outcome
// on the https page (HttpFacts). Mixed content keeps its rule set 5 rule.
// - http_redirect_missing: the http address answers itself or leads to another http
//   address or website, so both versions stay reachable and compete in the index.
// - http_redirect_temporary: it reaches https only through a 302, 303 or 307, which
//   search engines may keep treating as the http address.
// - link_http_internal: the page links pages of the site itself over http, which
//   costs a redirect per click and keeps the http address alive.
export function twelve(f: Observations, add: (rule: Rule) => void) {
  const state = f.http?.state
  if (state === 'served' || state === 'elsewhere') add('http_redirect_missing')
  if (state === 'temporary') add('http_redirect_temporary')
  if (f.links?.http) add('link_http_internal')
}

// One answer of a probe: its status and, for a redirect, the Location.
export type HttpHop = { status: number; location?: string | undefined }
const permanent = new Set([301, 308])
const redirect = new Set([301, 302, 303, 307, 308])
// Hops a probe follows while the chain stays on plain http of the run's hosts.
export const httpHopLimit = 3

// The outcome of the hops of one probe. `next` names the further http address to ask
// when the chain continues on plain http of a crawled host (for example the www
// twin), `state` the final outcome otherwise. `site` decides whether a host belongs
// to the website (the run's hosts and their www twins).
export function httpStep(
  url: string,
  hops: readonly HttpHop[],
  site: (host: string) => boolean,
  confirmed?: (target: URL) => boolean | undefined,
): { state: HttpFacts; next?: never } | { next: string; state?: never } {
  const last = hops.at(-1)
  if (!last) return { state: { state: 'unverified' } }
  const first = hops[0]?.status ?? last.status
  const open = { state: { state: 'unverified', status: first } } as const
  if (!redirect.has(last.status))
    return last.status === 200 ? { state: { state: 'served', status: first } } : open
  const target = last.location ? URL.parse(last.location, url) : null
  if (!target || target.username || target.password || target.port) return open
  if (!['https:', 'http:'].includes(target.protocol)) return open
  const elsewhere = { state: { state: 'elsewhere', status: first } } as const
  if (!site(target.hostname)) return elsewhere
  if (target.protocol === 'http:') return hops.length < httpHopLimit ? { next: target.href } : open
  const initial = new URL(url)
  const match = confirmed
    ? confirmed(target)
    : target.pathname === initial.pathname && target.search === initial.search
  if (match === undefined) return open
  if (!match) return elsewhere
  const temporary = hops.find((hop) => !permanent.has(hop.status))
  return { state: { state: temporary ? 'temporary' : 'redirect', status: temporary?.status ?? first } }
}
