import { PublicHttpsOrigin, environmentHost, pageLink } from './fetch.ts'

// Plan 13a. Crawls across subdomains of one website. A crawl of example.com may
// include blog.example.com or shop.example.com when the member chose it. The
// workspace domain and its www twin stay one website and are never a second host.
//
// No public suffix list ships with the repository, so the registrable domain comes
// from a small conservative rule: the last two labels, or the last three below a
// known second level of a country code (co.uk, com.au, co.jp and similar). A domain
// on a shared hosting suffix (github.io, vercel.app and similar) never widens to its
// siblings. A workspace on a deeper name (shop.example.com) only includes its own
// descendants, never its siblings. Unknown private suffixes are the limit of this
// rule: such a workspace widens to the names below its own host only.
const secondLevels = new Set([
  'ac',
  'co',
  'com',
  'edu',
  'gob',
  'gov',
  'gv',
  'ltd',
  'me',
  'mil',
  'net',
  'nhs',
  'nic',
  'or',
  'org',
  'plc',
  'sch',
  'ne',
  'go',
  'lg',
])
export const sharedSuffixes = [
  'appspot.com',
  'azurewebsites.net',
  'blogspot.com',
  'cloudfront.net',
  'firebaseapp.com',
  'fly.dev',
  'github.io',
  'gitlab.io',
  'herokuapp.com',
  'myshopify.com',
  'netlify.app',
  'onrender.com',
  'pages.dev',
  'squarespace.com',
  'vercel.app',
  'web.app',
  'webflow.io',
  'wixsite.com',
  'wordpress.com',
  'workers.dev',
]
// Hosts a run may crawl at most, the workspace host included.
export const siteHostLimit = 50

// The registrable domain of a host by the conservative rule above. Undefined for a
// shared hosting suffix or a name too short to hold one.
export function registrableDomain(host: string) {
  const name = host.toLowerCase()
  if (sharedSuffixes.some((suffix) => name === suffix || name.endsWith('.' + suffix))) return undefined
  const labels = name.split('.')
  if (labels.length < 2) return undefined
  const tld = labels.at(-1) ?? ''
  const second = labels.at(-2) ?? ''
  const country = /^[a-z]{2}$/.test(tld) && secondLevels.has(second)
  if (country && labels.length < 3) return undefined
  return labels.slice(country ? -3 : -2).join('.')
}

// The name whose descendants a run with subdomains may crawl: the registrable domain
// for a workspace on it or its www name, the workspace host itself otherwise.
export function subdomainBase(siteHost: string) {
  const host = siteHost.toLowerCase().replace(/^www\./, '')
  const registrable = registrableDomain(host)
  if (!registrable) return undefined
  return host === registrable ? registrable : host
}

// Whether a run of `siteHost` with subdomains may crawl `host`. Never the site
// itself or its www twin (one website), never a development or staging name and
// never a host outside the base. The fetch service still refuses any name without a
// public address, so a matching name alone never reaches a private network.
export function subdomainOf(host: string, siteHost: string) {
  const name = host.toLowerCase()
  const site = siteHost.toLowerCase()
  const base = subdomainBase(site)
  if (!base || !name.endsWith('.' + base)) return false
  const bare = site.replace(/^www\./, '')
  if (name === bare || name === 'www.' + bare) return false
  if (environmentHost(name, site)) return false
  return PublicHttpsOrigin.safeParse('https://' + name).success
}

// Crawl keys. A page of the run's own origin keeps its path ('/a?b'). A page of
// another host of the run is '//host/a?b'. Keys never leave the crawl: the report
// stores the path with a small host number (CrawlData.hosts, PageRecord.host).
export function hostKey(host: string | undefined, path: string) {
  return host ? '//' + host + path : path
}
export function splitKey(key: string): { host?: string; path: string } {
  if (!key.startsWith('//')) return { path: key }
  const end = key.indexOf('/', 2)
  return end < 0 ? { host: key.slice(2), path: '/' } : { host: key.slice(2, end), path: key.slice(end) }
}
// The key prefix of a key: '' on the run's origin, '//host' elsewhere.
export function keyPrefix(key: string) {
  const { host } = splitKey(key)
  return host ? '//' + host : ''
}

// The crawl key of an absolute link to another host of the run, or undefined. Only
// https names the run includes. A link to the run's own origin is a plain path.
export function siteLinkKey(
  href: string,
  base: string,
  origin: string,
  includes: (host: string) => boolean,
) {
  const url = URL.parse(href, base)
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return undefined
  if (url.origin === origin) return pageLink(url.href, origin, '/')
  if (!includes(url.hostname)) return undefined
  const path = pageLink(url.href, url.origin, '/')
  return path && hostKey(url.hostname, path)
}
