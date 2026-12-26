import { CrawlPath, pageQuery } from '@crawlfoundry/contracts/fetch'
import { Fault } from './fault.ts'

// Addresses of one website as people and programs name them. The name with and without www
// is one website, every other host is a foreign one.
export const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, '')
export function originsOf(host: string): [string, string] {
  const bare = bareHost(host)
  const twin = host.toLowerCase() === bare ? 'www.' + bare : bare
  return ['https://' + host.toLowerCase(), 'https://' + twin]
}
const unusable = (field: string) =>
  new Fault('invalid_request', { fields: [{ path: field, issue: 'needs_plain_address_or_path' }] })

// An address or a path. A foreign host is answered like an unknown one. Addresses that carry
// credentials or belong to an account never leave the installation (pageQuery, PagePath).
export function ownAddress(host: string, raw: string, field: string) {
  const value = raw.trim()
  const url = value.startsWith('/')
    ? URL.parse(value, 'https://' + host)
    : URL.parse(/^https?:\/\//i.test(value) ? value : 'https://' + value)
  if (!url || url.username || url.password || url.port) throw unusable(field)
  if (bareHost(url.hostname) !== bareHost(host)) throw new Fault('not_found')
  const query = pageQuery(url.search)
  const path = url.pathname + (query ? '?' + query : '')
  if (query === undefined || !CrawlPath.safeParse(path).success) throw unusable(field)
  return { host: url.hostname, path }
}
