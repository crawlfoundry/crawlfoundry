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
  includeExempt,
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

function guarded(policy: GatewayConfig, resolve: Resolve, send: Send, scope?: Scope): FetchPage {
  const config = GatewayConfig.parse(policy)
  const origin = config.origin
  const external = scope?.contact !== undefined
  let next = 0
  let active = false
  let failedConnection: { run: string; address: string } | undefined
  let cached: { run: string; until: number; allowed: ReturnType<typeof robots> } | undefined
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
  async function request(
    run: string,
    path: string,
    signal: AbortSignal,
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
      const wait = next - Date.now()
      if (wait > 0) await delay(wait, undefined, { signal })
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
        next = Date.now() + 1000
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
        next = Date.now() + (external ? 1000 : 500)
        return send(target, address, !allowed || verification, limit, scope?.contact, resource)
      }
      // Only a failed TCP connect is known to have sent no HTTP request. Never
      // repeat a GET after a response, TLS error, timeout or unknown outcome.
      const prior = failedConnection?.run === run ? failedConnection.address : undefined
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
          await delay(Math.max(0, next - Date.now()), undefined, { signal: limit })
          return attempt(alternate)
        },
      )
      limit.throwIfAborted()
      checkScope()
      if (external && [429, 503].includes(response.status)) throw new Refused('unreachable')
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
  return async (input, signal, authorize): Promise<Fetched> => {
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
    if (active) return { ok: false, reason: 'busy' }
    active = true
    try {
      const { run, path } = parsed.data
      const asset = resource === 'asset'
      // The window also bounds a robots refresh for this asset request.
      const bounded = asset ? admitAsset(run, path, signal) : signal
      if (verification || !cached || cached.run !== run || cached.until < Date.now()) {
        const response = await request(run, '/robots.txt', bounded, authorize, undefined, !!verification)
        if (![200, 404, 410].includes(response.status)) throw new Refused('robots')
        try {
          cached = { run, allowed: robots(response.html, external), until: Date.now() + 60000 }
        } catch {
          throw new Refused('robots')
        }
      }
      if (verification) {
        const reply = await request(run, verificationPath, signal, authorize, cached.allowed, true)
        if (![200, 404, 410].includes(reply.status)) throw new Refused('unreachable')
        // No verification content, credentials, or derivatives leave this service.
        const value = reply.html.replace(/\r?\n$/, '')
        const valid =
          reply.status === 200 &&
          /^[a-f0-9]{64}$/.test(value) &&
          createHash('sha256').update(value).digest('hex') === verification
        return { ok: true, path: verificationPath, status: valid ? 200 : 404, redirects: 0, html: '' }
      }
      return {
        ok: true,
        ...(await request(
          run,
          path,
          bounded,
          authorize,
          cached.allowed,
          false,
          resource,
          parsed.data.scope,
        )),
        ...(asset && { asset: true as const }),
      }
    } catch (error) {
      return { ok: false, reason: error instanceof Refused ? error.reason : 'unreachable' }
    } finally {
      active = false
    }
  }
}
