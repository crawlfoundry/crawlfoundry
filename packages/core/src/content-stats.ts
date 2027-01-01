import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { foldWhitespace } from '@crawlfoundry/contracts/whitespace'
import { contentWordMinimum } from '@crawlfoundry/contracts/page-relations'
import { hidden } from './audit-document.ts'
import { digest } from './digest.ts'
import type { PageSignals } from './page-relations.ts'
import { safeExcerpt, type Observations } from '@crawlfoundry/contracts/evidence'
import type { ContentFeatures } from '@crawlfoundry/contracts/agent/content'
import { outlineLimit } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import { claims, languageOf, sourceMark, wordsOf } from './content-terms.ts'

const ignored = new Set([
  'head',
  'nav',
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
  article?: boolean
  main: boolean
  paragraph: boolean
  heading: boolean
  text: string
  level?: number
  // Links to another website or to a footnote.
  sourced?: boolean
}
const words = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:[’'-][\p{L}\p{N}\p{M}]+)*/gu
const unspaced =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const segmenters = new Map<string, Intl.Segmenter>()
function segmented(text: string, lang: string) {
  let segmenter = segmenters.get(lang)
  if (!segmenter) {
    segmenter = new Intl.Segmenter(lang, { granularity: 'word' })
    segmenters.set(lang, segmenter)
  }
  const tokens: string[] = []
  for (const word of segmenter.segment(text)) if (word.isWordLike) tokens.push(word.segment)
  return tokens
}
// Loading the language rules takes longer than the rest of this package, so only the first page pays.
let sentences: Intl.Segmenter | undefined

// Inspect only the static page. No body text is retained with the crawl.
// Prefer <main> when present. Separating blocks keeps inline markup from
// splitting words without joining the last word of two paragraphs.
const roleOf = (node: Tree.Element) =>
  node.attrs
    .find((a) => a.name === 'role')
    ?.value.trim()
    .toLowerCase() ?? ''

// Links to another website or to a footnote.
function cites(node: Tree.Element, site: string, origin: string | undefined) {
  const href = node.attrs.find((a) => a.name === 'href')?.value.trim() ?? ''
  if (!/^(?:https?:)?\/\//i.test(href))
    return /^#(?:fn|footnote|cite|ref|source|quelle|anmerkung)/i.test(href)
  const host = URL.parse(href, origin)?.hostname.replace(/^www\./, '')
  return !!host && host !== site && !host.endsWith('.' + site) && !site.endsWith('.' + host)
}

type Labels = ReadonlyMap<Tree.Element, string>
function visibleChunks(doc: Tree.Document, origin?: string, labels?: Labels) {
  const site = origin && URL.parse(origin)?.hostname.replace(/^www\./, '')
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
      const role = roleOf(node)
      if (
        ignored.has(tag) ||
        (!chunk.article && (tag === 'header' || tag === 'footer')) ||
        excludedRoles.has(role) ||
        hidden(node)
      )
        continue
      if (tag === 'br') {
        chunk.text += '\n'
        continue
      }
      if (site && tag === 'a' && !chunk.sourced) chunk.sourced = cites(node, site, origin)
      const main = tag === 'main' || role === 'main'
      if (main) hasMain = true
      const article = tag === 'article' || role === 'article'
      if (main || article || block.has(tag) || tag === 'header' || tag === 'footer') {
        flush()
        stack.push({ end: chunk })
        chunk = {
          main: main || chunk.main,
          article: article || !!chunk.article,
          paragraph: tag === 'p' || chunk.paragraph,
          level: /^h[1-6]$/.test(tag) ? Number(tag[1]) : 0,
          heading: /^h[2-6]$/.test(tag) || chunk.heading,
          text: labels?.get(node) ?? '',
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
const batch = 32_768

// Keep words whole when filtering a long block in batches.
function safeTerms(text: string) {
  if (!unsafe.test(text)) return text
  let safe = ''
  for (let start = 0; start < text.length;) {
    let end = start + batch
    while (end < text.length && !/\s/u.test(text[end]!)) end++
    const part = text.slice(start, end)
    safe += unsafe.test(part) ? part.replace(/\S+/gu, (word) => (unsafe.test(word) ? ' ' : word)) : part
    start = end
  }
  return safe
}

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
    const safe = safeTerms(text.normalize('NFKC'))
    const headings = outline.map((h) => h.text).join(' ')
    features.terms = wordsOf(safe, headings, 60).terms.filter(fit)
    return JSON.stringify({ features })
  }
  return { read, profile }
}

const errorHeading =
  /^(?:(?:produkt|seite|artikel) nicht gefunden|(?:product|page|item) not found)[.!]?$/i

// The declared language, if it is one that writes words without spaces.
function unspacedLanguage(doc: Tree.Document) {
  const root = doc.childNodes.find((node) => 'tagName' in node && node.tagName === 'html')
  if (!root || !('tagName' in root)) return undefined
  const lang = root.attrs.find((a) => a.name === 'lang')?.value
  const code = lang?.trim().toLowerCase().split('-')[0]
  return code && ['zh', 'ja', 'th', 'lo', 'km', 'my'].includes(code) ? code : undefined
}

function sentencesOf(text: string) {
  let count = 0
  sentences ??= new Intl.Segmenter('de', { granularity: 'sentence' })
  for (const { segment } of sentences.segment(text)) if (/[\p{L}\p{N}]/u.test(segment)) count++
  return count
}

function contentFingerprint(text: string) {
  return digest(foldWhitespace(text.normalize('NFC').trim()))
}

// With signals the page also leaves its features for the content score behind.
export function contentStats(
  doc: Tree.Document,
  signals?: PageSignals,
  page: { origin?: string; heading?: string | undefined; labels?: Labels } = {},
  comparison?: Map<string, number>,
): Stats {
  const { chunks: all, hasMain, count } = visibleChunks(doc, signals && page.origin, page.labels)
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
  const known = unspacedLanguage(doc)
  let uncertain = false
  for (const part of chunks) {
    const needsBreaks = unspaced.test(part.text)
    if (needsBreaks && (!known || part.text.length > batch)) uncertain = true
    const tokens =
      needsBreaks && part.text.length <= batch
        ? segmented(part.text, known ?? 'und')
        : features && part.text.match(words)
    let n = tokens?.length ?? 0
    if (!features && !tokens) {
      while (words.test(part.text)) n++
    }
    if (!n) continue
    result.words += n
    if (comparison && tokens && result.words <= 8192) {
      for (const token of tokens) {
        const word = token.normalize('NFC').toLowerCase()
        comparison.set(word, (comparison.get(word) ?? 0) + 1)
      }
    }
    if (part.paragraph) {
      result.paragraphs++
      result.paragraphWords += n
      result.longestParagraph = Math.max(result.longestParagraph, n)
    }
    if (part.heading) result.subheadings++
    const count = sentencesOf(part.text)
    result.sentences += count
    if (tokens) features?.read(part, tokens, count, result.paragraphs)
  }
  if (signals && features && result.words) {
    // Use the same visible blocks as the counters. Preserve case and punctuation.
    const text = chunks.map((part) => part.text).join(' ')
    const fingerprint = contentFingerprint(text)
    if (errorHeading.test(page.heading?.trim() ?? text.trim())) signals.errorTemplate = fingerprint
    if (result.words >= contentWordMinimum) signals.content = fingerprint
    signals.profile = features.profile(text, fingerprint, page.heading)
  }
  // Only a declared main area shows that a page is meant to carry content.
  return {
    ...result,
    ...(hasMain && { main: true as const }),
    ...(uncertain && { uncertainWords: true as const }),
  }
}
