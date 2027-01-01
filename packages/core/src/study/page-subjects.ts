import type { RivalPage, SitemapPage } from '@crawlfoundry/contracts/competitor-study'
import { pathOf } from '@crawlfoundry/contracts/domain-view'
const readable = (part: string) => {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}
const segments = (url: string) => pathOf(url).split('/').filter(Boolean).map(readable)

const upper = new Set(
  'seo ki ai kpi html css http https url cdn cpc ctr cms api faq asin ean sku llm geo crm pdf'.split(
    ' ',
  ),
)
export function label(slug: string) {
  const words = slug
    .normalize('NFC')
    .replace(/\.\w{2,5}$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .slice(0, 5)
    .map((word) =>
      upper.has(word.toLowerCase())
        ? word.toUpperCase()
        : word[0]
          ? word[0].toUpperCase() + word.slice(1)
          : '',
    )
  return words.join(' ').slice(0, 40).trim() || 'Start'
}

const filler = new Set(
  'der die das den dem des ein eine einer eines einem und oder aber für fuer von vom mit ohne auf aus bei zum zur ist sind was wie warum wann welche welcher welches kann ich man mein meine meiner deine dein nicht auch als nach über ueber unter im in an am zu the and for with what how why are is of to on your you from top best beste besten einfach erklärt erklaert definition bedeutung guide tipps anleitung google seo website webseite webseiten seite seiten page pages online html com www unterschied zwischen optimierung'.split(
    ' ',
  ),
)
const fold = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFC')
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
const stem = (word: string) => word.replace(/(?<=.{4})(?:en|es|er|e|n|s)$/, '')
export const terms = (text: string) => [
  ...new Set(
    (fold(text).match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((word) => !filler.has(word)).map(stem),
  ),
]

// The folder in which most listed pages lie, such as /blog/. Winners and losers are only compared
// inside it: a price page and an article differ in everything. A few tag pages beside many
// articles without a folder do not make one.
export function articleArea(pages: readonly Pick<RivalPage, 'url'>[]) {
  const counts = new Map<string, number>()
  let flat = 0
  for (const { url } of pages) {
    const [first, second] = pathOf(url).split('/').filter(Boolean)
    if (first && second) counts.set(first, (counts.get(first) ?? 0) + 1)
    else if (first) flat++
  }
  const [best] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const least = Math.max(Math.min(6, Math.ceil(pages.length / 2)), flat / 2)
  return best && best[1] >= least ? `/${best[0]}/` : '/'
}
export const inArea = (url: string, area: string) =>
  pathOf(url) !== '/' && pathOf(url) !== area && pathOf(url).startsWith(area)

// The deepest folder with at least five pages. Where every article lies flat in one folder, words
// that several addresses share make the topics.
const enough = 5
export function topicsOf(urls: readonly string[], area: string): Map<string, string> {
  const skip = area.split('/').filter(Boolean).length
  const paths = new Map(urls.map((url) => [url, segments(url).slice(skip)]))
  const folders = new Map<string, number>()
  for (const parts of paths.values())
    for (let depth = 1; depth <= Math.min(parts.length, 3); depth++) {
      const folder = parts.slice(0, depth).join('/')
      folders.set(folder, (folders.get(folder) ?? 0) + 1)
    }
  const result = new Map<string, string>()
  for (const [url, parts] of paths)
    for (let depth = Math.min(parts.length, 3); depth > 0; depth--) {
      const folder = parts.slice(0, depth).join('/')
      if (folders.get(folder)! < enough) continue
      result.set(url, folder)
      break
    }
  if (result.size >= urls.length * 0.4) {
    for (const url of urls) if (!result.has(url)) result.set(url, '')
    return result
  }
  const words = new Map(urls.map((url) => [url, terms(paths.get(url)!.at(-1) ?? '')]))
  const shared = new Map<string, number>()
  for (const list of words.values())
    for (const word of list) shared.set(word, (shared.get(word) ?? 0) + 1)
  for (const [url, list] of words) {
    if (result.has(url)) continue
    const [best] = list
      .filter(
        (word) =>
          shared.get(word)! >= enough && shared.get(word)! <= urls.length / 3 && !/^\d+$/.test(word),
      )
      .sort((a, b) => shared.get(b)! - shared.get(a)! || a.localeCompare(b))
    result.set(url, best ?? '')
  }
  return result
}
export const topicId = (folder: string) =>
  fold(folder)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 78) || 'other'
// "Grundlagen" alone names no topic, so its parent folder joins it.
// Pages without a common folder have no label. The view names them in its language.
const general = /^(?:grundlagen|basics|allgemein(?:es)?|general|produkte.*|tipps|hilfe|google|links)$/i
export function topicLabel(folder: string) {
  const parts = folder.split('/').filter(Boolean)
  const last = parts.at(-1)
  if (!last) return ''
  return label(general.test(last) && parts.length > 1 ? parts.at(-2)! + '-' + last : last)
}

// Finds the own page about the same subject. Rare words count more than words on every page.
export function matcher(own: readonly { url: string; title: string | null }[], area = '/') {
  const skip = area.split('/').filter(Boolean).length
  const pages = own.map(({ url, title }) => ({
    url,
    slug: new Set(terms(segments(url).at(-1) ?? '')),
    all: new Set(terms((segments(url).at(-1) ?? '') + ' ' + (title ?? ''))),
  }))
  const spread = new Map<string, number>()
  for (const { all } of pages) for (const word of all) spread.set(word, (spread.get(word) ?? 0) + 1)
  const weight = (word: string) => Math.log(1 + (pages.length + 1) / ((spread.get(word) ?? 0) + 1))
  return (url: string, title: string | null) => {
    const all = segments(url)
    const parts = all.length > skip ? all.slice(skip) : all
    const slug = terms(parts.at(-1) ?? '')
    // A number as address, such as /status-codes/503/, needs its folder to say anything.
    const subject =
      slug.length && !slug.every((word) => /^\d+$/.test(word))
        ? slug
        : [...slug, ...terms(parts.at(-2) ?? '')]
    const wide = [
      ...new Set([...subject, ...terms(parts.at(-2) ?? ''), ...terms(title ?? '').slice(0, 6)]),
    ]
    const sum = (words: readonly string[]) => words.reduce((total, word) => total + weight(word), 0)
    let found: string | null = null
    let best = 0
    let near = 0
    for (const page of pages) {
      const hit = subject.filter((word) => page.all.has(word))
      const share = subject.length ? sum(hit) / sum(subject) : 0
      // The own page must be about it as well, not only mention it in a long title.
      const back = page.slug.size ? hit.filter((word) => page.slug.has(word)).length / page.slug.size : 0
      const score = share * 0.7 + back * 0.3
      if (share >= 0.6 && back >= 0.34 && score > best) {
        best = score
        found = page.url
      }
    }
    const known = wide.filter((word) => spread.has(word))
    if (wide.length) near = sum(known) / sum(wide)
    return { url: found, near: found ? Math.max(near, 0.6) : near }
  }
}

export const formats = [
  [
    'tool',
    /(?:(?:^|[-/_])(?:tools?|check(?:er)?|test)|rechner|generator|calculator|vorlagen?|templates?)(?:$|[-/_])/i,
  ],
  [
    'data',
    /(?:^|[-/_])(?:studien?|study|statistik(?:en)?|statistics|top-\d+|ranking-liste|trends|report|index)(?:$|[-/_])/i,
  ],
] as const
export type Format = (typeof formats)[number][0]
export const formatOf = (url: string): Format | null =>
  formats.find(([, mark]) => mark.test(pathOf(url)))?.[0] ?? null

export const sitemapArticles = (sitemap: readonly SitemapPage[], area: string) =>
  sitemap.filter(({ url }) => inArea(url, area))
