import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import type { TechnicalFacts } from '@crawlfoundry/contracts/evidence'
import { localAsset, pageLink, withinCrawl, type CrawlScope } from '@crawlfoundry/contracts/fetch'
import {
  AssetPath,
  alternateProofLimit,
  assetProofLimit,
  type AssetProof,
} from '@crawlfoundry/contracts/page-relations'
import type { PageSignals } from './page-relations.ts'

export const attr = (element: Tree.Element, key: string) =>
  element.attrs.find((a) => a.name === key)?.value.trim()

// Retain a language/script/region only. Extensions and private subtags are
// deliberately excluded, even when valid in a full BCP 47 language tag.
function language(value: string | undefined) {
  if (!value || !/^[a-z]{2,3}(?:-[a-z]{4})?(?:-(?:[a-z]{2}|\d{3}))?$/i.test(value)) return null
  const [primary, ...parts] = value.toLowerCase().split('-')
  return [
    primary,
    ...parts.map((p) => (p.length === 4 ? p.charAt(0).toUpperCase() + p.slice(1) : p.toUpperCase())),
  ].join('-')
}

function canonical(
  tags: Tree.Element[],
  origin: string,
  path: string,
  base: string | undefined,
  scope?: CrawlScope,
): Pick<TechnicalFacts, 'canonical' | 'canonicalPath'> {
  const only = (canonical: TechnicalFacts['canonical']) => ({ canonical, canonicalPath: null })
  if (tags.length > 1) return only('multiple')
  const tag = tags[0]
  if (!tag) return only('none')
  const href = attr(tag, 'href')
  if (!href || href.length > 2048 || /[\p{Cc}\\]/u.test(href)) return only('unresolved')
  const url = URL.parse(href, base ? origin + base : undefined)
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    return only('unresolved')
  if (url.origin !== origin) return only('external')
  // A canonical keeps its normalized query, so tracking parameters point to the page itself.
  const target = pageLink(url.href, origin, path)
  if (!target || !withinCrawl(scope, target)) return only('unresolved')
  return target === path ? only('self') : { canonical: 'internal', canonicalPath: target }
}

function characters(text: string | undefined) {
  // Count Unicode code points in the untruncated first title and description.
  let total = 0
  if (text) for (let i = 0; i < text.length; i += Number((text.codePointAt(i) ?? 0) > 65535) + 1) total++
  return total
}

function dimension(node: Tree.Element, name: string) {
  const value = attr(node, name)
  return value && /^0*[1-9]\d{0,4}$/.test(value) ? Number(value) : null
}

function priority(asset: AssetProof) {
  if (asset.kind !== 'image') return 1
  if (asset.alt === 'missing') return 4
  if (asset.alt === 'empty') return 3
  return asset.width && asset.height ? 0 : 2
}

// Store one representative declaration per file, preferring missing image metadata.
// Each kind keeps its own allowance (rule set 7), so images never displace scripts.
function remember(assets: AssetProof[], item: AssetProof) {
  let index = assets.findIndex((a) => a.path === item.path && a.kind === item.kind)
  if (index < 0) {
    const same = assets.filter((a) => a.kind === item.kind)
    if (same.length < assetProofLimit) {
      assets.push(item)
      return
    }
    const weakest = same.reduce((low, a) => (priority(a) < priority(low) ? a : low))
    index = assets.indexOf(weakest)
  }
  if (priority(item) > priority(assets[index]!)) assets[index] = item
}

