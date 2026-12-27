import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { contentWordMinimum } from '@crawlfoundry/contracts/page-relations'
import { digest } from './digest.ts'
import type { PageSignals } from './page-relations.ts'
import { safeExcerpt, type Observations } from '@crawlfoundry/contracts/evidence'
import type { ContentFeatures } from '@crawlfoundry/contracts/agent/content'
import { outlineLimit } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import { claims, languageOf, sourceMark, wordsOf } from './content-terms.ts'

const ignored = new Set([
  'head',
  'header',
  'nav',
  'footer',
  'aside',
  'template',
  'script',
  'style',
  'noscript',
  'svg',
  'form',
  'textarea',
  'select',
  'button',
  'dialog',
  'iframe',
  'canvas',
])
const excludedRoles = new Set(['banner', 'contentinfo', 'navigation', 'complementary', 'dialog'])
const block = new Set([
  'main',
  'section',
  'article',
  'div',
  'li',
  'dt',
  'dd',
  'td',
  'th',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'pre',
  'blockquote',
  'figcaption',
  'hr',
  'address',
])
type Stats = NonNullable<Observations['content']>
type Chunk = {
  main: boolean
  paragraph: boolean
  heading: boolean
  text: string
  level?: number
  // Links to another website or to a footnote.
  sourced?: boolean
}
const words = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:[’'-][\p{L}\p{N}\p{M}]+)*/gu
// Loading the language rules takes longer than the rest of this package, so only the first page pays.
let sentences: Intl.Segmenter | undefined

// Inspect only the static page. No body text is retained with the crawl.
// Prefer <main> when present. Separating blocks keeps inline markup from
// splitting words without joining the last word of two paragraphs.
function visibleChunks(doc: Tree.Document, origin?: string) {
  const site = origin && URL.parse(origin)?.hostname.replace(/^www\./, '')
  const elsewhere = (href: string) => {
    const host = URL.parse(href, origin)?.hostname.replace(/^www\./, '')
    return !!host && host !== site && !host.endsWith('.' + site) && !site?.endsWith('.' + host)
  }
  const chunks: Chunk[] = []
  let chunk: Chunk = { main: false, paragraph: false, heading: false, text: '' }
  const stack: (Tree.Node | { end: Chunk })[] = [doc]
  const count = { all: 0, main: 0 }
  let hasMain = false
  function flush() {
    if (chunk.text.trim()) chunks.push(chunk)
    chunk = { ...chunk, text: '' }
  }
  while (stack.length) {
    const node = stack.pop()
    if (!node) break
    if ('end' in node) {
      flush()
      chunk = node.end
      continue
    }
    if ('value' in node) {
      chunk.text += node.value
      continue
    }
    if ('tagName' in node) {
      const tag = node.tagName
      const role =
        node.attrs
          .find((a) => a.name === 'role')
          ?.value.trim()
          .toLowerCase() ?? ''
      if (
        ignored.has(tag) ||
        excludedRoles.has(role) ||
        node.attrs.some(
          (a) =>
            a.name === 'hidden' || (a.name === 'aria-hidden' && a.value.trim().toLowerCase() === 'true'),
        )
      )
        continue
      if (tag === 'br') {
        chunk.text += '\n'
        continue
      }
      if (site && tag === 'a' && !chunk.sourced) {
        const href = node.attrs.find((a) => a.name === 'href')?.value.trim() ?? ''
        chunk.sourced = /^(?:https?:)?\/\//i.test(href)
          ? elsewhere(href)
          : /^#(?:fn|footnote|cite|ref|source|quelle|anmerkung)/i.test(href)
      }
      const main = tag === 'main' || role === 'main'
      if (main) hasMain = true
      if (main || block.has(tag)) {
        flush()
        stack.push({ end: chunk })
        chunk = {
          main: main || chunk.main,
          paragraph: tag === 'p' || chunk.paragraph,
          level: /^h[1-6]$/.test(tag) ? Number(tag[1]) : 0,
          heading: /^h[2-6]$/.test(tag) || chunk.heading,
          text: '',
        }
      }
      if (tag === 'ul' || tag === 'ol') {
        count.all++
        if (chunk.main) count.main++
      }
    }
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        const child = node.childNodes[i]
        if (child) stack.push(child)
      }
    }
  }
  flush()
  return { chunks, hasMain, count }
}

const unsafe = /[@=]|:\/\/|%[0-9a-f]{2}|(?<![\w-])[\w-]{32}/i
// A page needs this much running text before its readability says something.
const readableWords = 100
const runningWords = 8
// Shorter ones are figures of a table or a picture, not statements.
const claimWords = 6

