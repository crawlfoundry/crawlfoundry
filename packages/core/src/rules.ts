import { html as namespaces, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { comparableText } from '@crawlfoundry/contracts/whitespace'
import { parse } from './page-parser.ts'
import { attr, documentBase, elements, inHead, pageText, readable } from './audit-document.ts'
import {
  ruleSeverity,
  indexable,
  ruleVersion,
  pageLinkLimit,
  safeExcerpt,
  titleRange,
  descriptionRange,
  largeHtmlBytes,
  fileRules,
  shortContentWords,
  slowResponseMs,
  deepClicks,
  largeDomElements,
  type ExternalFacts,
  type Issue,
  type Rule,
  type Placement,
  type Observations,
  type LinkFacts,
} from '@crawlfoundry/contracts/evidence'
import {
  assetIssue,
  contentWordMinimum,
  proofLimit,
  thinContentWords,
} from '@crawlfoundry/contracts/page-relations'
import {
  environmentHost,
  externalLink,
  externalPageLimit,
  exactPageLink,
  pageLink,
  type HeadLink,
  pageHtmlBytes,
  pathOnly,
  withinCrawl,
  type CrawlScope,
  type RobotDirectives,
} from '@crawlfoundry/contracts/fetch'
import { scriptLimit } from '@crawlfoundry/contracts/render'
import { pageSignals } from './page-relations.ts'
import { contentStats } from './content-stats.ts'
import { structuredData } from './structured.ts'
import { destination, technicalFacts } from './technical.ts'
import type { PageView } from './render-sampling.ts'
import { eleven } from './render-rules.ts'
import { twelve } from './host-rules.ts'
import { thirteen } from './device-rules.ts'
import { registrableDomain, siteLinkKey, splitKey } from '@crawlfoundry/contracts/site-hosts'

export { PageBudgetExceeded, parserNodeLimit } from './page-parser.ts'
export { ruleVersion }
function utf8Bytes(text: string) {
  let total = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) total += 1
    else if (code < 0x800) total += 2
    // A valid surrogate pair encodes one four-byte character.
    else if (code >= 0xd800 && code < 0xdc00 && i + 1 < text.length) {
      total += 4
      i++
    } else total += 3
  }
  return total
}
const comparable = (text: string | undefined) => (text === undefined ? undefined : comparableText(text))
// A replacement character or UTF-8 read as Latin-1 or Windows-1252.
const garbled = /�|Ã[\u0080-¿]|â€[\u0080-¿‘-„†-•…‰€™]/u
// Labels that do not describe a destination, after case and whitespace folding.
const genericAnchors = new Set([
  'click here',
  'continue',
  'details',
  'here',
  'learn more',
  'more',
  'read more',
  'view',
  'weiter',
  'weiterlesen',
  'mehr',
  'mehr erfahren',
  'hier',
  'anzeigen',
  'lesen',
])
type CapturedLink = {
  path: string
  placement: Placement
  flags: number
  anchor: string | null
  emptyAnchor?: true
}
// Counts per page. Only a complete list can show that no content link exists.
function linkFacts(
  links: readonly CapturedLink[],
  names: (string | undefined)[],
  limited: boolean,
  own: string,
): LinkFacts {
  let empty = 0,
    generic = 0,
    nofollow = 0,
    body = 0
  const targets = new Map<string, Set<string>>()
  for (const [index, link] of links.entries()) {
    if (link.emptyAnchor) empty++
    if (link.flags & 1) nofollow++
    if (link.placement === 'content' && link.path !== own) body++
    const label = comparable(names[index])?.replace(/[\s.:!?»›→>…-]+$/u, '')
    if (!label) continue
    if (genericAnchors.has(label)) {
      generic++
      continue
    }
    if (link.placement !== 'content') continue
    const paths = targets.get(label) ?? new Set<string>()
    paths.add(link.path)
    targets.set(label, paths)
  }
  const conflicts = [...targets.values()].filter((paths) => paths.size > 1).length
  return {
    ...(limited ? {} : { body }),
    ...(empty ? { empty } : {}),
    ...(generic ? { generic } : {}),
    ...(nofollow ? { nofollow, nofollowOccurrences: nofollow } : {}),
    ...(conflicts ? { conflicts } : {}),
  }
}
// An empty or thin page needs a declared main area that was measured as an
// indexable, self-canonical document. An empty area that a script may fill is
// not evidence of missing content.
function thin(f: Observations, version: number) {
  const { content, technical } = f
  return (
    !!content?.main &&
    !content.uncertainWords &&
    !!technical &&
    !f.noindex &&
    // Rule set 10 judges a page that fell back from rendering by its delivered HTML.
    (version >= 10 || !f.renderFailure) &&
    (technical.canonical === 'none' || technical.canonical === 'self') &&
    content.words < (version >= 6 ? thinContentWords : 50) &&
    (content.words > 0 || !technical.scripts)
  )
}

