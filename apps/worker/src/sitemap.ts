import { setTimeout as delay } from 'node:timers/promises'
import { parseXml, XmlElement } from '@rgrove/parse-xml'
import {
  localLink,
  exactPageLink,
  pageLink,
  pathOnly,
  withinCrawl,
  type CrawlScope,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import { alternatePair, type Discovery } from '@crawlfoundry/core/worker'

const rootPath = '/sitemap.xml'
// Tried after robots.txt and /sitemap.xml. A missing guess never marks the read as cut.
const guessedPaths = ['/sitemap_index.xml']
// Child sitemaps of all indexes, bounded by the page limit as well.
export const childSitemaps = 500
const schema = 'http://www.sitemaps.org/schemas/sitemap/0.9'

type Languages = [path: string, lang: string, target: string][]
const languageLimit = 10_000

function readLanguages(
  list: Languages,
  root: XmlElement,
  entry: XmlElement,
  path: string,
  origin: string,
  scope?: CrawlScope,
) {
  for (const child of entry.children) {
    if (!(child instanceof XmlElement) || !child.name.endsWith(':link')) continue
    const key = 'xmlns:' + child.name.slice(0, -5)
    const ns = child.attributes[key] ?? entry.attributes[key] ?? root.attributes[key]
    const { rel, hreflang, href } = child.attributes
    if (
      ns !== 'http://www.w3.org/1999/xhtml' ||
      rel?.toLowerCase() !== 'alternate' ||
      hreflang === undefined
    )
      continue
    if (list.length >= languageLimit) return true
    const pair = alternatePair(hreflang, href ?? '', origin, scope)
    list.push([path, pair?.lang ?? '', pair?.target ?? ''])
  }
  return false
}

// Only direct loc children count. The gateway already dropped image, video and news
// extensions (compactSitemap). Never resolve external entities or let a sitemap
// introduce another origin. Any local path of the same origin is accepted, also
// outside the directory of the sitemap file.
function namesPage(value: string, origin: string) {
  const [address = ''] = value.split('#')
  return !!pageLink(address.replace(/^https?:/i, new URL(origin).protocol), origin, '/')
}

function sitemapRoot(text: string) {
  if (/<!DOCTYPE/i.test(text)) return
  // Root, declaration and at most ten tags per entry including CDATA and a second address.
  let tags = 0
  for (const tag of text.matchAll(/<[^<>]*>/g)) {
    if (++tags > 3 + 10 * 50_000) return
    if (tag[0] !== '<loc>') continue
    const start = tag.index + 5
    const end = text.indexOf('<', start)
    if (end < 0 || end - start > 4096) return
    if (!text.startsWith('</loc>', end) && !text.startsWith('<![CDATA[', end)) return
  }
  return parseXml(text, { maxElementDepth: 16 }).root
}

function parse(text: string, origin: string, root: boolean, max: number, scope?: CrawlScope) {
  const document = sitemapRoot(text)
  if (!document || (document.attributes.xmlns !== undefined && document.attributes.xmlns !== schema))
    return
  const index = document.name === 'sitemapindex'
  if (index ? !root : document.name !== 'urlset') return
  const paths = new Set<string>()
  // When a page last changed, as the sitemap says.
  const dates = new Map<string, number>()
  const languages: Languages = []
  let languageCut = document.attributes['cf-lang-cut'] === '1'
  let ignored = 0
  let otherScheme = 0
  let limited = document.attributes['cf-cut'] === '1'
  for (const entry of document.children) {
    if (!(entry instanceof XmlElement)) continue
    if (entry.name !== (index ? 'sitemap' : 'url')) return
    if (entry.attributes.xmlns !== undefined && entry.attributes.xmlns !== schema) return
    const locations = entry.children.filter(
      (c): c is XmlElement => c instanceof XmlElement && c.name === 'loc',
    )
    const loc = locations[0]
    if (locations.length !== 1 || !loc || loc.children.some((c) => c instanceof XmlElement)) {
      ignored++
      limited = true
      continue
    }
    if (loc.attributes.xmlns !== undefined && loc.attributes.xmlns !== schema) return
    const value = loc.text.trim()
    const path =
      /^https?:\/\//i.test(value) &&
      value.length <= 4096 &&
      !value.includes('#') &&
      (index ? localLink : exactPageLink)(value, origin, '/')
    if (
      !path ||
      path.length > 600 ||
      (!index && (path === rootPath || /\.(?:xml|m?js|gz)$/i.test(pathOnly(path))))
    ) {
      if (/^http:\/\//i.test(value) && origin.startsWith('https:')) otherScheme++
      ignored++
      // An entry that no page of this crawl can match is only counted. One that names a
      // page in another spelling leaves open which pages the sitemap lists.
      limited ||= index || (path ? path.length > 600 : namesPage(value, origin))
      continue
    }
    if (!withinCrawl(scope, path, index)) {
      if (index) limited = true
      continue
    }
    paths.add(path)
    if (paths.size > (index ? childSitemaps : max)) {
      paths.delete(path)
      limited = true
      break
    }
    if (index) continue
    languageCut ||= readLanguages(languages, document, entry, path, origin, scope)
    const changed = entry.children.find(
      (c): c is XmlElement => c instanceof XmlElement && c.name === 'lastmod',
    )
    const at = changed ? Date.parse(changed.text.trim()) : NaN
    if (at > 0) dates.set(path, at)
  }
  return { paths, dates, index, limited, ignored, otherScheme, languages, languageCut }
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
    const languages: Languages = []
    let languageCut = false
    let otherScheme = 0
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
    const policy = await read('/robots.txt', 'robots')
    if (!policy.ok && (policy.reason === 'denied' || policy.reason === 'interrupted'))
      return { denied: true } as const
    const declared = new Set<string>()
    function declare(text: string) {
      for (const line of text.split('\n')) {
        if (!/^https?:\/\//i.test(line)) continue
        const path = localLink(line, origin, '/')
        if (path && withinCrawl(scope, path, true)) declared.add(path)
        else limited = true
      }
    }
    if (!policy.ok || policy.status >= 500) limited = true
    if (policy.ok && policy.status === 200) declare(policy.html)
    const roots = [...declared, ...[rootPath, ...guessedPaths].filter((path) => !declared.has(path))]
    const pending = roots.map((path) => ({ path, root: true }))
    const seen = new Set<string>()
    function recordUnreadable(path: string, root: boolean, result: Awaited<ReturnType<typeof read>>) {
      // A declared file or a child that cannot be read cuts the list. A missing default
      // or guessed file does not: no pages at all still count as unavailable below.
      const expected = declared.has(path) || !root
      if (expected || (!result.ok && path === rootPath) || (result.ok && result.status === 200))
        limited = true
      const answered =
        result.ok ||
        (!result.unreadable && ['unsupported', 'redirect', 'robots'].includes(result.reason))
      const invalidRoot =
        path === rootPath && (result.ok ? result.status === 200 : result.reason === 'unsupported')
      if (answered && (expected || invalidRoot)) {
        files++
        if (filePaths.length < 4) filePaths.push(path)
      }
    }

    function readMap(result: Awaited<ReturnType<typeof read>>, root: boolean) {
      if (!result.ok || result.status !== 200) return
      try {
        return parse(result.html, origin, root, limit, scope)
      } catch {
        return undefined
      }
    }

    function include(map: NonNullable<ReturnType<typeof parse>>) {
      limited ||= map.limited
      ignored += map.ignored
      otherScheme += map.otherScheme
      languageCut ||= map.languageCut || languages.length + map.languages.length > languageLimit
      languages.push(...map.languages.slice(0, languageLimit - languages.length))
      for (const next of map.paths) {
        if (map.index ? ++children > childLimit : paths.size >= limit) {
          limited = true
          break
        }
        if (map.index) pending.push({ path: next, root: false })
        else {
          paths.add(next)
          const changed = map.dates.get(next)
          if (changed) dates.set(next, changed)
        }
      }
    }

    for (let at = 0; at < pending.length; at++) {
      const { path, root } = pending[at]!
      signal.throwIfAborted()
      if (seen.has(path)) continue
      // Guesses only fill in when nothing else listed a page, after every child.
      const guess = root && guessedPaths.includes(path) && !declared.has(path)
      if (guess && pending.slice(at + 1).some((next) => !guessedPaths.includes(next.path))) {
        pending.push({ path, root })
        continue
      }
      if (guess && paths.size) continue
      seen.add(path)
      if (budget.aborted || paths.size >= limit) {
        limited = true
        break
      }
      const result = await read(path, 'sitemap')
      if (!result.ok && (result.reason === 'denied' || result.reason === 'interrupted'))
        return { denied: true } as const
      const map = readMap(result, root)
      if (!map) {
        recordUnreadable(path, root, result)
        if (
          !result.ok &&
          (result.reason === 'unreachable' || result.reason === 'busy' || result.reason === 'throttled')
        )
          break
        continue
      }
      include(map)
    }
    return {
      paths,
      limited: limited || !paths.size,
      ignored,
      dates,
      ...(files ? { files, filePaths } : {}),
      ...(otherScheme && { otherScheme }),
      ...(languages.length && { languages }),
      ...((languageCut || limited) && { languageCut: true }),
    }
  }
  // An HTML fallback shares discovery with the first attempt.
  let loaded: ReturnType<typeof load> | undefined
  return () => (loaded ??= load())
}
