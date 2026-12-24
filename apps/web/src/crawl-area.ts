import { CrawlScope } from '@crawlfoundry/contracts/fetch'

// A path as people type or paste it: "blog", "/blog/" or the full address.
export function areaPath(text: string, domain: string) {
  const value = text.trim()
  if (!value) return undefined
  const host = (name: string) => name.replace(/^www\./, '')
  const url = URL.parse(
    /^https?:\/\//i.test(value) ? value : 'https://' + domain + '/' + value.replace(/^\/+/, ''),
  )
  if (!url || host(url.hostname) !== host(domain) || url.search || url.hash) return null
  try {
    const path = decodeURIComponent(url.pathname).replace(/\/+$/, '')
    return path && CrawlScope.safeParse({ include: [path] }).success ? path : null
  } catch {
    return null
  }
}
