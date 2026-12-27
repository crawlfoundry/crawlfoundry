import { z } from 'zod'

// The isolated fetch process and the authenticated provider client must agree
// on address classification. The runtime supplies its native IP primitives.
type Family = 'ipv4' | 'ipv6'
type Subnets = {
  addSubnet: (ip: string, bits: number, family: Family) => void
  check: (ip: string, family: Family) => boolean
}
export function outboundPolicy({
  BlockList,
  isIP,
}: {
  BlockList: new () => Subnets
  isIP: (ip: string) => number
}) {
  // Keep the accepted set smaller than the global unicast ranges. Reject special-use
  // assignments including transition prefixes, internal IPv4 and mapped IPv6.
  const reserved = new BlockList()
  for (const [ip, bits] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['168.63.129.16', 32], // Azure platform virtual IP
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.31.196.0', 24],
    ['192.52.193.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['192.175.48.0', 24],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 3],
    ['2001::', 23],
    ['2001:db8::', 32],
    ['2002::', 16],
    ['2620:4f:8000::', 48],
    ['3fff::', 20],
  ] as const)
    reserved.addSubnet(ip, bits, isIP(ip) === 6 ? 'ipv6' : 'ipv4')
  const globalV6 = new BlockList()
  globalV6.addSubnet('2000::', 3, 'ipv6')

  function publicAddress(ip: string) {
    if (ip.includes('%')) return false
    switch (isIP(ip)) {
      case 4:
        return !reserved.check(ip, 'ipv4')
      case 6:
        return globalV6.check(ip, 'ipv6') && !reserved.check(ip, 'ipv6')
      default:
        return false
    }
  }

  const AllowedOrigin = z
    .string()
    .max(280)
    .refine((raw) => {
      const url = URL.parse(raw)
      return (
        !!url &&
        raw === url.origin &&
        ['https:', 'http:'].includes(url.protocol) &&
        !url.port &&
        !isIP(url.hostname) &&
        url.hostname.length <= 253 &&
        url.hostname.includes('.') &&
        url.hostname.split('.').every((s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) &&
        !/(^|\.)(?:localhost|local|internal|onion|home|invalid|lan|arpa|corp|intranet)$/.test(
          url.hostname,
        )
      )
    })

  return { publicAddress, AllowedOrigin }
}
