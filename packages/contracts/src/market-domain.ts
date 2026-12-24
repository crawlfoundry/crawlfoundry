import { WebsiteDomain } from './settings.ts'
import { sharedSuffixes } from './site-hosts.ts'

// Country endings with a second level that are never a website of their own.
export const secondLevel = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'me.uk',
  'ltd.uk',
  'plc.uk',
  'co.at',
  'or.at',
  'ac.at',
  'gv.at',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.br',
  'com.mx',
  'com.tr',
  'co.za',
  'co.in',
  'com.cn',
  'com.tw',
  'com.hk',
  'com.sg',
  'co.kr',
  'com.ar',
  'com.es',
  'com.pl',
  'co.il',
  'com.ua',
])

// The domain market data is bought, saved and read under. A website and its www name
// are one target, so every request for market data passes through here once. The name
// of the website itself, crawls, rankings and Search Console keep their spelling.
// A name without a website behind www (www.de, www.co.uk) stays as it is, and so does
// every other subdomain.
export function marketDomain(host: string) {
  if (!host.startsWith('www.')) return host
  const bare = host.slice(4)
  const known =
    WebsiteDomain.safeParse(bare).data === bare &&
    !secondLevel.has(bare) &&
    !sharedSuffixes.includes(bare)
  return known ? bare : host
}
// Both names of one target, the current one first. Market data saved before the names were
// joined may still carry www., so readers of saved data ask for both.
export function marketNames(host: string): [string, ...string[]] {
  const domain = marketDomain(host)
  const www = 'www.' + domain
  return marketDomain(www) === domain ? [domain, www] : [domain]
}
export const MarketDomain = WebsiteDomain.transform(marketDomain)
