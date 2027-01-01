import { BlockList, isIP } from 'node:net'
import { Resolver, lookup } from 'node:dns/promises'
import { z } from 'zod'
import { outboundPolicy } from '@crawlfoundry/contracts/network'

export const { publicAddress, AllowedOrigin } = outboundPolicy({ isIP, BlockList })
export type Resolve = (host: string, signal: AbortSignal) => Promise<string[]>

const canonical = (ip: string) => (isIP(ip) === 6 ? new URL('http://[' + ip + ']/').hostname : ip)

export function parseOwnIps(value = process.env.CF_LAB_OWN_IPS): string[] {
  const list = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (list.length > 64) throw new Error('Too many CF_LAB_OWN_IPS addresses')
  for (const ip of list) if (!isIP(ip)) throw new Error('Invalid IP address in CF_LAB_OWN_IPS')
  return list
}

// Every answer must be a public unicast address outside the installation. One
// private, reserved, metadata, mapped or own address rejects the whole answer, so a
// name that mixes public and internal addresses never reaches either. The caller
// pins Chromium to the returned IPv4 literal (--host-resolver-rules).
export function selectPublicAddress(own: readonly string[], answers: string[]) {
  if (!answers.length || answers.length > 16) throw new Error('address')
  const mine = new Set(own.map(canonical))
  for (const address of answers)
    if (!publicAddress(address) || mine.has(canonical(address))) throw new Error('address')
  const first = answers.find((address) => isIP(address) === 4)
  if (!first) throw new Error('address')
  return first
}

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
  if (!server) return systemResolver()
  return dnsResolver(z.ipv4().refine(publicAddress).parse(server))
}

const firewallDns = '127.0.0.1:5353'
export function firewallResolver() {
  return dnsResolver(firewallDns)
}

// A restarted helper gets a fresh network namespace. Exit to rejoin it.
export async function checkFirewall() {
  const resolver = new Resolver({ timeout: 1000, tries: 1 })
  resolver.setServers([firewallDns])
  const answer = await resolver.resolve4('ready.lab.invalid')
  if (answer.length !== 1 || answer[0] !== '127.0.0.1') throw new Error('Lab firewall unavailable')
}

function dnsResolver(ip: string): Resolve {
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