function lengths(f: Observations, add: (rule: Rule) => void) {
  const t = f.technical
  if (!t) return
  if (f.titles === 1 && t.titleChars > titleRange.max) add('title_long')
  if (f.titles === 1 && t.titleChars < titleRange.min) add('title_short')
  if (f.descriptions === 1 && t.descriptionChars > descriptionRange.max) add('description_long')
  if (f.descriptions === 1 && t.descriptionChars < descriptionRange.min) add('description_short')
}
// Rule set 5. Every input is part of the stored observations.
function linkIssues(f: Observations, add: (rule: Rule) => void) {
  const l = f.links
  const listed = indexable(f)
  if (l?.broken) add('link_broken')
  if (l?.redirected) add('link_redirect')
  if (l?.noindex) add('link_noindex')
  if (l?.canonical) add('link_canonical')
  if (l?.nofollow) add('link_nofollow')
  if (l?.empty) add('anchor_empty')
  if (l?.generic) add('anchor_generic')
  if (l?.conflicts) add('anchor_conflict')
  if (l?.body === 0 && listed && (f.content?.words ?? 0) >= contentWordMinimum) add('link_body_missing')
  if (listed && l?.incoming === 0) add('links_orphan')
  if (listed && l?.incoming === 1) add('links_weak')
}

function languageIssues(t: NonNullable<Observations['technical']>, add: (rule: Rule) => void) {
  if (t.invalidAlternates) add('hreflang_invalid')
  if (!t.incompleteAlternates && (t.alternates || t.defaultAlternate) && !t.selfAlternate)
    add('hreflang_self')
}

