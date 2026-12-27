import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import {
  FetchJob,
  HttpsProfile,
  PublicHttpsProfile,
  publicLifetime,
  PreviewOrigin,
  PublicHttpsOrigin,
  assetKey,
  assetRequestLimit,
  assetRequestWindow,
  hostConnections,
  hostRate,
  includeExempt,
  LinkOrigin,
  PlainHttpOrigin,
  externalLinkRate,
  throttlePauseLimit,
  localLink,
  pageLink,
  withinCrawl,
  previewNetwork,
  verificationPath,
  type Fetched,
  type FetchPage,
  type Permit,
} from '@crawlfoundry/contracts/fetch'
import { isIPv4 } from 'node:net'
import {
  GatewayConfig,
  PublicHttpsNetwork,
  SiteCrawlNetwork,
  fixedResolver,
  selectAddress,
  selectPublicAddress,
  type Resolve,
} from './targets.ts'
import { type Send, type Reply, Refused, redirectCodes, pinnedRequest } from './http.ts'
import { isolatedNetwork, verifyPublicIsolation, verifySiteIsolation } from './network.ts'
import { robots } from './robots.ts'
import { logRecord } from '@crawlfoundry/contracts/log-record'

export { verifyPublicIsolation, verifySiteIsolation }
export { readResponse } from './http.ts'
type Site = { profile: HttpsProfile; contact?: never } | { profile: PublicHttpsProfile; contact: string }
// external: a public host with a request pool. files: the owner file check is allowed.
// accepts: the job binding this gateway serves. expiresAt bounds every request.
// Why a site crawl refused a request, with the origin it concerns. dns_private:
// DNS named no usable public IPv4 address. redirect_away: a redirect left the
// origin, origin is its target (none for an invalid address).
export type SiteNotice = {
  code: 'isolation' | 'dns_failed' | 'dns_private' | 'redirect_away'
  origin?: string | undefined
}
type Scope = {
  ready: () => boolean
  external: boolean
  files: boolean
  contact?: string | undefined
  expiresAt?: number
  accepts: (binding: FetchJob['binding']) => boolean
  // Site crawls name DNS and redirect failures and report them to the service log.
  explain?: (notice: SiteNotice) => void
  // Rule set 10. A pool for one external link host: status checks only, no robots.txt.
  links?: true
}
type Transport = { isolated: () => void; resolve: Resolve; send: Send }
export type HttpsGateway = { profile: Site['profile']; ready: () => boolean; fetchPage: FetchPage }
export type SiteGateway = { site: true; ready: () => boolean; fetchPage: FetchPage }

// The HTTPS endpoint and authoritative DNS server are peers on one gatewayless
// segment. Neither their addresses nor the network policy come from a fetch job.
export function httpsGateway(input: HttpsProfile, transport?: Transport): HttpsGateway {
  const profile = Object.freeze(HttpsProfile.parse(input))
  const net = previewNetwork(profile.slot)
  const config = {
    origin: profile.origin,
    nameserver: net.dns,
    destinations: [net.site],
    own: [net.browser],
  }
  return approvedGateway(
    { profile },
    config,
    transport ?? {
      isolated: () => isolatedNetwork('browser', profile.slot),
      resolve: fixedResolver(net.dns),
      send: pinnedRequest,
    },
  )
}

export function publicHttpsGateway(
  input: PublicHttpsProfile,
  policy: PublicHttpsNetwork,
  transport?: Transport,
): HttpsGateway {
  const profile = Object.freeze(PublicHttpsProfile.parse(input))
  const network = PublicHttpsNetwork.parse(policy)
  const { approvalId, contact, nameserver, destinations, own } = network
  if (
    profile.approvalId !== approvalId ||
    !contact.endsWith('@' + new URL(profile.origin).hostname) ||
    profile.expiresAt > Date.now() + publicLifetime(profile.cadence)
  )
    throw new Error('Unexpected public HTTPS profile')
  const config = { origin: profile.origin, nameserver, destinations, own }
  return approvedGateway(
    { profile, contact },
    config,
    transport ?? {
      isolated: () => verifyPublicIsolation(network),
      resolve: fixedResolver(nameserver),
      send: pinnedRequest,
    },
  )
}

