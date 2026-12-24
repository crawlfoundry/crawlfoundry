import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { contentWordMinimum } from '@crawlfoundry/contracts/page-relations'
import { digest } from './digest.ts'
import type { PageSignals } from './page-relations.ts'
import type { Observations } from '@crawlfoundry/contracts/evidence'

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
type Chunk = { main: boolean; paragraph: boolean; heading: boolean; text: string }
const words = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:[’'-][\p{L}\p{N}\p{M}]+)*/gu
// Loading the language rules takes longer than the rest of this package, so only the first page pays.
let sentences: Intl.Segmenter | undefined

// Inspect only the static page. No body text is retained with the crawl.
// Prefer <main> when present. Separating blocks keeps inline markup from
// splitting words without joining the last word of two paragraphs.
export function contentStats(doc: Tree.Document, signals?: PageSignals): Stats {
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
      const main = tag === 'main' || role === 'main'
      if (main) hasMain = true
      if (main || block.has(tag)) {
        flush()
        stack.push({ end: chunk })
        chunk = {
          main: main || chunk.main,
          paragraph: tag === 'p' || chunk.paragraph,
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
  const result = {
    words: 0,
    sentences: 0,
    paragraphs: 0,
    paragraphWords: 0,
    longestParagraph: 0,
    subheadings: 0,
    lists: hasMain ? count.main : count.all,
  }
  for (const part of chunks) {
    if (hasMain && !part.main) continue
    const n = part.text.match(words)?.length ?? 0
    if (!n) continue
    result.words += n
    if (part.paragraph) {
      result.paragraphs++
      result.paragraphWords += n
      result.longestParagraph = Math.max(result.longestParagraph, n)
    }
    if (part.heading) result.subheadings++
    for (const segment of (sentences ??= new Intl.Segmenter('de', { granularity: 'sentence' })).segment(
      part.text,
    ))
      if (/[\p{L}\p{N}]/u.test(segment.segment)) result.sentences++
  }
  if (signals && result.words >= contentWordMinimum) {
    // Use the same visible blocks as the counters. Preserve case and punctuation.
    const text = chunks
      .filter((part) => !hasMain || part.main)
      .map((part) => part.text)
      .join(' ')
    signals.content = digest(text.normalize('NFC').trim().replace(/\s+/gu, ' '))
  }
  // Only a declared main area shows that a page is meant to carry content.
  return hasMain ? { ...result, main: true as const } : result
}