function depth(f: Observations, add: (rule: Rule) => void) {
  const t = f.technical
  lengths(f, add)
  if (t?.titleHeading) add('title_heading_same')
  if (t?.encoding) add('text_encoding')
  if (t?.nofollow || botRestriction(f, 'nofollow')) add('robots_nofollow')
  if (t?.canonical === 'none' && !f.noindex) add('canonical_missing')
  if (t) languageIssues(t, add)
  if (f.fromSitemap && f.noindex) add('sitemap_noindex')
  if (f.fromSitemap && (t?.canonical === 'internal' || t?.canonical === 'external'))
    add('sitemap_canonical')
  if ((t?.bytes ?? 0) >= largeHtmlBytes) add('html_large')
  linkIssues(f, add)
  if (t?.unsizedImages) add('image_unsized')
  if (t?.mixed) add('mixed_content')
  if (t?.forms) add('form_insecure')
  if (t?.scriptLinks) add('link_script')
  if (f.structured?.profiles?.affected) add('structured_fields')
  if (f.structured?.untyped) add('structured_untyped')
}
// Rule set 9. Response headers and the answer time exist only for pages of a public
// crawl. Frame protection counts as present with X-Frame-Options or a CSP
// frame-ancestors directive.
function nine(f: Observations, add: (rule: Rule) => void, version: number) {
  const t = f.technical
  const listed = indexable(f)
  if (t?.headers !== undefined) {
    if (!(t.headers & 1)) add('hsts_missing')
    if (missingHeaders(t)) add('security_headers')
  }
  const ttfb = t?.response?.ttfb
  const repeated = version < 15 ? ttfb : Math.min(ttfb ?? 0, t?.previousTtfb ?? 0)
  if (repeated !== undefined && repeated > slowResponseMs.error) add('response_very_slow')
  else if (repeated !== undefined && repeated > slowResponseMs.warning) add('response_slow')
  if (t && !t.viewport) add('viewport_missing')
  if (listed && f.unlisted) add('sitemap_missing')
  if (listed && f.links?.none) add('links_dead_end')
  const words = f.content?.words
  if (
    listed &&
    words !== undefined &&
    !f.content?.uncertainWords &&
    (version >= 10 || !f.renderFailure)
  ) {
    if (!words && t?.scripts) add('content_script_only')
    else if (words < shortContentWords && !thin(f, version)) add('content_short')
  }
}
// Rule set 10. External targets carry the result of the run's status check, sitemap
// entries are stored on the homepage, click depth only for pages reached by links.
function ten(f: Observations, add: (rule: Rule) => void) {
  const t = f.technical
  const l = f.links
  const e = f.external
  const listed = indexable(f)
  if (e?.broken) add('external_link_broken')
  if (e?.redirected) add('external_link_redirect')
  if (e?.insecure) add('external_link_insecure')
  if (e?.empty) add('external_anchor_empty')
  if (e?.environment) add('link_environment')
  if (l?.loops) add('link_redirect_broken')
  if (l?.self) add('link_self')
  if (listed && l?.navigationOnly) add('links_navigation_only')
  if (listed && f.depth !== undefined && f.depth >= deepClicks) add('depth_high')
  if (f.listedRedirects || f.failedRedirects?.listed) add('sitemap_redirect')
  if (f.listing?.errors) add('sitemap_error')
  if (f.listing?.blocked) add('sitemap_blocked')
  if (f.listing?.files) add('sitemap_unreadable')
  if (t?.duplicateAlternates) add('hreflang_duplicate')
  if (t && !t.incompleteAlternates && t.alternates > 1 && !t.defaultAlternate) add('hreflang_default')
  if (f.relations?.canonicalTargets) add('hreflang_canonical')
  if (largeDocument(f)) add('dom_large')
}
function largeDocument(f: Observations) {
  if ((f.technical?.elements ?? 0) > largeDomElements) return true
  const r = f.render
  if (!r || r.failure || r.deadline || r.redirect || r.errors || r.blocked || r.unserved) return false
  return (r.elements ?? 0) > largeDomElements
}
// Missing browser protections besides HSTS: CSP, framing, nosniff and Referrer-Policy.
export function missingHeaders(t: NonNullable<Observations['technical']>) {
  const headers = t.headers ?? 0
  const framed =
    !!(headers & 8) ||
    (t.response?.frameAncestors ?? /(?:^|;)\s*frame-ancestors\s/i.test(t.response?.csp ?? ''))
  return Number(!(headers & 2)) + Number(!framed) + Number(!(headers & 4)) + Number(!(headers & 16))
}
// Rule set 10. Distinct external targets of one page: the requestable addresses for
// the run's status check (at most externalPageLimit) and the parser's own counts.
function externalTargets() {
  const keys = new Set<string>()
  const urls: string[] = []
  const proof: NonNullable<ExternalFacts['proof']> = []
  let insecure = 0,
    environment = 0,
    empty = 0,
    targets = 0
  return {
    urls,
    add(link: NonNullable<ReturnType<typeof externalLink>>, unlabelled: () => boolean) {
      if (unlabelled()) empty++
      const key = link.url ?? link.key
      if (!key || keys.has(key) || keys.size >= pageLinkLimit) return
      keys.add(key)
      if (link.environment) environment++
      else if (link.insecure) insecure++
      // Development and private host names are counted, never stored.
      if (link.insecure && !link.environment && link.proof && proof.length < proofLimit)
        proof.push({ url: link.proof, state: 'insecure' })
      // The site under another scheme or name and development hosts are never targets.
      if (link.own || link.environment) return
      targets++
      if (link.url && urls.length < externalPageLimit) urls.push(link.url)
    },
    facts(): ExternalFacts {
      const cap = (value: number) => Math.min(value, pageLinkLimit)
      return {
        links: targets,
        ...(insecure ? { insecure: cap(insecure) } : {}),
        ...(environment ? { environment: cap(environment) } : {}),
        ...(empty ? { empty: cap(empty) } : {}),
        ...(proof.length ? { proof } : {}),
      }
    },
  }
}
// Relations only report targets and peers measured in the same run.
function relationIssues(f: Observations, add: (rule: Rule) => void, version: number) {
  const r = f.relations
  if (r?.canonicalChain || (r?.canonical && r.canonical !== 'ok')) add('canonical_target')
  if (r?.invalidTargets) add('hreflang_target')
  if (r?.hreflang?.missing) add('hreflang_return')
  if (r?.title) add('title_duplicate')
  if (r?.description) add('description_duplicate')
  if (r?.h1) add('heading_duplicate')
  if (r?.content) add('content_duplicate')
  if (r?.chains || f.failedRedirects?.chains) add('redirect_chain')
  if (f.technical?.refresh) add('meta_refresh')
  if (thin(f, version)) add('content_thin')
}