function approvedGateway(
  site: Site,
  config: GatewayConfig,
  { isolated, resolve, send }: Transport,
): HttpsGateway {
  const { profile } = site
  function ready() {
    if (profile.expiresAt <= Date.now()) return false
    try {
      isolated()
      return true
    } catch {
      return false
    }
  }
  if (!ready() || typeof resolve !== 'function' || typeof send !== 'function')
    throw new Error('HTTPS profile unavailable')
  const external = site.contact !== undefined
  const policy = GatewayConfig.parse(config)
  return {
    profile,
    ready,
    fetchPage: guarded(policy.origin, (answers) => selectAddress(policy, answers), resolve, send, {
      ready,
      external,
      files: external,
      contact: site.contact,
      expiresAt: profile.expiresAt,
      accepts: (binding) =>
        binding?.organizationId === profile.organizationId &&
        binding.workspaceId === profile.workspaceId &&
        'kind' in binding === external &&
        binding.approvalId === profile.approvalId,
    }),
  }
}

// One service for the site crawls of every workspace (ADR 0008). The origin comes
// from each job, which the worker built from the workspace record and authorizes
// before every DNS query and request. The service keeps one pool per host, reads
// robots.txt, connects only to validated public IPv4 literals, never leaves the
// origin on a redirect and refuses the owner file check. A `transport` that skips
// isolation is only for the loopback developer installation and tests.
type SiteTransport = Partial<Transport> & { explain?: (notice: SiteNotice) => void }
export function siteGateway(input: SiteCrawlNetwork, transport?: SiteTransport): SiteGateway {
  const service = siteGatewayOrOff(input, transport)
  if (!service) throw new Error('Site crawl isolation unavailable')
  return service
}

// Keep the bridge available without a fetch handler when isolation is missing.
export function siteGatewayOrOff(
  input: SiteCrawlNetwork,
  transport?: SiteTransport,
): SiteGateway | undefined {
  const network = SiteCrawlNetwork.parse(input)
  const isolated = transport?.isolated ?? (() => verifySiteIsolation())
  function ready() {
    try {
      isolated()
      return true
    } catch {
      return false
    }
  }
  if (!ready()) return
  const resolve = transport?.resolve ?? fixedResolver(network.nameserver)
  const send = transport?.send ?? pinnedRequest
  if (typeof resolve !== 'function' || typeof send !== 'function')
    throw new Error('Site crawl isolation unavailable')
  const scope: Scope = {
    ready,
    external: true,
    files: false,
    contact: network.contact,
    accepts: (binding) => !!binding && 'kind' in binding,
    // The reason reaches the service log (the developer log on a local installation)
    // with the origin it concerns, never a path.
    explain:
      transport?.explain ??
      (({ code, origin }) => {
        const line = logRecord('warn', 'site_crawl.refused', origin ? { code, origin } : { code })
        process.stderr.write(JSON.stringify(line) + '\n')
      }),
  }
  const select = (answers: string[]) => selectPublicAddress(network.own, answers)
  // One pool and robots cache per host, shared by all runs of that host. Idle hosts leave.
  // External link targets (rule set 10) get their own pools: one request at a time,
  // shared by all runs, never mixed with a site crawl. A pool starts at one request
  // per second and rises like the crawl rate up to externalLinkRate while the host
  // answers fast and without server errors (see hostPool).
  const hosts = new Map<string, { fetchPage: FetchPage; used: number }>()
  const links = new Map<string, { fetchPage: FetchPage; used: number }>()
  const linkScope: Scope = { ...scope, links: true }
  const fetchPage: FetchPage = (job, signal, authorize) => {
    const parsed = FetchJob.safeParse(job)
    const link = parsed.data?.resource === 'link'
    // Rule set 12. A plain http probe of a crawled host has its own pool and robots.txt.
    const probe = parsed.data?.resource === 'probe'
    if (
      !parsed.success ||
      !(link ? LinkOrigin : probe ? PlainHttpOrigin : PublicHttpsOrigin).safeParse(parsed.data.origin)
        .success
    )
      return Promise.resolve({ ok: false, reason: 'denied' })
    const { origin } = parsed.data
    const now = Date.now()
    const pools = link ? links : hosts
    let host = pools.get(origin)
    if (!host) {
      for (const [key, entry] of pools) if (entry.used < now - 900_000) pools.delete(key)
      host = {
        fetchPage: link
          ? guarded(origin, select, resolve, send, linkScope, 1, { start: 1, ceiling: externalLinkRate })
          : guarded(origin, select, resolve, send, scope),
        used: now,
      }
      pools.set(origin, host)
    }
    host.used = now
    return host.fetchPage(parsed.data, signal, authorize)
  }
  return { site: true, ready, fetchPage }
}

