import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { foldWhitespace } from '@crawlfoundry/contracts/whitespace'
import { pageCountLimit, technicalCounters, type TechnicalFacts } from '@crawlfoundry/contracts/evidence'
import {
  comparisonPath,
  exactPageLink,
  localAsset,
  restrictRobots,
  withinCrawl,
  type HeadLink,
  type CrawlScope,
  type RobotDirectives,
} from '@crawlfoundry/contracts/fetch'
import { AssetPath, assetProofLimit, type AssetProof } from '@crawlfoundry/contracts/page-relations'
import { addPair, alternatePair, language, summarizeLanguages } from './alternates.ts'
import type { PageSignals } from './page-relations.ts'
import { attr, elements, inHead } from './audit-document.ts'
import { digest } from './digest.ts'
import { parse } from './page-parser.ts'

export function destination(value: string, base: string | undefined) {
  if (!value || value.length > 2048 || /[\p{Cc}\\]/u.test(value)) return
  const url = URL.parse(value, base)
  return url && /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : undefined
}

// One preferred address from the HTTP answer and the HTML head together. Equal targets
// count once. `address` is the comparable form of a target on another origin.
function canonical(origin: string, path: string, scope?: CrawlScope) {
  type Result = Pick<TechnicalFacts, 'canonical' | 'canonicalPath' | 'canonicalProblem'> & {
    address?: string
  }
  let result: Result = { canonical: 'none', canonicalPath: null }
  let first: string | undefined
  function add(href: string, base: string | undefined) {
    if (result.canonical === 'multiple') return
    const address = destination(href, base)
    const url = address && URL.parse(address)
    if (!url) {
      result = {
        canonical: 'unresolved',
        canonicalPath: null,
        canonicalProblem: base ? 'invalid' : 'unchecked',
      }
      return
    }
    url.hash = ''
    const target = exactPageLink(url.href, url.origin, '/')
    const compared = target ?? comparisonPath(url)
    const key = compared ? url.origin + compared : url.href
    if (first && first !== key) {
      result = { canonical: 'multiple', canonicalPath: null }
      return
    }
    first = key
    if (result.canonicalProblem === 'invalid') return
    if (url.origin !== origin) result = { canonical: 'external', canonicalPath: null, address: key }
    else if (!target || target.length > 600 || !withinCrawl(scope, target))
      result = {
        canonical: 'unresolved',
        canonicalPath: null,
        canonicalProblem: target ? 'outside' : 'unchecked',
      }
    else
      result =
        target === path
          ? { canonical: 'self', canonicalPath: null }
          : { canonical: 'internal', canonicalPath: target }
  }
  return { add, read: () => result }
}

function characters(text: string | undefined) {
  // Count Unicode code points in the untruncated first title and description.
  if (text) text = foldWhitespace(text).trim()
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
  if (asset.candidate) return -1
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
      return true
    }
    const weakest = same.reduce((low, a) => (priority(a) < priority(low) ? a : low))
    index = assets.indexOf(weakest)
  }
  const old = assets[index]!
  const same = old.path === item.path
  if (same && (old.variant || item.variant)) {
    old.variant = true
    item.variant = true
  }
  if (priority(item) > priority(old)) assets[index] = item
  return same
}

