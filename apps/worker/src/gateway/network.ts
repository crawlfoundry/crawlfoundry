import { readFileSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { PreviewOrigin, Slot, previewNetwork } from '@crawlfoundry/contracts/fetch'
import type { PublicHttpsNetwork } from './targets.ts'

export function previewPolicy(service: 'site' | 'dns' | 'browser') {
  const origin = PreviewOrigin.parse(process.env.CF_PREVIEW_ORIGIN)
  return { origin, ...isolatedNetwork(service, Slot.parse(Number(process.env.CF_PREVIEW_SLOT))) }
}

export function isolatedNetwork(service: 'site' | 'dns' | 'browser', slot: number) {
  const net = previewNetwork(slot)
  const own = net[service]
  const interfaces = Object.values(networkInterfaces())
    .flatMap((items) => items ?? [])
    .filter((info) => !info.internal)
  const routes = readFileSync('/proc/net/route', 'utf8').trim().split('\n').slice(1)
  const address = net.subnet.split('/')[0]
  if (!address || interfaces.length !== 1 || interfaces[0]?.address !== own || routes.length !== 1)
    throw new Error('Expected only the isolated network')
  const route = routes[0]?.split(/\s+/)
  const destination = Buffer.from(address.split('.').map(Number)).reverse().toString('hex').toUpperCase()
  if (!route || route[1] !== destination || route[2] !== '00000000' || route[7] !== 'F8FFFFFF')
    throw new Error('Unexpected route in isolated network')
  return { own, net }
}

function linuxNetwork() {
  if (process.platform !== 'linux' || !process.getuid?.())
    throw new Error('Expected unprivileged Linux fetch service')
  return {
    interfaces: Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
      (addresses ?? []).filter((info) => !info.internal).map(({ address }) => ({ name, address })),
    ),
    status: readFileSync('/proc/self/status', 'utf8'),
  }
}

// A site crawl reaches any public website, so its routes cannot list reviewed
// destinations. The process stays unprivileged without capabilities, with
// no-new-privileges and a seccomp filter. Every connection goes to a validated
// public IPv4 literal. The operator's packet filter should still drop private,
// link-local, metadata and installation addresses (see docs/public/public-https.md).
export function verifySiteIsolation(state = linuxNetwork()) {
  if (
    !state.interfaces.length ||
    !/^CapEff:\s+0+$/m.test(state.status) ||
    !/^CapPrm:\s+0+$/m.test(state.status) ||
    !/^NoNewPrivs:\s+1$/m.test(state.status) ||
    !/^Seccomp:\s+2$/m.test(state.status)
  )
    throw new Error('Unexpected site crawl process')
}

// A dedicated point-to-point namespace, with no default, LAN or IPv6 route.
// The operator's independent packet filter must also enforce protocol, port
// and post-translation destinations. No network administration in this service.
export function verifyPublicIsolation(
  network: PublicHttpsNetwork,
  state = {
    ...linuxNetwork(),
    routes: readFileSync('/proc/net/route', 'utf8'),
    ipv6: readFileSync('/proc/net/ipv6_route', 'utf8'),
  },
) {
  const [nic] = state.interfaces
  if (
    state.interfaces.length !== 1 ||
    !nic ||
    !isIPv4(nic.address) ||
    !network.own.includes(nic.address) ||
    !/^CapEff:\s+0+$/m.test(state.status) ||
    !/^CapPrm:\s+0+$/m.test(state.status) ||
    !/^NoNewPrivs:\s+1$/m.test(state.status) ||
    !/^Seccomp:\s+2$/m.test(state.status) ||
    state.ipv6.split('\n').some((line) => line && !/\slo\s*$/.test(line))
  )
    throw new Error('Unexpected public fetch namespace')
  const required = new Set(
    [network.nameserver, ...network.destinations.filter(isIPv4)].map((ip) =>
      Buffer.from(ip.split('.').map(Number)).reverse().toString('hex').toUpperCase(),
    ),
  )
  for (const line of state.routes.trim().split('\n').slice(1)) {
    const [device, destination, gateway, flags, , , , mask] = line.split(/\s+/)
    if (
      device !== nic.name ||
      !destination ||
      !required.delete(destination) ||
      gateway !== '00000000' ||
      (flags !== '0001' && flags !== '0005') ||
      mask !== 'FFFFFFFF'
    )
      throw new Error('Unexpected public fetch route')
  }
  if (required.size) throw new Error('Missing public fetch route')
}
