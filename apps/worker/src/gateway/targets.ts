import { BlockList, isIP } from 'node:net'
import { Resolver, lookup } from 'node:dns/promises'
import { z } from 'zod'

import { outboundPolicy } from '@crawlfoundry/contracts/network'
export const { publicAddress, AllowedOrigin } = outboundPolicy({ isIP, BlockList })
export const GatewayConfig = z.strictObject({
  origin: AllowedOrigin,
  nameserver: z.ipv4(),
  destinations: z
    .array(z.union([z.ipv4(), z.ipv6()]).refine(publicAddress))
    .min(1)
    .max(16),
  own: z.array(z.union([z.ipv4(), z.ipv6()])).max(64),
})
export type GatewayConfig = z.infer<typeof GatewayConfig>
export type Resolve = (host: string, signal: AbortSignal) => Promise<string[]>
const canonical = (ip: string) => (isIP(ip) === 6 ? new URL('http://[' + ip + ']/').hostname : ip)

// Only the browser operator can choose network endpoints. Bind a reviewed
// address set to one approval and keep the public contact out of job data.
export const PublicHttpsNetwork = GatewayConfig.omit({ origin: true })
  .extend({
    approvalId: z.uuid().toLowerCase(),
    contact: z.email().max(254),
    nameserver: z.ipv4().refine(publicAddress),
    own: GatewayConfig.shape.own.min(1),
  })
  .refine(({ destinations, own, nameserver }) => {
    const addresses = [...destinations, ...own, nameserver].map(canonical)
    return (
      new Set(addresses).size === addresses.length &&
      own.some(publicAddress) &&
      destinations.some((ip) => isIP(ip) === 4)
    )
  })
export type PublicHttpsNetwork = z.infer<typeof PublicHttpsNetwork>

// A site crawl takes its origin from each job. The operator supplies only a public
// contact for the user agent, an optional fixed resolver and the installation's own
// addresses, which are never a crawl target.
export const SiteCrawlNetwork = z.strictObject({
  contact: z.email().max(254),
  nameserver: z.ipv4().refine(publicAddress).optional(),
  own: GatewayConfig.shape.own.default([]),
})
export type SiteCrawlNetwork = z.input<typeof SiteCrawlNetwork>
// The loopback developer installation may omit the contact. Never used by the service entry.
export const LocalSiteCrawl = SiteCrawlNetwork.partial({ contact: true })
export type LocalSiteCrawl = z.input<typeof LocalSiteCrawl>

// Every answer must be a public unicast address outside the installation. One
// private, reserved, metadata, mapped or own address rejects the whole answer, so a
// name that mixes public and internal addresses never reaches either. The caller
// connects to the returned literal only (IP pinning against DNS rebinding).
export function selectPublicAddress(own: readonly string[], answers: string[]) {
  if (!answers.length || answers.length > 16) throw new Error('address')
  const mine = new Set(own.map(canonical))
  for (const address of answers)
    if (!publicAddress(address) || mine.has(canonical(address))) throw new Error('address')
  const first = answers.find((address) => isIP(address) === 4)
  if (!first) throw new Error('address')
  return first
}

export function selectAddress(config: GatewayConfig, answers: string[]) {
  if (!answers.length || answers.length > 16) throw new Error('address')
  const allowed = new Set(config.destinations.map(canonical))
  const own = new Set([...config.own, config.nameserver].map(canonical))
  for (const address of answers)
    if (!publicAddress(address) || !allowed.has(canonical(address)) || own.has(canonical(address)))
      throw new Error('address')
  const [first] = answers
  if (!first) throw new Error('address')
  return first
}

// Without a server the operating system resolves the name (getaddrinfo). The
// bundled resolver cannot read the Windows configuration and then queries
// 127.0.0.1. Every answer is validated by the caller, so the resolver choice
// never widens the reachable set.
export function systemResolver(): Resolve {
  return async (host, signal) => {
    signal.throwIfAborted()
    let stop = () => {}
    const aborted = new Promise<never>((_, reject) => {
      stop = () => reject(new Error('aborted'))
      signal.addEventListener('abort', stop, { once: true })
    })
    try {
      const answers = await Promise.race([lookup(host, { all: true, verbatim: true }), aborted])
      return [...new Set(answers.map((answer) => answer.address))]
    } finally {
      signal.removeEventListener('abort', stop)
      aborted.catch(() => undefined)
    }
  }
}
export function fixedResolver(server?: string): Resolve {
  if (server === undefined) return systemResolver()
  const ip = z.ipv4().parse(server)
  return async (host, signal) => {
    signal.throwIfAborted()
    const resolver = new Resolver({ timeout: 1400, tries: 1 })
    resolver.setServers([ip])
    const empty = (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENODATA') return []
      throw new Error('address')
    }
    const cancel = () => resolver.cancel()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const [v4, v6] = await Promise.all([
        resolver.resolve4(host).catch(empty),
        resolver.resolve6(host).catch(empty),
      ])
      signal.throwIfAborted()
      return [...v4, ...v6]
    } finally {
      signal.removeEventListener('abort', cancel)
      resolver.cancel()
    }
  }
}