export function gateway(policy: GatewayConfig, resolve?: Resolve, send?: Send): FetchPage {
  // Unbound HTTPS is only useful with a fully simulated transport.
  if (!resolve || !send) PreviewOrigin.parse(policy.origin)
  const config = GatewayConfig.parse(policy)
  return guarded(
    config.origin,
    (answers) => selectAddress(config, answers),
    resolve ?? fixedResolver(config.nameserver),
    send ?? pinnedRequest,
  )
}

// Load on the one approved host. A public gateway keeps a pool of parallel
// requests and a token bucket of rate.start requests per second. Ten fast
// answers in a row (under one second each) raise the rate by one up to
// rate.ceiling. An answer slower than two seconds and twice the usual time
// returns it to the start rate at once. A crawl delay or request rate in
// robots.txt spaces the bucket further and stops the rise. A 429 or 503 halves
// pool and rate, empties the bucket and pauses the host for Retry-After or a
// doubling backoff. Twenty answers in a row restore one connection. Lab
// gateways keep one request at a time every 500 ms and refuse a parallel one.
// The monotonic clock keeps the pace independent of wall clock changes.
export function hostPool(
  external: boolean,
  connections = 1,
  rate = { start: connections, ceiling: connections },
) {
  const limit = external ? connections : 1
  let capacity = limit
  let perSecond = rate.start
  let fast = 0
  let usual = 0
  let active = 0
  const waiting: (() => void)[] = []
  let tokens = 1
  let refilled = performance.now()
  let spacing = 0
  let pausedUntil = 0
  let strikes = 0
  let streak = 0
  const step = () => Math.max(external ? 1000 / perSecond : 500, spacing)
  const burst = () => (external && !spacing ? capacity : 1)
  function refill(now: number) {
    if (now > refilled) tokens = Math.min(burst(), tokens + (now - refilled) / step())
    refilled = Math.max(refilled, now)
  }
  function wake() {
    while (active < capacity && waiting.length) {
      active++
      waiting.shift()?.()
    }
  }
  return {
    get capacity() {
      return capacity
    },
    // Current requests per second without a robots.txt spacing.
    get rate() {
      return perSecond
    },
    // Milliseconds until a slot and a token are free, without taking either.
    due(now = performance.now()) {
      refill(now)
      const token = tokens >= 1 ? 0 : (1 - tokens) * step()
      return Math.ceil(Math.max(pausedUntil - now, token, active < capacity ? 0 : step()))
    },
    paused(now = performance.now()) {
      return Math.max(0, pausedUntil - now)
    },
    async enter(signal: AbortSignal) {
      if (active < capacity && !waiting.length) {
        active++
        return true
      }
      if (!external) return false
      await new Promise<void>((resolve, reject) => {
        const ready = () => {
          signal.removeEventListener('abort', cancel)
          resolve()
        }
        const cancel = () => {
          const index = waiting.indexOf(ready)
          if (index >= 0) waiting.splice(index, 1)
          reject(signal.reason as Error)
        }
        waiting.push(ready)
        signal.addEventListener('abort', cancel, { once: true })
      })
      return true
    },
    leave() {
      active--
      wake()
    },
    async token(signal: AbortSignal) {
      for (;;) {
        const now = performance.now()
        refill(now)
        const wait = Math.max(pausedUntil - now, tokens >= 1 ? 0 : (1 - tokens) * step())
        if (wait <= 0) {
          tokens -= 1
          return
        }
        await delay(Math.ceil(wait), undefined, { signal })
      }
    },
    space(milliseconds: number) {
      spacing = Math.max(0, milliseconds)
      tokens = Math.min(tokens, burst())
    },
    throttled(asked?: number) {
      const now = performance.now()
      capacity = Math.max(1, Math.floor(capacity / 2))
      perSecond = Math.max(1, Math.floor(perSecond / 2))
      streak = 0
      fast = 0
      const backoff = Math.min(throttlePauseLimit, 2000 * 2 ** Math.min(strikes++, 10))
      pausedUntil = Math.max(
        pausedUntil,
        now + Math.min(throttlePauseLimit, Math.max(asked ?? 0, backoff)),
      )
      tokens = 0
      refilled = pausedUntil
      return pausedUntil - now
    },
    // A timeout or a refused connection (no answer) returns the rate to its start.
    slowed() {
      perSecond = Math.min(perSecond, rate.start)
      fast = 0
    },
    // elapsed: milliseconds from sending the request to the response. failed: a
    // server error, which returns the rate to its start like a slow answer.
    answered(elapsed?: number, failed = false) {
      strikes = 0
      if (capacity < limit && ++streak >= 20) {
        capacity++
        streak = 0
        wake()
      }
      if (elapsed === undefined || !external) return
      const slow = failed || (elapsed > 2000 && usual > 0 && elapsed > 2 * usual)
      usual = usual ? usual * 0.8 + elapsed * 0.2 : elapsed
      if (slow) {
        perSecond = Math.min(perSecond, rate.start)
        fast = 0
      } else if (elapsed < 1000 && !spacing && capacity === limit && perSecond < rate.ceiling) {
        if (++fast >= 10) {
          perSecond++
          fast = 0
        }
      } else fast = 0
    },
  }
}
// A request never waits longer than this for a slot or a token. The crawl gets
// the remaining pause instead and asks again, so the bridge deadline holds.
const waitLimit = 4000
// One request (DNS, TLS, headers and body) may take this long. Slow pages are
// common on shared hosting, so a page is not lost after a few seconds.
export const requestTimeout = 30_000
class Throttled extends Error {
  readonly pause: number
  readonly paced: boolean
  readonly status: 429 | 503 | undefined
  constructor(pause: number, paced: boolean, status?: 429 | 503) {
    super('throttled')
    this.pause = pause
    this.paced = paced
    this.status = status
  }
}