// Collects what the content score needs from the same blocks the counters read.
function reader() {
  const outline: ContentFeatures['outline'] = []
  const running = { words: 0, sentences: 0, long: 0, tokens: [] as string[] }
  const found = { claims: 0, cited: 0, firstUncited: null as number | null }
  let hardest: { number: number; length: number } | undefined

  function read(part: Chunk, tokens: string[], count: number, paragraph: number) {
    const n = tokens.length
    if (part.level && outline.length < outlineLimit) {
      const text = safeExcerpt(part.text)
      if (text) outline.push({ level: part.level, text })
    }
    // Headings, menus and cells of a table are no sentences.
    if (!part.heading && part.level !== 1 && n >= runningWords && count) {
      running.words += n
      running.sentences += count
      for (const token of tokens) if (token.length > 6) running.long++
      if (running.tokens.length < 2000) running.tokens.push(...tokens.slice(0, 2000))
      if (part.paragraph && n / count > (hardest?.length ?? 0))
        hardest = { number: paragraph, length: n / count }
    }
    if (part.paragraph && n >= claimWords && claims(part.text)) {
      found.claims++
      if (part.sourced || sourceMark.test(part.text)) found.cited++
      else found.firstUncited ??= paragraph
    }
  }

  function profile(text: string, fingerprint: string, title: string | undefined) {
    // Themes often put the first heading into a header beside the text.
    const heading = safeExcerpt(title)
    if (heading && !outline.some(({ level }) => level === 1))
      outline.unshift({ level: 1, text: heading })
    const language = running.words >= readableWords ? languageOf(running.tokens) : null
    const lix = running.words / running.sentences + (100 * running.long) / running.words
    const features: ContentFeatures = {
      fingerprint: fingerprint.slice(0, 16),
      language,
      outline: [],
      terms: [],
      lix: language && Math.round(lix * 10) / 10,
      hardest: (language && hardest?.number) || null,
      ...found,
    }
    // Keep a single bounded string in the journal and the in-memory crawl.
    let left = 4900 - Buffer.byteLength(JSON.stringify({ features }))
    const fit = (value: unknown) => (left -= Buffer.byteLength(JSON.stringify(value)) + 1) >= 0
    const budget = left
    features.outline = outline.slice(0, outlineLimit).filter((h) => left > 1800 && fit(h))
    left = budget - Buffer.byteLength(JSON.stringify(features.outline))
    // Mail addresses, links and long identifiers are no words of the topic.
    const plain = text.normalize('NFKC')
    const safe = unsafe.test(plain)
      ? plain.replace(/\S+/gu, (word) => (unsafe.test(word) ? ' ' : word))
      : plain
    const headings = outline.map((h) => h.text).join(' ')
    features.terms = wordsOf(safe, headings, 60).terms.filter(fit)
    return JSON.stringify({ features })
  }
  return { read, profile }
}

// With signals the page also leaves its features for the content score behind.
export function contentStats(
  doc: Tree.Document,
  signals?: PageSignals,
  page: { origin?: string; heading?: string | undefined } = {},
): Stats {
  const { chunks: all, hasMain, count } = visibleChunks(doc, signals && page.origin)
  const chunks = hasMain ? all.filter((part) => part.main) : all
  const result = {
    words: 0,
    sentences: 0,
    paragraphs: 0,
    paragraphWords: 0,
    longestParagraph: 0,
    subheadings: 0,
    lists: hasMain ? count.main : count.all,
  }
  const features = signals && reader()
  for (const part of chunks) {
    const tokens = part.text.match(words)
    if (!tokens) continue
    const n = tokens.length
    result.words += n
    if (part.paragraph) {
      result.paragraphs++
      result.paragraphWords += n
      result.longestParagraph = Math.max(result.longestParagraph, n)
    }
    if (part.heading) result.subheadings++
    let count = 0
    for (const segment of (sentences ??= new Intl.Segmenter('de', { granularity: 'sentence' })).segment(
      part.text,
    ))
      if (/[\p{L}\p{N}]/u.test(segment.segment)) count++
    result.sentences += count
    features?.read(part, tokens, count, result.paragraphs)
  }
  if (signals && features && result.words) {
    // Use the same visible blocks as the counters. Preserve case and punctuation.
    const text = chunks.map((part) => part.text).join(' ')
    const fingerprint = digest(text.normalize('NFC').trim().replace(/\s+/gu, ' '))
    if (result.words >= contentWordMinimum) signals.content = fingerprint
    signals.profile = features.profile(text, fingerprint, page.heading)
  }
  // Only a declared main area shows that a page is meant to carry content.
  return hasMain ? { ...result, main: true as const } : result
}
