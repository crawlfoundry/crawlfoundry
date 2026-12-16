import { BlockList, isIP } from 'node:net'
import { Resolver } from 'node:dns/promises'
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

export function fixedResolver(server: string): Resolve {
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