function botRestriction(f: Observations, key: 'noindex' | 'nofollow') {
  const sources = f.technical?.robots
  return sources && [sources.header, sources.meta].some((s) => s?.googlebot?.[key] || s?.bingbot?.[key])
}

export function check(f: Observations, version = ruleVersion): Issue[] {
  const issues: Issue[] = []
  const add = (rule: Rule) => issues.push({ rule, severity: ruleSeverity(rule) })
  if (!f.titles) add('title_missing')
  if (f.titles > 1) add('title_multiple')
  if (!f.headings) add('heading_missing')
  if (f.headings > 1) add('heading_multiple')
  if (!f.descriptions) add('description_missing')
  if (f.descriptions > 1) add('description_multiple')
  if (!f.language) add('language_missing')
  if (f.missingAlt) add('alt_missing')
  if (f.noindex || botRestriction(f, 'noindex')) add('noindex')
  if (f.canonicals > 1) add('canonical_multiple')
  if (version >= 3 && f.structured?.malformed) add('jsonld_malformed')
  if (version >= 4) relationIssues(f, add, version)
  if (version >= 5) depth(f, add)
  if (version >= 9) nine(f, add, version)
  if (version >= 10) ten(f, add)
  if (version >= 11) eleven(f, add)
  if (version >= 12) twelve(f, add)
  if (version >= 13) thirteen(f, add)
  if (version >= 14) {
    const files = f.relations?.assets
    for (const rule of fileRules) if (files?.some((file) => assetIssue(rule, file))) add(rule)
  }
  if (version >= 15 && f.soft404) add('soft_404')
  return issues
}
// A static plan avoids interpreting arbitrary browser requests as crawl permissions.
// Same-site scripts in document order with their normalized query, at most
// scriptLimit. Scripts of other hosts, data: addresses and paths with a secret are
// left out: the renderer reports them as unserved and the page still renders.
export function scriptPaths(html: string, origin: string, path: string): string[] {
  const nodes = elements(parse(html))
  const resolved = documentBase(nodes, origin + path)
  const scripts = new Set<string>()
  for (const node of nodes) {
    if (
      node.tagName !== 'script' ||
      node.namespaceURI !== namespaces.NS.HTML ||
      node.attrs.some((a) => a.name === 'nomodule')
    )
      continue
    const type = attr(node, 'type')?.toLowerCase().split(';')[0]?.trim()
    if (type && type !== 'module' && !/^(application|text)\/(java|ecma)script$/.test(type)) continue
    const src = attr(node, 'src')
    if (!src) continue
    const href = destination(src, resolved)
    const local = href && exactPageLink(href, origin, '/')
    if (!local || !/\.m?js$/i.test(pathOnly(local))) continue
    scripts.add(local)
    if (scripts.size >= scriptLimit) break
  }
  return [...scripts]
}

// Plan 13a. A crawl across subdomains analyzes a page of another host with that
// host's origin. Its links then carry crawl keys (site-hosts.ts): a plain path on the
// run's origin, '//host/path' on a further host the run includes.
export type SiteScope = {
  // The key prefix of the analyzed page: '' on the run's origin, '//host' elsewhere.
  prefix: string
  // The run's own origin.
  origin: string
  // Whether the run crawls this further host.
  includes: (host: string) => boolean
}
// Rule set 12. Plain http addresses of the site a page links, kept per page for the
// run's http check (http-probe.ts).
export const httpLinkLimit = 20

export type AnalyzeOptions = {
  // Indexing rules of the HTTP answer.
  robots?: RobotDirectives | undefined
  scope?: CrawlScope | undefined
  site?: SiteScope | undefined
  headLinks?: readonly HeadLink[] | undefined
  mobileTarget?: string | undefined
  // Reads the parsed elements once more after the analysis.
  inspect?: ((nodes: Tree.Element[]) => void) | undefined
  // Receives the full values only a comparison needs. They are never stored.
  comparison?: { canonical?: string; terms: Map<string, number> } | undefined
}

