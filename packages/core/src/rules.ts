import { html as namespaces, parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import {
  ruleSeverity,
  ruleVersion,
  pageLinkLimit,
  safeExcerpt,
  type Issue,
  type Rule,
  type Placement,
  type Observations,
} from '@crawlfoundry/contracts/evidence'
import { thinContentWords } from '@crawlfoundry/contracts/page-relations'
import { localLink, withinCrawl, type CrawlScope } from '@crawlfoundry/contracts/fetch'
import { scriptLimit } from '@crawlfoundry/contracts/render'
import { pageSignals } from './page-relations.ts'
import { contentStats } from './content-stats.ts'
import { structuredData } from './structured.ts'
import { attr, technicalFacts } from './technical.ts'

function children(node: Tree.Node, stack: Tree.Node[]) {
  if ('childNodes' in node)
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      const child = node.childNodes[i]
      if (child) stack.push(child)
    }
}
export class PageBudgetExceeded extends Error {}
function elements(document: Tree.Document) {
  const stack: Tree.Node[] = [document]
  const nodes: Tree.Element[] = []
  let visited = 0
  while (stack.length) {
    const node = stack.pop()
    if (!node) break
    if (++visited > 50000) throw new PageBudgetExceeded('Page exceeds the analysis budget')
    if ('tagName' in node) nodes.push(node)
    children(node, stack)
  }
  return nodes
}
function words(node: Tree.Element, link = false) {
  const queue: Tree.Node[] = [node]
  let value = ''
  const length = link ? 500 : Infinity
  while (queue.length && value.length < length) {
    const child = queue.pop()
    if (!child) break
    if ('tagName' in child) {
      if (['script', 'style', 'template', 'noscript'].includes(child.tagName)) continue
      if (child.tagName === 'img') value += (attr(child, 'alt') ?? '').slice(0, length)
    }
    if ('value' in child)
      value += (!link || value ? child.value : child.value.trimStart()).slice(0, length)
    children(child, queue)
  }
  return value.trim()
}
function placement(element: Tree.Element): Placement {
  let parent = element.parentNode
  let area: Placement = 'content'
  while (parent && 'tagName' in parent) {
    if (parent.tagName === 'footer') return 'footer'
    if (parent.tagName === 'nav' || parent.tagName === 'header') area = 'navigation'
    parent = parent.parentNode
  }
  return area
}
export { ruleVersion }
// An empty or thin page needs a declared main area that was measured as an
// indexable, self-canonical document. An empty area that a script may fill is
// not evidence of missing content.
function thin(f: Observations) {
  const { content, technical } = f
  return (
    !!content?.main &&
    !!technical &&
    !f.noindex &&
    !f.renderFailure &&
    (technical.canonical === 'none' || technical.canonical === 'self') &&
    content.words < thinContentWords &&
    (content.words > 0 || !technical.scripts)
  )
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
  if (f.noindex) add('noindex')
  if (f.canonicals > 1) add('canonical_multiple')
  if (version >= 3 && f.structured?.malformed) add('jsonld_malformed')
  // Relations only report targets and peers measured in the same run.
  const r = f.relations
  if (version >= 4) {
    if (r?.canonical && r.canonical !== 'ok') add('canonical_target')
    if (r?.invalidTargets) add('hreflang_target')
    if (r?.hreflang?.missing) add('hreflang_return')
    if (r?.title) add('title_duplicate')
    if (r?.description) add('description_duplicate')
    if (r?.h1) add('heading_duplicate')
    if (r?.content) add('content_duplicate')
    if (r?.chains) add('redirect_chain')
    if (f.technical?.refresh) add('meta_refresh')
    if (thin(f)) add('content_thin')
  }
  return issues
}
// A static plan avoids interpreting arbitrary browser requests as crawl permissions.
export function scriptPaths(html: string, origin: string, path: string) {
  const nodes = elements(parse(html))
  const base = nodes.find((e) => e.tagName === 'base' && attr(e, 'href'))
  const resolved = base ? localLink(attr(base, 'href') ?? '', origin, path) : path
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
    const local = resolved && localLink(src, origin, resolved)
    if (!local || !/\.m?js$/i.test(local)) return
    scripts.add(local)
    if (scripts.size > scriptLimit) return
  }
  return [...scripts]
}

export function analyze(
  html: string,
  origin: string,
  path: string,
  headers?: { noindex: boolean; nofollow: boolean },
  scope?: CrawlScope,
) {
  const document = parse(html)
  const nodes = elements(document)
  const title = nodes
    .filter((e) => e.tagName === 'title' && e.namespaceURI === namespaces.NS.HTML)
    .map((e) =>
      e.childNodes
        .map((n) => ('value' in n ? n.value : ''))
        .join('')
        .trim(),
    )
    .filter(Boolean)
  const descriptions = nodes
    .filter((e) => e.tagName === 'meta' && attr(e, 'name')?.toLowerCase() === 'description')
    .map((e) => attr(e, 'content'))
    .filter(Boolean)
  const base = nodes.find((e) => e.tagName === 'base' && attr(e, 'href'))
  const resolved = base ? localLink(attr(base, 'href') ?? '', origin, path) : path
  const headings = nodes
    .filter((e) => e.tagName === 'h1')
    .map((e) => words(e))
    .filter(Boolean)
  const signals = pageSignals(title, descriptions, headings)
  const facts: Observations = {
    ...technicalFacts(nodes, origin, path, resolved, title[0], descriptions[0], signals, scope),
    content: contentStats(document, signals),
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
  }
  if (headers?.noindex) facts.noindex = true
  if (headers?.nofollow && facts.technical) facts.technical.nofollow = true
  const links: {
    path: string
    placement: Placement
    flags: number
    anchor: string | null
    emptyAnchor?: true
  }[] = []
  const seen = new Set<string>()
  const repeated: number[] = []
  let limited = !resolved
  for (const node of nodes) {
    if (!resolved || node.tagName !== 'a') continue
    const href = attr(node, 'href')
    if (!href || href.startsWith('#')) continue
    const link = localLink(href, origin, resolved)
    if (!link || /\.(?:png|webp|pdf|svg|jpe?g|woff2?|zip|css|m?js|gif|mp4|xml|json)$/i.test(link))
      continue
    // Out-of-scope targets must not consume the page's evidence budget.
    if (!withinCrawl(scope, link)) continue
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
    const label = words(node, true)
    const empty = !label && !['aria-label', 'aria-labelledby', 'title'].some((key) => attr(node, key))
    links[index] = {
      path: link,
      placement: placement(node),
      flags,
      anchor: safeExcerpt(label),
      ...(empty ? { emptyAnchor: true as const } : {}),
    }
  }
  return { facts, issues: check(facts), links, limited, signals }
}
export const inspectHtml = (html: string) => analyze(html, 'https://audit.example', '/').issues
