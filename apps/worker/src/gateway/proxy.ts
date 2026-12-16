import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import {
  FetchJob,
  HttpsProfile,
  PublicHttpsProfile,
  publicLifetime,
  PreviewOrigin,
  assetKey,
  assetRequestLimit,
  assetRequestWindow,
  hostConnections,
  includeExempt,
  throttlePauseLimit,
  localLink,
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
  fixedResolver,
  selectAddress,
  type Resolve,
} from './targets.ts'
import { type Send, Refused, redirectCodes, pinnedRequest } from './http.ts'
import { isolatedNetwork, verifyPublicIsolation } from './network.ts'
import { robots } from './robots.ts'

export { verifyPublicIsolation }
export { readResponse } from './http.ts'
type Site = { profile: HttpsProfile; contact?: never } | { profile: PublicHttpsProfile; contact: string }
type Scope = Site & { ready: () => boolean }
type Transport = { isolated: () => void; resolve: Resolve; send: Send }
export type HttpsGateway = { profile: Site['profile']; ready: () => boolean; fetchPage: FetchPage }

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
  return { profile, ready, fetchPage: guarded(config, resolve, send, { ...site, ready }) }
}

export function gateway(policy: GatewayConfig, resolve?: Resolve, send?: Send): FetchPage {
  // Unbound HTTPS is only useful with a fully simulated transport.
  if (!resolve || !send) PreviewOrigin.parse(policy.origin)
  return guarded(policy, resolve ?? fixedResolver(policy.nameserver), send ?? pinnedRequest)
}

// Load on the one approved host. A public gateway keeps a pool of parallel
// requests and a token bucket of the same number of requests per second. A
// crawl delay or request rate in robots.txt spaces the bucket further. A 429 or
// 503 halves the pool, empties the bucket and pauses the host for Retry-After or
// a doubling backoff. Twenty answers in a row restore one connection. Lab
// gateways keep one request at a time every 500 ms and refuse a parallel one.
// The monotonic clock keeps the pace independent of wall clock changes.
export function hostPool(external: boolean, connections = 1) {
  const limit = external ? connections : 1
  let capacity = limit
  let active = 0
  const waiting: (() => void)[] = []
  let tokens = 1
  let refilled = performance.now()
  let spacing = 0
  let pausedUntil = 0
  let strikes = 0
  let streak = 0
  const step = () => Math.max(external ? 1000 / capacity : 500, spacing)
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
      streak = 0
      const backoff = Math.min(throttlePauseLimit, 2000 * 2 ** Math.min(strikes++, 10))
      pausedUntil = Math.max(pausedUntil, now + Math.min(throttlePauseLimit, Math.max(asked ?? 0, backoff)))
      tokens = 0
      refilled = pausedUntil
      return pausedUntil - now
    },
    answered() {
      strikes = 0
      if (capacity < limit && ++streak >= 20) {
        capacity++
        streak = 0
        wake()
      }
    },
  }
}
// A request never waits longer than this for a slot or a token. The crawl gets
// the remaining pause instead and asks again, so the bridge deadline holds.
const waitLimit = 4000
class Throttled extends Error {
  readonly pause: number
  readonly paced: boolean
  constructor(pause: number, paced: boolean) {
    super('throttled')
    this.pause = pause
    this.paced = paced
  }
}

