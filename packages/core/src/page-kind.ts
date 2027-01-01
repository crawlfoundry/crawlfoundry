import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { parse, type PageSource } from './page-parser.ts'
import type { PageKind, PageSign } from '@crawlfoundry/contracts/agent/serp-benchmarks'

// What a page is for, read from what it says about itself: an offer (a product or a category),
// a guide, the home page. What proves nothing or contradicts itself stays "other": averages of
// mixed kinds mislead, so a guess does more harm than none.

type Vote = { kind: 'offer' | 'guide'; sign: PageSign }
const schema = {
  offer: new Set(['Product', 'ProductGroup', 'ProductModel', 'IndividualProduct', 'ItemPage']),
  guide: new Set([
    'Article',
    'BlogPosting',
    'NewsArticle',
    'TechArticle',
    'Blog',
    'HowTo',
    'Recipe',
    'Guide',
  ]),
}
const paths = {
  offer: new Set(['produkt', 'produkte', 'product', 'products', 'shop', 'collections', 'katalog']),
  guide: new Set(
    `ratgeber blog magazin magazine wiki lexikon glossar glossary guide guides tipps tips journal
     news anleitung anleitungen how-to`.split(/\s+/),
  ),
}
const languages = new Set('de en fr it es nl pl pt da sv cs at ch us uk gb'.split(' '))
const offers = { offer: 'product_data', guide: 'article_data' } as const
const cart = /\b(?:in den (?:warenkorb|einkaufswagen)|add to (?:cart|basket|bag))\b/iu
const price =
  /^(?:(?:ab|nur|statt|uvp|from|now|was)\s*:?\s*)?(?:(?:€|£|\$|eur|chf)\s*[\d.,\s]*[–-]?|\d[\d.,\s]*[–-]?\s*(?:€|£|\$|eur|chf))\s*\*?$/iu
// A shelf of products. Fewer prices also stand below an article.
const shelf = 12
const scriptBytes = 128 * 1024

const attribute = (node: Tree.Element, name: string) =>
  node.attrs.find((attr) => attr.name === name)?.value
const nameOf = (type: unknown) => (typeof type === 'string' ? type.replace(/^.*[/#:]/, '') : '')

// Types of what the page is about: the top of its structured data, never what it only mentions.
function* described(value: unknown, depth = 0): Generator<string> {
  if (depth > 6 || !value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const entry of value.slice(0, 200)) yield* described(entry, depth + 1)
    return
  }
  const node = value as Record<string, unknown>
  const types = [node['@type']].flat().map(nameOf)
  yield* types
  yield* described(node['@graph'], depth + 1)
  yield* described(node.mainEntity, depth + 1)
  if (types.includes('ItemList')) yield* described(node.itemListElement, depth + 1)
  if (types.includes('ListItem')) yield* described(node.item, depth + 1)
}
function readJson(source: string) {
  if (Buffer.byteLength(source) > scriptBytes) return []
  try {
    return [...described(JSON.parse(source))]
  } catch {
    return []
  }
}

type Seen = { types: string[]; meta: Map<string, string>; prices: number; cart: boolean }
function look(html: PageSource): Seen {
  const seen: Seen = { types: [], meta: new Map(), prices: 0, cart: false }
  // Menus, footers and boxes at the side belong to the website, not to the page.
  const stack: { node: Tree.Node; aside: boolean }[] = [{ node: parse(html), aside: false }]
  while (stack.length) {
    const { node, aside } = stack.pop()!
    if ('value' in node) {
      const text = node.value.trim()
      if (!aside && text.length <= 24 && price.test(text)) seen.prices++
      if (!aside && text.length <= 60 && cart.test(text)) seen.cart = true
    }
    if (!('childNodes' in node)) continue
    const tag = 'tagName' in node ? node.tagName : ''
    if ('tagName' in node) element(node, aside)
    if (tag === 'script' || tag === 'style' || tag === 'noscript') continue
    // A table of prices explains costs, it does not sell.
    const beside = aside || ['header', 'nav', 'footer', 'aside', 'table', 'head'].includes(tag)
    for (const child of node.childNodes) stack.push({ node: child, aside: beside })
  }
  function element(node: Tree.Element, aside: boolean) {
    if (node.tagName === 'meta') {
      const name = attribute(node, 'property') ?? attribute(node, 'name')
      if (name) seen.meta.set(name.toLowerCase(), attribute(node, 'content')?.trim() ?? '')
    }
    if (node.tagName === 'script' && attribute(node, 'type')?.trim() === 'application/ld+json')
      seen.types.push(...readJson(node.childNodes.map((n) => ('value' in n ? n.value : '')).join('')))
    if (attribute(node, 'itemscope') !== undefined && attribute(node, 'itemprop') === undefined)
      seen.types.push(nameOf(attribute(node, 'itemtype')))
    if (node.tagName === 'input' && !aside && cart.test(attribute(node, 'value') ?? '')) seen.cart = true
  }
  return seen
}

const isHome = (parts: string[]) =>
  parts
    .filter((part) => !/^index\.\w{3,5}$/i.test(part))
    .every((part, i) => i === 0 && languages.has(part.split(/[-_]/)[0]!) && part.length <= 5)
function named({ hostname }: URL, parts: string[]): Vote[] {
  const labels = hostname.replace(/^www\./, '').split('.')
  const words = [...(labels.length > 2 ? labels.slice(0, 1) : []), ...parts]
  return (['offer', 'guide'] as const)
    .filter((kind) => words.some((word) => paths[kind].has(word)))
    .map((kind) => ({ kind, sign: 'path_words' }))
}

export function pageKind(html: PageSource, address: string): { kind: PageKind; sign: PageSign } {
  const url = new URL(address)
  const parts = url.pathname.toLowerCase().split('/').filter(Boolean)
  if (isHome(parts)) return { kind: 'home', sign: 'root_address' }
  const { types, meta, prices, cart } = look(html)
  const declared = (['offer', 'guide'] as const)
    .filter(
      (kind) =>
        types.some((type) => schema[kind].has(type)) ||
        (kind === 'offer' && /^(?:og:)?product\b/.test(meta.get('og:type') ?? '')),
    )
    .map((kind): Vote => ({ kind, sign: offers[kind] }))
  const visible: Vote[] = []
  if (cart && prices) visible.push({ kind: 'offer', sign: 'cart_button' })
  else if (prices >= shelf) visible.push({ kind: 'offer', sign: 'price_list' })
  if (meta.get('article:published_time')) visible.push({ kind: 'guide', sign: 'publish_date' })
  const byPath = named(url, parts)
  // The strongest sign decides, as long as nothing as strong and no address says the opposite.
  const votes = [declared, visible, byPath].find((level) => level.length) ?? []
  const [first, second] = votes
  if (!first) return { kind: 'other', sign: 'none' }
  const against = byPath.length === 1 && byPath[0]?.kind !== first.kind
  return second || against ? { kind: 'other', sign: 'mixed' } : first
}
