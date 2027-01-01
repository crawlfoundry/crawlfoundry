import { html, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { foldWhitespace } from '@crawlfoundry/contracts/whitespace'
import type { Placement } from '@crawlfoundry/contracts/evidence'
import { children, PageBudgetExceeded, parserNodeLimit } from './page-parser.ts'

export const attr = (node: Tree.Element, key: string): string | undefined =>
  node.attrs.find((a) => a.name === key)?.value.trim()

export const readable = (text: string | undefined) =>
  !!text && /[^\s\p{Default_Ignorable_Code_Point}]/u.test(foldWhitespace(text, 'excerpt'))

export function inHead(node: Tree.Element): boolean {
  const parent = node.parentNode
  return (
    node.namespaceURI === html.NS.HTML && !!parent && 'tagName' in parent && parent.tagName === 'head'
  )
}

export function elements(document: Tree.Document): Tree.Element[] {
  const stack: Tree.Node[] = [document]
  const nodes: Tree.Element[] = []
  while (stack.length) {
    const node = stack.pop()!
    if ('tagName' in node) nodes.push(node)
    children(node, stack)
  }
  return nodes
}

// The document base after browser rules. The first HTML base with an address counts,
// an unusable one falls back to the page. It never authorizes a request: every target
// is resolved against it and checked on its own. Undefined when it is too long.
export function documentBase(nodes: Tree.Element[], page: string): string | undefined {
  const base = nodes.find(
    (e) => e.namespaceURI === html.NS.HTML && e.tagName === 'base' && attr(e, 'href') !== undefined,
  )
  const href = base && attr(base, 'href')
  if (!href) return page
  if (href.length > 2048) return undefined
  const url = URL.parse(href, page)
  return url && !['data:', 'javascript:'].includes(url.protocol) ? url.href : page
}

export function hidden(node: Tree.Element) {
  if (attr(node, 'hidden') !== undefined || attr(node, 'aria-hidden')?.toLowerCase() === 'true')
    return true
  const style = attr(node, 'style')
  if (!style || style.length > 2048) return false
  const display = style.split(';').filter((part) => /^\s*display\s*:/i.test(part))
  return display.length === 1 && /^\s*display\s*:\s*none\s*(?:!important\s*)?$/i.test(display[0]!)
}

type Context = { area: Placement; article: boolean; hidden: boolean }
const root: Context = { area: 'content', article: false, hidden: false }

function context(node: Tree.Element, parent: Context): Context {
  const role = attr(node, 'role')?.toLowerCase()
  const article = parent.article || node.tagName === 'article' || role === 'article'
  let area = parent.area
  if (role === 'contentinfo' || (!article && node.tagName === 'footer')) area = 'footer'
  const menu = node.tagName === 'nav' || role === 'navigation' || role === 'banner'
  if (area === 'content' && (menu || (!article && node.tagName === 'header'))) area = 'navigation'
  if (article === parent.article && area === parent.area && (parent.hidden || !hidden(node)))
    return parent
  return { article, area, hidden: parent.hidden || hidden(node) }
}

type PageText = {
  headings: string[]
  headingComplete: boolean
  labels: Map<Tree.Element, string>
  link: (node: Tree.Element) => {
    visible: string | undefined
    name: string | undefined
    placement: Placement
  }
  placement: (node: Tree.Element) => Placement
}
export function pageText(nodes: Tree.Element[], length: number): PageText {
  const contexts = new Map<Tree.Element, Context>()
  const references = new Map<string, Tree.Element | null>()
  const headings: string[] = []
  let headingComplete = true
  let remaining = 2_000_000 + length
  let visits = 2 * parserNodeLimit
  function read(node: Tree.Element, limit: number) {
    const stack: Tree.Node[] = [node]
    if (--visits < 0) return undefined
    let text = ''
    while (stack.length) {
      const child = stack.pop()!
      let value = ''
      if ('value' in child) value = child.value
      else if ('tagName' in child) {
        if (child !== node && hidden(child)) continue
        if (child.tagName === 'img' || child.tagName === 'area') value = attr(child, 'alt') ?? ''
        else if (child.tagName === 'br') value = ' '
        else if (!['script', 'style', 'template', 'noscript'].includes(child.tagName)) {
          visits -= child.childNodes.length
          if (visits < 0) return undefined
          children(child, stack)
        }
      }
      remaining -= value.length
      if (remaining < 0) return undefined
      if (text.length + value.length > limit) return undefined
      text += value
    }
    return readable(text) ? foldWhitespace(text).trim() : ''
  }
  for (const node of nodes) {
    const parent = node.parentNode
    const inherited = parent && 'tagName' in parent && contexts.get(parent)
    const here = context(node, inherited || root)
    if (here !== root) contexts.set(node, here)
    const id = attr(node, 'id')
    if (id && id.length <= 256) references.set(id, references.has(id) ? null : node)
  }
  const labels = new Map<Tree.Element, string>()
  for (const node of nodes) {
    if (!/^h[1-6]$/.test(node.tagName) || contexts.get(node)?.hidden) continue
    if (node.tagName !== 'h1' && !attr(node, 'aria-label') && !attr(node, 'aria-labelledby')) continue
    const visible = read(node, 20_000)
    const title = visible === '' ? (accessible(node, '', false) ?? '') : visible
    if (remaining < 0 || visits < 0) throw new PageBudgetExceeded()
    if (visible === '' && title) labels.set(node, title)
    if (node.tagName !== 'h1') continue
    if (title === undefined) {
      headingComplete = false
      headings.push('')
    } else if (title) headings.push(title)
  }

  // Local names only. Ambiguous or oversized references cannot prove an empty link.
  function accessible(node: Tree.Element, visible: string | undefined, linkTitle = true) {
    const by = attr(node, 'aria-labelledby')
    if (by) {
      if (by.length > 2048) return undefined
      const ids = by.split(/\s+/)
      if (ids.length > 16) return undefined
      const parts = []
      for (const id of ids) {
        if (id.length > 256) return undefined
        const ref = references.get(id)
        if (ref === null) return undefined
        if (!ref) continue
        const label = attr(ref, 'aria-label')
        if (label) {
          remaining -= label.length
          if (remaining < 0 || label.length > 500) return undefined
        }
        const text = readable(label) ? label : read(ref, 500)
        if (text === undefined || text.length > 500) return undefined
        if (text) parts.push(text)
      }
      if (parts.length) return parts.join(' ')
    }
    const label = attr(node, 'aria-label')
    if (label && readable(label)) {
      remaining -= label.length
      if (remaining < 0 || label.length > 20_000) return undefined
      return foldWhitespace(label).trim()
    }
    if (!linkTitle || visible === undefined || visible) return visible
    const title = attr(node, 'title')
    return readable(title) ? title : ''
  }
  const placement = (node: Tree.Element) => contexts.get(node)?.area ?? root.area
  function link(node: Tree.Element) {
    const visible = read(node, 2048)
    const name = accessible(node, visible)
    return { visible, name, placement: placement(node) }
  }
  return { headings, headingComplete, labels, link, placement }
}