function guarded(
  policy: GatewayConfig,
  resolve: Resolve,
  send: Send,
  scope?: Scope,
  connections = hostConnections(process.env.CF_CRAWL_CONNECTIONS),
): FetchPage {
  const config = GatewayConfig.parse(policy)
  const origin = config.origin
  const external = scope?.contact !== undefined
  const pool = hostPool(external, connections)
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
    if (scope && !scope.ready()) throw new Refused('denied')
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
  ) {
    const visited = new Set<string>()
    for (let redirects = 0; redirects <= 5; redirects++) {
      if (visited.has(path)) throw new Refused('denied')
      visited.add(path)
      const target = new URL(path, origin)
      if (target.origin !== origin) throw new Refused('denied')
      if (!withinCrawl(selection, path, includeExempt(resource))) throw new Refused('unsupported')
      if (allowed && !allowed(path)) throw new Refused('robots')
      await pace(signal, began)
      checkScope()
      const remaining = scope ? scope.profile.expiresAt - Date.now() : 4500
      const limit = AbortSignal.any([
        signal,
        AbortSignal.timeout(Math.max(1, Math.min(4500, remaining))),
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
        ip = selectAddress(config, addresses)
        if (external && !isIPv4(ip)) throw new Refused('denied')
      } catch {
        throw new Refused(limit.aborted ? 'unreachable' : 'denied')
      }
      const alternate = external ? addresses.find((other) => other !== ip && isIPv4(other)) : undefined
      const attempt = async (address: string) => {
        limit.throwIfAborted()
        if (authorize && !(await authorize())) throw new Refused('denied')
        limit.throwIfAborted()
        checkScope()
        return send(target, address, !allowed || verification, limit, scope?.contact, resource)
      }
      // Only a failed TCP connect is known to have sent no HTTP request. Never
      // repeat a GET after a response, TLS error, timeout or unknown outcome.
      const prior = failedConnection?.run === run ? failedConnection.address : undefined
      const sent = performance.now()
      const response = await attempt(prior === ip && alternate ? alternate : ip).catch(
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
      // The host asks for less load. Pause it for every run and let the crawl decide.
      if (external && [429, 503].includes(response.status))
        throw new Throttled(pool.throttled(response.retryAfter), false)
      if (external) pool.answered()
      // An asset reports its own status, a redirect included. Never follow it.
      if (resource === 'asset') return { path, redirects, status: response.status, html: '' }
      if (!redirectCodes.has(response.status)) {
        const page = allowed && !verification && !resource && response.status === 200
        return {
          path,
          redirects,
          status: response.status,
          html: response.body,
          ...(page && response.csp && { csp: response.csp }),
          ...(page && response.robots && { robots: response.robots }),
          // Zero means the page answered without any of the five security headers.
          ...(external && page && { headers: response.security ?? 0 }),
          ...(external &&
            allowed &&
            !verification &&
            !resource && { elapsed: Math.min(86_400_000, Math.round(performance.now() - sent)) }),
        }
      }
      if (resource === 'sitemap') throw new Refused('unsupported')
      if (verification || resource) throw new Refused('denied')
      const location = localLink(response.location ?? '', origin, path)
      if (!location) throw new Refused('denied')
      path = location
    }
    throw new Refused('denied')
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
      const policy = request(run, '/robots.txt', signal, began, authorize).then((response) => {
        if (![200, 404, 410].includes(response.status)) throw new Refused('robots')
        let allowed: ReturnType<typeof robots>
        try {
          allowed = robots(response.html, external)
        } catch {
          throw new Refused('robots')
        }
        pool.space(allowed.delay)
        cached = { run, allowed, until: Date.now() + 60000 }
        return allowed
      })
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
        ? !external || parsed.data.path !== verificationPath
        : decodeURIComponent(parsed.data.path).toLowerCase() === verificationPath
    )
      return { ok: false, reason: 'denied' }
    if (
      scope
        ? !authorize ||
          binding?.organizationId !== scope.profile.organizationId ||
          binding.workspaceId !== scope.profile.workspaceId ||
          'kind' in binding !== external ||
          binding.approvalId !== scope.profile.approvalId
        : binding !== undefined
    )
      return { ok: false, reason: 'denied' }
    // A paused host answers at once, so no request holds the bridge deadline.
    const pause = external ? pool.paused() : 0
    if (pause > waitLimit) return { ok: false, reason: 'throttled', retryAfter: Math.ceil(pause) }
    let entered = false
    try {
      entered = await pool.enter(AbortSignal.any([signal, AbortSignal.timeout(waitLimit)]))
    } catch {
      if (signal.aborted) return { ok: false, reason: 'unreachable' }
      return { ok: false, reason: 'throttled', retryAfter: Math.ceil(Math.max(1000, pool.due())), paced: true }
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
      allowed = await policyFor(run, bounded, began, authorize)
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
        )),
        ...(asset && { asset: true as const }),
      }
    } catch (error) {
      if (error instanceof Throttled && !signal.aborted)
        return {
          ok: false,
          reason: 'throttled',
          retryAfter: Math.min(throttlePauseLimit, Math.max(0, Math.round(error.pause))),
          ...(error.paced && { paced: true as const }),
        }
      return { ok: false, reason: error instanceof Refused ? error.reason : 'unreachable' }
    } finally {
      pool.leave()
    }
  }
}
