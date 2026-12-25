import { setTimeout as delay } from 'node:timers/promises'
import { parseXml, XmlElement } from '@rgrove/parse-xml'
import {
  localLink,
  pageLink,
  pathOnly,
  withinCrawl,
  type CrawlScope,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import type { Discovery } from '@crawlfoundry/core/worker'

const rootPath = '/sitemap.xml'
// Tried after robots.txt and /sitemap.xml. A missing guess never marks the read as cut.
const guessedPaths = ['/sitemap_index.xml']
// Child sitemaps of all indexes, bounded by the page limit as well.
export const childSitemaps = 500
const schema = 'http://www.sitemaps.org/schemas/sitemap/0.9'

// Only direct loc children count. The gateway already dropped image, video and news
// extensions (compactSitemap). Never resolve external entities or let a sitemap
// introduce another origin. Any local path of the same origin is accepted, also
// outside the directory of the sitemap file.
function parse(text: string, origin: string, root: boolean, max: number, scope?: CrawlScope) {
  if (/<!DOCTYPE/i.test(text)) return
  const document = parseXml(text, { maxElementDepth: 16 }).root
  if (!document || (document.attributes.xmlns && document.attributes.xmlns !== schema)) return
  const index = document.name === 'sitemapindex'
  if (index ? !root : document.name !== 'urlset') return
  const paths = new Set<string>()
  // When a page last changed, as the sitemap says.
  const dates = new Map<string, number>()
  // Entries no request may check are counted, not treated as a cut sitemap.
  let ignored = 0
  let limited = document.attributes['cf-cut'] === '1'
  for (const entry of document.children) {
    if (!(entry instanceof XmlElement) || entry.name !== (index ? 'sitemap' : 'url')) continue
    const locations = entry.children.filter(
      (c): c is XmlElement => c instanceof XmlElement && c.name === 'loc',
    )
    const loc = locations[0]
    if (locations.length !== 1 || !loc || loc.children.some((c) => c instanceof XmlElement)) {
      ignored++
      continue
    }
    const value = loc.text.trim()
    const path =
      /^https?:\/\//i.test(value) &&
      !value.includes('#') &&
      (index ? localLink : pageLink)(
        value.replace(/^http:/i, origin.startsWith('https:') ? 'https:' : 'http:'),
        origin,
        '/',
      )
    if (!path || (!index && (path === rootPath || /\.(?:xml|m?js|gz)$/i.test(pathOnly(path))))) {
      ignored++
      continue
    }
    // Paths outside the chosen scope are left out on purpose.
    if (!withinCrawl(scope, path, index)) continue
    paths.add(path)
    if (paths.size > (index ? childSitemaps : max)) {
      paths.delete(path)
      limited = true
      break
    }
    if (index) continue
    const changed = entry.children.find(
      (c): c is XmlElement => c instanceof XmlElement && c.name === 'lastmod',
    )
    const at = changed ? Date.parse(changed.text.trim()) : NaN
    if (at > 0) dates.set(path, at)
  }
  return { paths, dates, index, limited, ignored }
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
    // Index files and child sitemaps arrive at the polite pace of the host.
    const budget = AbortSignal.any([signal, AbortSignal.timeout(300_000)])
    const paths = new Set<string>()
    const dates = new Map<string, number>()
    let limited = false
    let ignored = 0
    let children = 0
    // Rule set 10. Sitemap files that answered but could not be read: declared in
    // robots.txt, listed in an index, or the default file answering 200 with no valid
    // sitemap. A rate limited or unreachable host is not a fault of the file.
    let files = 0
    const filePaths: string[] = []
    const childLimit = Math.min(childSitemaps, Math.max(10, limit))
    const read = async (path: string, resource: 'sitemap' | 'robots') => {
      let result = await fetch({ origin, run, path, resource }, budget)
      // A rate limited host gets its pause, at most three times per file within the budget.
      for (let retry = 0; retry < 3 && !result.ok && result.reason === 'throttled'; retry++) {
        const ready = await delay(result.retryAfter ?? 1000, true, { signal: budget }).catch(() => false)
        signal.throwIfAborted()
        if (!ready) break
        result = await fetch({ origin, run, path, resource }, budget)
      }
      signal.throwIfAborted()
      return result
    }
    // robots.txt names further sitemaps. Only those of this origin can be read.
    const declared: string[] = []
    const policy = await read('/robots.txt', 'robots')
    if (!policy.ok && (policy.reason === 'denied' || policy.reason === 'interrupted'))
      return { denied: true } as const
    if (policy.ok && policy.status === 200)
      for (const line of policy.html.split('\n')) {
        if (!/^https?:\/\//i.test(line)) continue
        const path = localLink(
          line.replace(/^http:/i, origin.startsWith('https:') ? 'https:' : 'http:'),
          origin,
          '/',
        )
        if (path && !declared.includes(path)) declared.push(path)
      }
    const roots = [
      ...declared,
      ...[rootPath, ...guessedPaths].filter((path) => !declared.includes(path)),
    ]
    const pending = roots.map((path) => ({ path, root: true }))
    const seen = new Set<string>()
    function recordUnreadable(path: string, root: boolean, result: Awaited<ReturnType<typeof read>>) {
      // A declared file or a child that cannot be read cuts the list. A missing default
      // or guessed file does not: no pages at all still count as unavailable below.
      const expected = declared.includes(path) || !root
      if (expected) limited = true
      const answered =
        result.ok || ['unsupported', 'oversize', 'redirect', 'robots'].includes(result.reason)
      if (answered && (expected || (result.ok && result.status === 200 && path === rootPath))) {
        files++
        if (filePaths.length < 4) filePaths.push(path)
      }
    }

    for (let at = 0; at < pending.length; at++) {
      const { path, root } = pending[at]!
      signal.throwIfAborted()
      if (seen.has(path)) continue
      // Guesses only fill in when nothing else listed a page, after every child.
      const guess = guessedPaths.includes(path) && !declared.includes(path)
      if (guess && pending.slice(at + 1).some((next) => !guessedPaths.includes(next.path))) {
        pending.push({ path, root })
        continue
      }
      seen.add(path)
      if (guess && paths.size) continue
      if (budget.aborted || paths.size >= limit) {
        limited = true
        break
      }
      const result = await read(path, 'sitemap')
      if (!result.ok && (result.reason === 'denied' || result.reason === 'interrupted'))
        return { denied: true } as const
      let map
      // Same-origin redirects are followed by the gateway. The final path is read.
      if (result.ok && result.status === 200) {
        try {
          map = parse(result.html, origin, root, limit, scope)
        } catch {
          // A malformed document never yields links, diagnostics or content.
        }
      }
      if (!map) {
        recordUnreadable(path, root, result)
        if (
          !result.ok &&
          (result.reason === 'unreachable' || result.reason === 'busy' || result.reason === 'throttled')
        )
          break
        continue
      }
      limited ||= map.limited
      ignored += map.ignored
      if (map.index)
        for (const child of map.paths) {
          if (++children > childLimit) {
            limited = true
            break
          }
          pending.push({ path: child, root: false })
        }
      else
        for (const next of map.paths) {
          if (paths.size >= limit) {
            limited = true
            break
          }
          paths.add(next)
          const changed = map.dates.get(next)
          if (changed) dates.set(next, changed)
        }
    }
    return {
      paths,
      limited: limited || !paths.size,
      ignored,
      dates,
      ...(files ? { files, filePaths } : {}),
    }
  }
  // An HTML fallback shares discovery with the first attempt.
  let loaded: ReturnType<typeof load> | undefined
  return () => (loaded ??= load())
}