// Discard the full comparison inputs before storing observations.
export function comparisonView(
  html: string,
  origin: string,
  path: string,
  options: Pick<AnalyzeOptions, 'robots' | 'scope' | 'headLinks' | 'mobileTarget'> = {},
): PageView {
  const comparison: NonNullable<AnalyzeOptions['comparison']> = { terms: new Map() }
  let elements = 0
  const { facts, links, signals, limited } = analyze(html, origin, path, {
    ...options,
    inspect: (nodes) => {
      elements = nodes.length
    },
    comparison,
  })
  return {
    ...comparison,
    elements,
    facts,
    title: signals.title,
    description: signals.description,
    links: links.map((link) => link.path),
    limited,
    layout: signals.layout,
    important: new Set(
      links
        .filter(
          (link) =>
            link.placement === 'content' &&
            /^(?:(?:jetzt |direkt )?(?:kaufen|kauflink|bestellen|buchen)|(?:in den |zum )?warenkorb|buy(?: now)?|checkout|order now|add to cart|book now)\b/iu.test(
              link.anchor ?? '',
            ),
        )
        .map((link) => link.path),
    ),
  }
}

export function analyze(html: string, origin: string, path: string, options: AnalyzeOptions = {}) {
  const { robots, scope, site } = options
  const document = parse(html)
  const nodes = elements(document)
  const titles = nodes.filter((e) => e.tagName === 'title' && e.namespaceURI === namespaces.NS.HTML)
  const title = titles
    .filter(inHead)
    .map((e) =>
      e.childNodes
        .map((n) => ('value' in n ? n.value : ''))
        .join('')
        .trim(),
    )
    .filter(readable)
  const meta = nodes.filter(
    (e) => e.tagName === 'meta' && attr(e, 'name')?.toLowerCase() === 'description',
  )
  const descriptions = meta
    .filter(inHead)
    .map((e) => attr(e, 'content'))
    .filter(readable)
  const resolved = documentBase(nodes, origin + path)
  const text = pageText(nodes, html.length)
  const { headings, headingComplete } = text
  const signals = pageSignals(title, descriptions, headingComplete ? headings : [])
  const facts: Observations = {
    ...technicalFacts(nodes, origin, path, resolved, title[0], descriptions[0], signals, options),
    content: contentStats(
      document,
      signals,
      { origin, heading: headings[0], labels: text.labels },
      options.comparison?.terms,
    ),
    structured: structuredData(
      nodes.filter(
        (e) =>
          e.tagName === 'script' &&
          e.namespaceURI === namespaces.NS.HTML &&
          attr(e, 'type')?.split(';', 1)[0]?.trim().toLowerCase() === 'application/ld+json',
      ),
    ),
    titles: title.length,
    title: safeExcerpt(title[0]),
    descriptions: descriptions.length,
    description: safeExcerpt(descriptions[0]),
    headings: headings.length,
    ...(headingComplete && headings.length === 1 && { heading: safeExcerpt(headings[0]) }),
  }
  if (robots?.noindex) facts.noindex = true
  if (robots?.nofollow && facts.technical) facts.technical.nofollow = true
  if (facts.technical) {
    const t = facts.technical
    if (robots) t.robots = { ...t.robots, header: robots }
    t.bytes = Math.min(utf8Bytes(html), pageHtmlBytes)
    if (nodes.length > largeDomElements) t.elements = nodes.length
    const misplacedTitles = titles.filter((e) => !inHead(e)).length
    const misplacedDescriptions = meta.filter((e) => !inHead(e)).length
    if (misplacedTitles) t.misplacedTitles = Math.min(50_000, misplacedTitles)
    if (misplacedDescriptions) t.misplacedDescriptions = Math.min(50_000, misplacedDescriptions)
    if (
      headingComplete &&
      title.length === 1 &&
      headings.length === 1 &&
      comparable(title[0]) === comparable(headings[0])
    )
      t.titleHeading = true
    if ([title[0], descriptions[0]].some((text) => text && garbled.test(text))) t.encoding = true
  }
  const links: CapturedLink[] = []
  const names: (string | undefined)[] = []
  const seen = new Set<string>()
  const repeated: number[] = []
  let limited = !resolved
  let excludedBodyLink = false
  const outside = externalTargets()
  let self = 0
  const own = site ? site.prefix + path : path
  // Rule set 12. Distinct links to the site itself over plain http and the addresses
  // the run's http check may request.
  const http = new Set<string>()
  const plain: string[] = []
  const runHost = new URL(site?.origin ?? origin).hostname.replace(/^www\./, '')
  const siteHost = (host: string) =>
    host.replace(/^www\./, '') === runHost || new URL(origin).hostname === host || !!site?.includes(host)
  function linkTarget(node: Tree.Element, basePath: string | undefined) {
    const raw = attr(node, 'href')
    if (!raw || raw.startsWith('#')) return undefined
    const href = destination(raw, basePath)
    if (!href) return undefined
    const away = externalLink(href, origin, '/')
    // Plan 13a: a link to another host of the run is an internal link with its key.
    const inside = away && site ? siteLinkKey(href, origin + '/', site.origin, site.includes) : undefined
    if (inside && !exactPageLink(href, new URL(href).origin, '/')) {
      limited = true
      return undefined
    }
    if (away && !inside) {
      const target = URL.parse(away.key)
      if (away.insecure && !away.environment && target && siteHost(target.hostname)) {
        if (http.size < pageLinkLimit) http.add(away.key)
        const request = !target.port && exactPageLink(href, target.origin, '/')
        if (request && plain.length < httpLinkLimit && !plain.includes(target.origin + request))
          plain.push(target.origin + request)
        return undefined
      }
      // A shared suffix alone proves no affiliation. Keep the original request exclusion.
      if (away.environment && target) {
        const domain = registrableDomain(target.hostname)
        const local = registrableDomain(new URL(origin).hostname)
        if (domain && local && local !== domain && !environmentHost(target.hostname, ''))
          away.environment = false
      }
      outside.add(
        away,
        () => attr(node, 'aria-hidden')?.toLowerCase() !== 'true' && text.link(node).name === '',
      )
      return undefined
    }
    // Rule set 8: a link keeps its normalized query (pageLink).
    const local = inside ?? exactPageLink(href, origin, '/')
    if (!local && pageLink(href, origin, '/')) limited = true
    const link = local && !inside && site ? site.prefix + local : local
    if (
      !link ||
      /\.(?:png|webp|pdf|svg|jpe?g|woff2?|zip|css|m?js|gif|mp4|xml|json)$/i.test(pathOnly(link))
    )
      return undefined
    // Out-of-scope targets must not consume the page's evidence budget.
    if (!withinCrawl(scope, splitKey(link).path)) {
      if (link !== own && text.placement(node) === 'content') excludedBodyLink = true
      return undefined
    }
    return link
  }

  function collectLinks() {
    for (const node of nodes) {
      if (node.tagName !== 'a' && node.tagName !== 'area') continue
      const link = linkTarget(node, resolved)
      if (!link) continue
      // When the page budget fills, prefer evidence for a new target over another identical URL.
      let index = links.length
      if (index >= pageLinkLimit) {
        limited = true
        if (!repeated.length) break
        if (seen.has(link)) continue
        index = repeated.pop()!
      } else if (seen.has(link)) repeated.push(index)
      seen.add(link)
      const rel = new Set(attr(node, 'rel')?.toLowerCase().split(/\s+/))
      // Bit 0 nofollow, bit 1 sponsored, bit 2 user-generated.
      const flags =
        Number(rel.has('nofollow')) + 2 * Number(rel.has('sponsored')) + 4 * Number(rel.has('ugc'))
      const { visible, name, placement: area } = text.link(node)
      names[index] = name
      const empty = name === '' && attr(node, 'aria-hidden')?.toLowerCase() !== 'true'
      if (link === own && area === 'content') self++
      links[index] = {
        path: link,
        placement: area,
        flags,
        anchor: safeExcerpt(visible),
        ...(empty ? { emptyAnchor: true as const } : {}),
      }
    }
  }
  collectLinks()
  facts.links = linkFacts(links, names, limited || excludedBodyLink, own)
  if (self) facts.links.self = Math.min(self, pageLinkLimit)
  if (http.size) facts.links.http = http.size
  const external = outside.facts()
  if (Object.keys(external).length > 1 || external.links) facts.external = external
  signals.external = outside.urls
  signals.http = plain
  // Rule set 9. Only a complete list of an unscoped run proves a dead end.
  if (!limited && !scope && !links.some((link) => link.path !== own)) facts.links.none = true
  // A cut list cannot prove a missing link to another page. Per address: a
  // content occurrence and the number of nofollow occurrences.
  const areas = new Map<string, { content: boolean; nofollow: number }>()
  for (const link of links) {
    const area = areas.get(link.path) ?? { content: false, nofollow: 0 }
    if (link.placement === 'content') area.content = true
    if (link.flags & 1) area.nofollow++
    areas.set(link.path, area)
  }
  signals.links = [...areas.keys()]
  for (const [path, area] of areas) {
    if (!area.content) signals.layout.push(path)
    if (area.nofollow) signals.nofollow.push([path, area.nofollow])
  }
  options.inspect?.(nodes)
  return { facts, issues: check(facts), links, limited, signals }
}
export const inspectHtml = (html: string) => analyze(html, 'https://audit.example', '/').issues