function guarded(
  origin: string,
  select: (answers: string[]) => string,
  resolve: Resolve,
  send: Send,
  scope?: Scope,
  connections = hostConnections(process.env.CF_CRAWL_CONNECTIONS),
  rate = hostRate(process.env.CF_CRAWL_RATE, process.env.CF_CRAWL_RATE_MAX),
): FetchPage {
  const external = scope?.external === true
  const pool = hostPool(external, connections, rate)
  let failedConnection: { run: string; address: string } | undefined
  let cached: { run: string; until: number; allowed: ReturnType<typeof robots> } | undefined
  let loading: { run: string; policy: Promise<ReturnType<typeof robots>> } | undefined
  // Asset admissions per run: distinct files, each requested at most once, in one window.
  const assets = new Map<string, { until: number; paths: Set<string> }>()
  function admitAsset(run: string, path: string, signal: AbortSignal) {
    const now = Date.now()
    for (const [key, entry] of assets) if (entry.until + 3_600_000 < now) assets.delete(key)
    const entry = assets.get(run) ?? { until: now + assetRequestWindow, paths: new Set<string>() }
    assets.set(run, entry)
    const file = assetKey(path)
    if (entry.until <= now || entry.paths.has(file) || entry.paths.size >= assetRequestLimit)
      throw new Refused('denied')
    entry.paths.add(file)
    return AbortSignal.any([signal, AbortSignal.timeout(entry.until - now)])
  }
  function checkScope() {
    if (!scope || scope.ready()) return
    // A site crawl reports a lost isolation as an unavailable fetch service.
    if (!scope.explain) throw new Refused('denied')
    scope.explain({ code: 'isolation' })
    throw new Refused('unreachable')
  }
  // Every request to the host takes a token. A public request that would wait
  // past its allowance returns the pause to the crawl instead.
  async function pace(signal: AbortSignal, began: number) {
    if (external) {
      const due = pool.due()
      if (performance.now() - began + due > waitLimit) throw new Throttled(due, pool.paused() === 0)
    }
    await pool.token(signal)
  }
  async function request(
    run: string,
    path: string,
    signal: AbortSignal,
    began: number,
    authorize: Permit | undefined,
    allowed?: ReturnType<typeof robots>,
    verification = false,
    resource?: FetchJob['resource'],
    selection?: FetchJob['scope'],
    device?: FetchJob['device'],
  ) {
    function answer(response: Reply, redirects: number, sent: number) {
      // An asset reports its own status, a redirect included. Never follow it.
      if (resource === 'asset') return { path, redirects, status: response.status, html: '' }
      // Probes and external links leave the next hop to a separately validated worker job.
      if (resource === 'probe' || resource === 'link')
        return {
          path,
          redirects,
          status: response.status,
          html: '',
          ...(response.location &&
            response.location.length <= 2048 &&
            redirectCodes.has(response.status) && { location: response.location }),
        }
      if (redirectCodes.has(response.status)) return undefined
      const page = allowed && !verification && !resource && response.status === 200
      return {
        path,
        redirects,
        status: response.status,
        html: response.body,
        // A preview image crosses the bridge as base64 in memory, never via a file.
        ...(response.image && {
          image: { type: response.image.type, data: response.image.data.toString('base64') },
        }),
        ...(page && response.csp && { csp: response.csp }),
        ...(page && response.robots && { robots: response.robots }),
        // Zero means the page answered without any of the five security headers.
        ...(external && page && { headers: response.security ?? 0 }),
        ...(external && page && response.response && { response: response.response }),
        ...(external &&
          allowed &&
          !verification &&
          !resource && { elapsed: Math.min(86_400_000, Math.round(performance.now() - sent)) }),
      }
    }

    function redirectTarget(target: URL, response: Reply) {
      // Images and sitemaps follow same-origin redirects like a page, within the robots rules.
      if (verification || (resource && resource !== 'image' && resource !== 'sitemap'))
        throw new Refused('denied')
      // A page may move to a URL with a query. It is normalized like a link.
      const location = (resource ? localLink : pageLink)(response.location ?? '', origin, path)
      if (!location) {
        if (!scope?.explain) throw new Refused('denied')
        const away = URL.parse(response.location ?? '', target.href)
        scope.explain({ code: 'redirect_away', origin: away?.origin })
        throw new Refused('redirect')
      }
      return location
    }

    const visited = new Set<string>()
    for (let redirects = 0; redirects <= 5; redirects++) {
      // A redirect loop is a finding of this page, not a reason to stop the run.
      if (visited.has(path)) throw new Refused('redirect')
      visited.add(path)
      const target = new URL(path, origin)
      if (target.origin !== origin) throw new Refused('denied')
      if (!withinCrawl(selection, path, includeExempt(resource))) throw new Refused('unsupported')
      if (allowed && !allowed(path)) throw new Refused('robots')
      await pace(signal, began)
      checkScope()
      const remaining = scope?.expiresAt !== undefined ? scope.expiresAt - Date.now() : requestTimeout
      const limit = AbortSignal.any([
        signal,
        AbortSignal.timeout(Math.max(1, Math.min(requestTimeout, remaining))),
      ])
      if (external) {
        // A public DNS query already discloses the hostname. Re-authorize
        // both sides of resolution and pin the validated IPv4 connection.
        if (!(await authorize?.())) throw new Refused('denied')
        limit.throwIfAborted()
        checkScope()
      }
      let ip: string
      let addresses: string[]
      try {
        addresses = await resolve(target.hostname, limit)
        // Validate the entire answer before selecting either server.
        ip = select(addresses)
        if (external && !isIPv4(ip)) throw new Refused('denied')
      } catch (error) {
        if (limit.aborted) throw new Refused('unreachable')
        if (!scope?.explain) throw new Refused('denied')
        scope.explain({
          code: error instanceof Error && error.message === 'address' ? 'dns_private' : 'dns_failed',
          origin: target.origin,
        })
        throw new Refused('dns')
      }
      const alternate = external ? addresses.find((other) => other !== ip && isIPv4(other)) : undefined
      const attempt = async (address: string, head = true) => {
        limit.throwIfAborted()
        if (authorize && !(await authorize())) throw new Refused('denied')
        limit.throwIfAborted()
        checkScope()
        return send(
          target,
          address,
          !allowed || verification,
          limit,
          scope?.contact,
          resource,
          head,
          device,
        )
      }
      // Only a failed TCP connect is known to have sent no HTTP request. Never
      // repeat a GET after a response, TLS error, timeout or unknown outcome.
      const prior = failedConnection?.run === run ? failedConnection.address : undefined
      const sent = performance.now()
      let response = await attempt(prior === ip && alternate ? alternate : ip).catch(
        async (error: unknown) => {
          if (
            !alternate ||
            prior ||
            !(error instanceof Error) ||
            !('syscall' in error) ||
            error.syscall !== 'connect' ||
            !('code' in error) ||
            !['ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'].includes(String(error.code))
          )
            throw error
          failedConnection = { run, address: ip }
          await pool.token(limit)
          return attempt(alternate)
        },
      )
      limit.throwIfAborted()
      checkScope()
      // Some servers refuse or mishandle HEAD. An error answer is confirmed once with a
      // GET that closes after the headers, on the next token of the same host.
      if (resource === 'link' && response.status >= 400 && ![429, 503].includes(response.status)) {
        await pool.token(limit)
        response = await attempt(ip, false)
        limit.throwIfAborted()
        checkScope()
      }
      // The host asks for less load. Pause it for every run and let the crawl decide.
      if (external && (response.status === 429 || response.status === 503))
        throw new Throttled(pool.throttled(response.retryAfter), false, response.status)
      if (external) pool.answered(performance.now() - sent, response.status >= 500)
      const result = answer(response, redirects, sent)
      if (result) return result
      path = redirectTarget(target, response)
    }
    // More than five hops: a broken redirect of this page.
    throw new Refused('redirect')
  }
  // Google's rules: 2xx is parsed leniently, 4xx (401 and 403 included) allows
  // everything, 5xx and other answers refuse the request.
  function readPolicy(run: string, status: number, text: string) {
    if (status >= 500 || (status >= 300 && status < 400) || status < 200) throw new Refused('robots')
    let allowed: ReturnType<typeof robots>
    try {
      allowed = robots(status === 200 ? text : '', external)
    } catch {
      throw new Refused('robots')
    }
    pool.space(allowed.delay)
    cached = { run, allowed, until: Date.now() + 60000 }
    return allowed
  }
  // One robots.txt read per run and minute, shared by parallel requests of that run.
  async function policyFor(
    run: string,
    signal: AbortSignal,
    began: number,
    authorize: Permit | undefined,
  ) {
    if (cached?.run === run && cached.until >= Date.now()) return cached.allowed
    if (loading?.run !== run) {
      const policy = request(run, '/robots.txt', signal, began, authorize).then(
        (response) => readPolicy(run, response.status, response.html),
        (error: unknown) => {
          // Like Google: a robots.txt that redirects badly or cannot be read as
          // text counts as missing. Unreachable hosts, DNS, denials, rate limits
          // and server errors keep the crawl cautious.
          if (error instanceof Refused && ['redirect', 'unsupported', 'oversize'].includes(error.reason))
            return readPolicy(run, 404, '')
          throw error
        },
      )
      const current = { run, policy }
      loading = current
      policy
        .finally(() => {
          if (loading === current) loading = undefined
        })
        .catch(() => undefined)
    }
    return loading.policy
  }
  return async (input, signal, authorize): Promise<Fetched> => {
    const began = performance.now()
    const parsed = FetchJob.safeParse(input)
    if (!parsed.success || parsed.data.origin !== origin) return { ok: false, reason: 'denied' }
    const { binding, verification, resource } = parsed.data
    if (
      verification
        ? !external || !scope?.files || parsed.data.path !== verificationPath
        : decodeURIComponent(parsed.data.path).toLowerCase() === verificationPath
    )
      return { ok: false, reason: 'denied' }
    if (scope ? !authorize || !scope.accepts(binding) : binding !== undefined)
      return { ok: false, reason: 'denied' }
    // A link pool serves only status checks and a site pool never serves them.
    if ((resource === 'link') !== !!scope?.links) return { ok: false, reason: 'denied' }
    // A paused host answers at once, so no request holds the bridge deadline.
    const pause = external ? pool.paused() : 0
    if (pause > waitLimit) return { ok: false, reason: 'throttled', retryAfter: Math.ceil(pause) }
    let entered: boolean
    try {
      entered = await pool.enter(AbortSignal.any([signal, AbortSignal.timeout(waitLimit)]))
    } catch {
      if (signal.aborted) return { ok: false, reason: 'unreachable' }
      return {
        ok: false,
        reason: 'throttled',
        retryAfter: Math.ceil(Math.max(1000, pool.due())),
        paced: true,
      }
    }
    if (!entered) return { ok: false, reason: 'busy' }
    try {
      const { run, path } = parsed.data
      const asset = resource === 'asset'
      // The window also bounds a robots refresh for this asset request.
      const bounded = asset ? admitAsset(run, path, signal) : signal
      let allowed: ReturnType<typeof robots>
      if (verification) {
        const response = await request(run, '/robots.txt', bounded, began, authorize, undefined, true)
        if (![200, 404, 410].includes(response.status)) throw new Refused('robots')
        try {
          allowed = robots(response.html, external)
        } catch {
          throw new Refused('robots')
        }
        cached = { run, allowed, until: Date.now() + 60000 }
        const reply = await request(run, verificationPath, signal, began, authorize, allowed, true)
        if (![200, 404, 410].includes(reply.status)) throw new Refused('unreachable')
        // No verification content, credentials, or derivatives leave this service.
        const value = reply.html.replace(/\r?\n$/, '')
        const valid =
          reply.status === 200 &&
          /^[a-f0-9]{64}$/.test(value) &&
          createHash('sha256').update(value).digest('hex') === verification
        return { ok: true, path: verificationPath, status: valid ? 200 : 404, redirects: 0, html: '' }
      }
      // Rule set 10. An external link target is checked without its robots.txt, like a
      // visitor following the link: one HEAD (or GET) per target and run.
      if (resource === 'link')
        return {
          ok: true,
          ...(await request(run, path, signal, began, authorize, undefined, false, resource)),
          link: true as const,
        }
      allowed = await policyFor(run, bounded, began, authorize)
      // The Sitemap lines of robots.txt, without a second request.
      if (resource === 'robots')
        return {
          ok: true,
          path: '/robots.txt',
          status: 200,
          redirects: 0,
          html: allowed.sitemaps.join('\n'),
        }
      return {
        ok: true,
        ...(await request(
          run,
          path,
          bounded,
          began,
          authorize,
          allowed,
          false,
          resource,
          parsed.data.scope,
          parsed.data.device,
        )),
        ...(asset && { asset: true as const }),
        ...(resource === 'probe' && { probe: true as const }),
      }
    } catch (error) {
      // A link target that gave no answer stops the rise of its host's rate.
      if (scope?.links && !(error instanceof Throttled)) pool.slowed()
      if (error instanceof Throttled && !signal.aborted)
        return {
          ok: false,
          reason: 'throttled',
          retryAfter: Math.min(throttlePauseLimit, Math.max(0, Math.round(error.pause))),
          ...(error.paced && { paced: true as const }),
          ...(error.status && { status: error.status }),
        }
      return { ok: false, reason: error instanceof Refused ? error.reason : 'unreachable' }
    } finally {
      pool.leave()
    }
  }
}
