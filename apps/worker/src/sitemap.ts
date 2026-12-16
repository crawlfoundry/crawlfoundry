import { parseXml, XmlElement } from '@rgrove/parse-xml'
import { localLink, withinCrawl, type CrawlScope, type FetchPage } from '@crawlfoundry/contracts/fetch'
import type { Discovery } from '@crawlfoundry/core/worker'

const rootPath = '/sitemap.xml'
// Child sitemaps of one index. Each file stays within 512 KiB.
const childSitemaps = 10
const schema = 'http://www.sitemaps.org/schemas/sitemap/0.9'

// Only direct loc children count. Ignore nested image, video and news extensions.
// Never resolve external entities or let a sitemap introduce another origin.
function parse(text: string, origin: string, parent: string, max: number, scope?: CrawlScope) {
  if (/<!DOCTYPE/i.test(text) || Buffer.byteLength(text) > 524288) return
  const root = parseXml(text, { maxElementDepth: 16 }).root
  if (!root || (root.attributes.xmlns && root.attributes.xmlns !== schema)) return
  const index = root.name === 'sitemapindex'
  if (index ? parent !== rootPath : root.name !== 'urlset') return
  const paths = new Set<string>()
  const directory = parent.slice(0, parent.lastIndexOf('/') + 1)
  let limited = false
  for (const entry of root.children) {
    if (!(entry instanceof XmlElement) || entry.name !== (index ? 'sitemap' : 'url')) continue
    const locations = entry.children.filter(
      (c): c is XmlElement => c instanceof XmlElement && c.name === 'loc',
    )
    const loc = locations[0]
    if (locations.length !== 1 || !loc || loc.children.some((c) => c instanceof XmlElement)) {
      limited = true
      continue
    }
    const value = loc.text.trim()
    const path = /^https:\/\//i.test(value) && !value.includes('#') && localLink(value, origin, '/')
    if (
      !path ||
      !path.startsWith(directory) ||
      !withinCrawl(scope, path, index) ||
      path === rootPath ||
      (index ? !/\.xml$/i.test(path) : /\.(?:xml|m?js|gz)$/i.test(path))
    ) {
      limited = true
      continue
    }
    paths.add(path)
    if (paths.size > (index ? childSitemaps : max)) {
      paths.delete(path)
      limited = true
      break
    }
  }
  return { paths, index, limited }
}

export function sitemapDiscovery(
  origin: string,
  run: string,
  limit: number,
  fetch: FetchPage,
  signal: AbortSignal,
  scope?: CrawlScope,
): NonNullable<Discovery['sitemap']> {
  async function load() {
    // Index files and child sitemaps arrive at one request per second.
    const budget = AbortSignal.any([signal, AbortSignal.timeout(Math.min(60_000, 12_000 + limit * 10))])
    const paths = new Set<string>()
    const pending = [rootPath]
    let limited = false
    for (const path of pending) {
      signal.throwIfAborted()
      if (budget.aborted || paths.size >= limit) {
        limited = true
        break
      }
      const result = await fetch({ origin, run, path, resource: 'sitemap' }, budget)
      signal.throwIfAborted()
      if (!result.ok && (result.reason === 'denied' || result.reason === 'interrupted'))
        return { denied: true } as const
      let map
      if (result.ok && result.path === path && !result.redirects && result.status === 200) {
        try {
          map = parse(result.html, origin, path, limit, scope)
        } catch {
          // A malformed document never yields links, diagnostics or content.
        }
      }
      if (!map) {
        limited = true
        if (!result.ok && (result.reason === 'unreachable' || result.reason === 'busy')) break
        continue
      }
      limited ||= map.limited
      if (map.index) pending.push(...map.paths)
      else
        for (const next of map.paths) {
          if (paths.size >= limit) {
            limited = true
            break
          }
          paths.add(next)
        }
    }
    return { paths, limited: limited || !paths.size }
  }
  // An HTML fallback shares discovery with the first attempt.
  let loaded: ReturnType<typeof load> | undefined
  return () => (loaded ??= load())
}