function refreshTarget(content: string | undefined, base: string | undefined) {
  if (!content || content.length > 2048) return false
  const match = /^\d+(?:\.\d+)?(?:\s*[,;]\s*(.*))?$/.exec(content)
  if (!match) return false
  if (!match[1]) return true
  const raw = match[1].replace(/^url\s*=\s*/i, '').trim()
  const href = raw.replace(/^(['"])(.*)\1$/, '$2')
  if (!href || /^['"]/.test(href)) return false
  const url = URL.parse(href, base)
  return url?.protocol === 'https:' || url?.protocol === 'http:'
}

function viewportWidth(content: string) {
  const values = content.matchAll(/(?:^|[,;\s])width\s*=\s*([^,;\s]+)/gi)
  let width: string | undefined
  for (const match of values) width = match[1]?.toLowerCase()
  if (width === 'device-width') return 'device'
  if (width && /^\d+(?:\.\d+)?$/.test(width) && Number(width) > 0) return 'fixed'
  return /(?:^|[,;\s])width\b/i.test(content) ? 'invalid' : 'missing'
}

function executable(node: Tree.Element) {
  const type = attr(node, 'type')?.toLowerCase().split(';', 1)[0]?.trim()
  if (attr(node, 'nomodule') !== undefined) return false
  if (type && type !== 'module' && !/^(application|text)\/(java|ecma)script$/.test(type)) return false
  return !!attr(node, 'src') || node.childNodes.some((n) => 'value' in n && !!n.value.trim())
}

// Keep commas in data URLs. Only accept simple, valid width and density descriptors.
function* sources(value: string) {
  const tokens = /[^\s,]\S*/g
  for (let token = tokens.exec(value); token; token = tokens.exec(value)) {
    const url = token[0]
    if (url.endsWith(',')) {
      yield url.slice(0, -1)
      continue
    }
    const comma = value.indexOf(',', tokens.lastIndex)
    const end = comma < 0 ? value.length : comma
    const descriptor = value.slice(tokens.lastIndex, end).trim()
    tokens.lastIndex = end + 1
    if (!descriptor || /^(?:[1-9]\d*w|(?:\d+|\d*\.\d+)x)$/.test(descriptor)) yield url
  }
}

function submitOverride(node: Tree.Element) {
  const type = attr(node, 'type')?.toLowerCase()
  if (node.tagName === 'button') return !type || type === 'submit'
  return node.tagName === 'input' && (type === 'submit' || type === 'image')
}

function imageSize(node: Tree.Element, source: Tree.Element) {
  const size = (key: string) =>
    dimension(source !== node && attr(source, key) !== undefined ? source : node, key)
  return { width: size('width'), height: size('height') }
}

export function technicalFacts(
  nodes: Tree.Element[],
  origin: string,
  path: string,
  base: string | undefined,
  title: string | undefined,
  description: string | undefined,
  signals: PageSignals,
  options: {
    scope?: CrawlScope | undefined
    // Further hosts of the run (plan 13a): the page's key prefix and the run's origin.
    site?: { prefix: string; origin: string } | undefined
    // Canonical and language links of the HTTP answer.
    headLinks?: readonly HeadLink[] | undefined
    // The digest of the separate mobile address this page has to announce.
    mobileTarget?: string | undefined
    // Receives an external canonical, which the stored facts never name.
    comparison?: { canonical?: string } | undefined
  } = {},
) {
  const { scope, site, headLinks, mobileTarget, comparison } = options
  let assetsIncomplete = !base
  let candidateBudget = assetProofLimit * 10
  function asset(
    node: Tree.Element,
    kind: AssetProof['kind'],
    raw = attr(node, kind === 'style' ? 'href' : 'src'),
    source = node,
    candidate = false,
  ) {
    // Embedded data is no file of the site.
    if (!raw || /^(?:data|blob):/i.test(raw)) return
    if (candidate && --candidateBudget < 0) {
      assetsIncomplete = true
      return
    }
    const href = destination(raw, base)
    // A file of another host never belongs to the file check, so it leaves no gap.
    if (href && new URL(href).origin !== origin) return
    // A cache-busting query (?v=, ?dpl=) is cut, the file path is kept (rule set 7).
    const path = href && localAsset(href, origin, '/')
    if (!path || !AssetPath.safeParse(path).success || !withinCrawl(scope, path)) {
      assetsIncomplete = true
      return
    }
    const variant = /^[^#]*\?/.test(raw) ? { variant: true as const } : {}
    if (kind !== 'image') {
      if (!remember(signals.assets, { kind, path, ...variant })) assetsIncomplete = true
      return
    }
    const alt = attr(node, 'alt')
    const kept = remember(signals.assets, {
      kind,
      path,
      ...variant,
      ...(candidate && { candidate: true as const }),
      alt: alt === undefined ? 'missing' : alt ? 'present' : 'empty',
      ...imageSize(node, source),
      lazy: attr(node, 'loading')?.toLowerCase() === 'lazy',
    })
    if (!kept) assetsIncomplete = true
  }

  const preferred = canonical(origin, path, scope)
  const languageSources = new Set<'html' | 'http'>()
  const meta: RobotDirectives = { noindex: false, nofollow: false }
  let missingAlt = 0,
    languageSet = false,
    invalidLanguage = false
  const values = {
    lang: null as string | null,
    invalidAlternates: 0,
    defaultAlternate: false,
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
  let width: ReturnType<typeof viewportWidth> | undefined
  let refresh = false,
    invalidRefresh = false,
    clickLinks = 0,
    mobileAlternate = false,
    mixed = 0,
    forms = 0,
    scriptLinks = 0
  const secure = origin.startsWith('https:')
  const insecure = (value: string | undefined) =>
    secure && !!value && value.length <= 2048 && URL.parse(value, base)?.protocol === 'http:'
  function pagination(node: Tree.Element, rel: Set<string>) {
    for (const key of ['next', 'prev'] as const) {
      if (!rel.has(key)) continue
      const href = destination(attr(node, 'href') ?? '', base)
      const target = href && exactPageLink(href, origin, '/')
      signals[key] = target && withinCrawl(scope, target) ? target : undefined
    }
  }
  function alternate(code: string, href: string, source: 'http' | 'html') {
    languageSources.add(source)
    if (!signals.alternates) return
    const pair = alternatePair(code, href, site?.origin ?? origin, scope)
    if (pair) addPair(signals, pair.lang, pair.target)
    else values.invalidAlternates++
  }

  for (const link of headLinks ?? []) {
    if (link.lang === undefined) preferred.add(link.href, origin + path)
    else alternate(link.lang, link.href, 'http')
  }

  function inspectLink(node: Tree.Element) {
    const rel = new Set(attr(node, 'rel')?.toLowerCase().split(/\s+/))
    const head = inHead(node)
    if (head && rel.has('canonical')) preferred.add(attr(node, 'href') ?? '', base)
    if (head) pagination(node, rel)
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
    ) {
      const candidate = URL.parse(attr(node, 'href')!, base)
      if (candidate) candidate.hash = ''
      mobileAlternate ||= !mobileTarget || (!!candidate && digest(candidate.href) === mobileTarget)
    }
    if (head && rel.has('alternate') && code !== undefined)
      alternate(code, attr(node, 'href') ?? '', 'html')
  }

  function inspectMeta(node: Tree.Element) {
    const name = attr(node, 'name')?.toLowerCase()
    const content = attr(node, 'content')
    if (name === 'viewport' && content) {
      values.viewport = true
      width = viewportWidth(content)
    }
    if (attr(node, 'http-equiv')?.toLowerCase() === 'refresh') {
      if (refreshTarget(content, base)) refresh = true
      else invalidRefresh = true
    }
    if (name && content) restrictRobots(meta, name, content)
  }

  let fallbackImages = 0
  let fallbackBudget = 65_536
  const pictureSources = new Map<Tree.Element, Tree.Element[]>()
  const formIds = new Map<string, Tree.Element>()
  for (const node of nodes) {
    if (node.tagName !== 'form') continue
    const id = attr(node, 'id')
    if (id && !formIds.has(id)) formIds.set(id, node)
  }
  const inForm = new Map<Tree.Element, Tree.Element | undefined>()
  function ownerForm(node: Tree.Element) {
    if (attr(node, 'disabled') !== undefined) return
    const id = attr(node, 'form')
    if (id !== undefined) return formIds.get(id)
    let parent = node.parentNode
    const branch: Tree.Element[] = []
    while (parent && 'tagName' in parent && parent.tagName !== 'form' && !inForm.has(parent)) {
      branch.push(parent)
      parent = parent.parentNode
    }
    const found =
      parent && 'tagName' in parent
        ? parent.tagName === 'form'
          ? parent
          : inForm.get(parent)
        : undefined
    for (const ancestor of branch) inForm.set(ancestor, found)
    return found
  }
  function sendsInsecurely(button: Tree.Element) {
    const form = ownerForm(button)
    if (!form) return false
    const method = attr(form, 'method')?.toLowerCase()
    if ((attr(button, 'formmethod')?.toLowerCase() ?? method) === 'dialog') return false
    // The form already counts its own default submission.
    const action = attr(button, 'formaction') ?? (method === 'dialog' ? attr(form, 'action') : undefined)
    return insecure(action)
  }
  function inspectImage(node: Tree.Element, fallback = false) {
    values.images++
    if (attr(node, 'alt') === undefined) missingAlt++
    else if (!attr(node, 'alt')) values.emptyAlt++
    if (attr(node, 'loading')?.toLowerCase() === 'lazy') values.lazyImages++
    const size = imageSize(node, node)
    let unsized = !size.width || !size.height
    if (fallback) fallbackImages++
    else {
      if (insecure(attr(node, 'src'))) mixed++
      asset(node, 'image')
      asset(node, 'image', attr(node, 'data-src') ?? '', node, true)
      const parent = node.parentNode
      const choices = parent && 'tagName' in parent && pictureSources.get(parent)
      if (choices && parent && 'tagName' in parent) pictureSources.delete(parent)
      for (const source of [...(choices || []), node]) {
        const sizes = imageSize(node, source)
        for (const url of sources(attr(source, 'srcset') ?? '')) {
          if (insecure(url)) mixed++
          if (!sizes.width || !sizes.height) unsized = true
          asset(node, 'image', url, source, true)
        }
      }
    }
    if (unsized) values.unsizedImages++
  }

  function fallback(node: Tree.Element) {
    const raw = node.childNodes[0]
    if (!raw || !('value' in raw) || !/<img\b/i.test(raw.value)) return
    fallbackBudget -= raw.value.length + 1024
    if (fallbackBudget < 0) {
      assetsIncomplete = true
      return
    }
    for (const child of elements(parse(raw.value)))
      if (child.tagName === 'img') inspectImage(child, true)
  }

  function inspectMedia(node: Tree.Element) {
    if (
      ['iframe', 'source', 'video', 'audio', 'embed', 'track'].includes(node.tagName) &&
      insecure(attr(node, 'src'))
    )
      mixed++
    if (node.tagName === 'video' && insecure(attr(node, 'poster'))) mixed++
    if (submitOverride(node) && sendsInsecurely(node)) forms++
    const parent = node.parentNode
    if (node.tagName === 'source' && parent && 'tagName' in parent && parent.tagName === 'picture') {
      const group = pictureSources.get(parent) ?? []
      group.push(node)
      pictureSources.set(parent, group)
    }
  }

  function inspectNode(node: Tree.Element) {
    inspectMedia(node)
    if (
      attr(node, 'onclick') &&
      !attr(node, 'href') &&
      (node.tagName === 'a' || node.tagName === 'area' || attr(node, 'role') === 'link')
    ) {
      clickLinks++
      scriptLinks++
    }
    switch (node.tagName) {
      case 'noscript':
        fallback(node)
        break
      case 'a':
      case 'area':
        if (/^(?:javascript|vbscript|data):/i.test(foldWhitespace(attr(node, 'href') ?? '', 'href')))
          scriptLinks++
        break
      case 'form':
        if (attr(node, 'method')?.toLowerCase() !== 'dialog' && insecure(attr(node, 'action'))) forms++
        break
      case 'object':
        if (insecure(attr(node, 'data'))) mixed++
        break
      case 'html': {
        const code = attr(node, 'lang')
        values.lang = language(code ?? '')
        languageSet = !!values.lang
        invalidLanguage = !!code && !languageSet
        if (code && /-x-/i.test(code)) values.lang = null
        break
      }
      case 'link':
        inspectLink(node)
        break
      case 'meta':
        inspectMeta(node)
        break
      case 'img':
        inspectImage(node)
        break
      case 'script':
        if (insecure(attr(node, 'src'))) mixed++
        if (executable(node)) values.scripts++
        if (attr(node, 'src')) asset(node, 'script')
        break
    }
  }
  for (const node of nodes) inspectNode(node)
  const { address, ...selected } = preferred.read()
  if (comparison && address) comparison.canonical = address
  const technical: TechnicalFacts = {
    ...values,
    nofollow: meta.nofollow,
    ...((meta.noindex || meta.nofollow || meta.googlebot || meta.bingbot) && { robots: { meta } }),
    ...selected,
    alternates: 0,
    ...(invalidLanguage ? { invalidLanguage: true as const } : {}),
    ...(languageSources.has('http') && { alternateSources: [...languageSources] }),
    ...(refresh ? { refresh: true as const } : {}),
    ...(width === 'fixed' && { viewportFixed: true as const }),
    ...((width === 'missing' || width === 'invalid') && { viewportWidth: width }),
    ...(invalidRefresh ? { invalidRefresh: true as const } : {}),
    ...(assetsIncomplete && { assetsIncomplete: true as const }),
    ...(fallbackImages && { fallbackImages }),
    ...(clickLinks && { clickLinks }),
    ...(mobileAlternate ? { mobileAlternate: true as const } : {}),
    ...(mixed ? { mixed } : {}),
    ...(forms ? { forms } : {}),
    ...(scriptLinks ? { scriptLinks } : {}),
  }
  summarizeLanguages(technical, signals, (site?.prefix ?? '') + path)
  for (const key of technicalCounters) {
    if ((technical[key] ?? 0) <= pageCountLimit) continue
    technical[key] = pageCountLimit
    technical.clipped ??= []
    technical.clipped.push(key)
  }
  const canonicals = selected.canonical === 'multiple' ? 2 : Number(selected.canonical !== 'none')
  return { technical, language: languageSet, missingAlt, noindex: meta.noindex, canonicals }
}