export function technicalFacts(
  nodes: Tree.Element[],
  origin: string,
  path: string,
  base: string | undefined,
  title: string | undefined,
  description: string | undefined,
  signals?: PageSignals,
  scope?: CrawlScope,
) {
  function asset(node: Tree.Element, kind: AssetProof['kind']) {
    if (!signals || !base) return
    const raw = attr(node, kind === 'style' ? 'href' : 'src')
    if (!raw) return
    // A cache-busting query (?v=, ?dpl=) is cut, the file path is kept (rule set 7).
    const path = localAsset(raw, origin, base)
    if (!path || !AssetPath.safeParse(path).success || !withinCrawl(scope, path)) return
    if (kind !== 'image') {
      remember(signals.assets, { kind, path })
      return
    }
    const alt = attr(node, 'alt')
    remember(signals.assets, {
      kind,
      path,
      alt: alt === undefined ? 'missing' : alt ? 'present' : 'empty',
      width: dimension(node, 'width'),
      height: dimension(node, 'height'),
      lazy: attr(node, 'loading')?.toLowerCase() === 'lazy',
    })
  }

  const canonicals: Tree.Element[] = []
  const alternates = new Set<string>()
  // Rule set 10. Distinct alternate URLs per language code, bounded like the proof list.
  const declared = new Map<string, Set<string>>()
  let missingAlt = 0,
    noindex = false,
    languageSet = false
  const values = {
    lang: null as string | null,
    invalidAlternates: 0,
    defaultAlternate: false,
    nofollow: false,
    viewport: false,
    images: 0,
    emptyAlt: 0,
    unsizedImages: 0,
    lazyImages: 0,
    scripts: 0,
    stylesheets: 0,
    titleChars: characters(title),
    descriptionChars: characters(description),
  }
  let refresh = false,
    // Rule set 13. A viewport without width=device-width and a separate mobile address.
    viewportFixed = false,
    mobileAlternate = false,
    selfAlternate = false,
    mixed = 0,
    forms = 0,
    scriptLinks = 0
  const secure = origin.startsWith('https:')
  const insecure = (value: string | undefined) => secure && !!value && /^http:\/\//i.test(value)
  for (const node of nodes) {
    if (
      ['iframe', 'source', 'video', 'audio', 'embed', 'track'].includes(node.tagName) &&
      insecure(attr(node, 'src'))
    )
      mixed++
    switch (node.tagName) {
      case 'a':
        if (
          /^(?:javascript|vbscript|data):/i.test(attr(node, 'href')?.replace(/[\s\p{Cc}]+/gu, '') ?? '')
        )
          scriptLinks++
        break
      case 'form':
        if (insecure(attr(node, 'action'))) forms++
        break
      case 'object':
        if (insecure(attr(node, 'data'))) mixed++
        break
      case 'html': {
        const code = attr(node, 'lang')
        languageSet = !!code
        values.lang = language(code)
        break
      }
      case 'link': {
        const rel = new Set(attr(node, 'rel')?.toLowerCase().split(/\s+/))
        if (rel.has('canonical')) canonicals.push(node)
        if (rel.has('stylesheet') && attr(node, 'href')) {
          values.stylesheets++
          asset(node, 'style')
        }
        if (
          ['stylesheet', 'icon', 'preload', 'modulepreload'].some((r) => rel.has(r)) &&
          insecure(attr(node, 'href'))
        )
          mixed++
        const code = attr(node, 'hreflang')
        if (
          rel.has('alternate') &&
          attr(node, 'href') &&
          /\bhandheld\b|max-(?:device-)?width/i.test(attr(node, 'media') ?? '')
        )
          mobileAlternate = true
        if (!rel.has('alternate') || code === undefined) break
        const href = attr(node, 'href')
        const url = href && href.length <= 900 ? URL.parse(href, base ? origin + base : undefined) : null
        const lang = language(code)
        if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
          values.invalidAlternates++
        else {
          if (code.toLowerCase() === 'x-default') values.defaultAlternate = true
          else if (lang) alternates.add(lang)
          else {
            values.invalidAlternates++
            break
          }
          const key = lang ?? 'x-default'
          const urls = declared.get(key) ?? new Set<string>()
          if (urls.size < 2 && declared.size <= alternateProofLimit) {
            urls.add(url.href.replace(/#.*$/, ''))
            declared.set(key, urls)
          }
          const target = pageLink(url.href, origin, path)
          if (target === path) selfAlternate = true
          if (signals) {
            // Another origin or an excluded path is never fetched for this page.
            if (!target || !withinCrawl(scope, target)) signals.outside = true
            // Bound transient addresses. An incomplete list cannot prove a missing return link.
            else if (signals.alternates && !signals.alternates.has(target)) {
              signals.alternates.set(target, lang ?? 'x-default')
              if (signals.alternates.size > alternateProofLimit) signals.alternates = null
            }
          }
        }
        break
      }
      case 'meta': {
        const name = attr(node, 'name')?.toLowerCase()
        const content = attr(node, 'content')
        if (name === 'viewport' && content) {
          values.viewport = true
          viewportFixed = !/(?:^|[,;\s])width\s*=\s*device-width\b/i.test(content)
        }
        // A delayed reload and a client-side redirect are both reported.
        if (attr(node, 'http-equiv')?.toLowerCase() === 'refresh' && content) refresh = true
        if (name === 'robots' && content) {
          // "none" is also a value of max-image-preview. A parameter
          // belongs to its directive even with whitespace after the colon.
          const directives = new Set(
            content
              .toLowerCase()
              .replace(/\s*:\s*/g, ':')
              .split(/[,\s]+/),
          )
          noindex ||= directives.has('noindex') || directives.has('none')
          values.nofollow ||= directives.has('nofollow') || directives.has('none')
        }
        break
      }
      case 'img': {
        if (insecure(attr(node, 'src'))) mixed++
        values.images++
        asset(node, 'image')
        const alt = attr(node, 'alt')
        if (alt === undefined) missingAlt++
        else if (!alt) values.emptyAlt++
        if (attr(node, 'loading')?.toLowerCase() === 'lazy') values.lazyImages++
        if (!['width', 'height'].every((key) => /^0*[1-9]\d*$/.test(attr(node, key) ?? '')))
          values.unsizedImages++
        break
      }
      case 'script':
        if (insecure(attr(node, 'src'))) mixed++
        if (attr(node, 'src')) {
          values.scripts++
          asset(node, 'script')
        }
        break
    }
  }
  const duplicateAlternates = [...declared.values()].filter((urls) => urls.size > 1).length
  const technical: TechnicalFacts = {
    ...values,
    ...canonical(canonicals, origin, path, base, scope),
    alternates: alternates.size,
    ...(refresh ? { refresh: true as const } : {}),
    ...(viewportFixed ? { viewportFixed: true as const } : {}),
    ...(mobileAlternate ? { mobileAlternate: true as const } : {}),
    ...(selfAlternate ? { selfAlternate: true as const } : {}),
    ...(mixed ? { mixed } : {}),
    ...(forms ? { forms } : {}),
    ...(scriptLinks ? { scriptLinks } : {}),
    ...(duplicateAlternates ? { duplicateAlternates } : {}),
  }
  return { technical, language: languageSet, missingAlt, noindex, canonicals: canonicals.length }
}
