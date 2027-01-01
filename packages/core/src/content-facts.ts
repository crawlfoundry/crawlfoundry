import type { FactConflict } from '@crawlfoundry/contracts/agent/content'
import { quoteAt } from '@crawlfoundry/contracts/content-signals'
import type { DocumentId, Profile } from '@crawlfoundry/contracts/documents'

// Numbers and the name of the company that differ from what a person confirmed. Every
// hit is a place to look at. The same number can mean something else in another sentence.

export type Fact = {
  documentId: DocumentId
  title: string
  text: string
  updatedAt: number
  words?: Profile['words']
}

type Figure = { value: string; unit: string; context: Set<string>; at: number; length: number }
const yearCue = /(?:^|[^\p{L}])(?:seit|since|im jahr|in|from|ab|gegründet|founded|established)\s*$/iu
export const filler = new Set(
  'aber alle auch beim dass dein dieser diese dieses durch eine einem einen einer eines euch euer haben hier ihre ihrem ihren ihrer jahr jahre jahren jahres kann mehr nach nicht noch oder ohne rund sehr sein seine seit sich sind über unser unsere unserem unseren unserer unter viele werden wird about after also been from have into more most only over since some than that their there these they this those through under very were what when which with year years your'.split(
    ' ',
  ),
)
const terms = (sentence: string) =>
  new Set((sentence.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((word) => !filler.has(word)))
// 1.200 and 1,200 are the same number, 1,5 and 1.5 as well.
const plain = (value: string) =>
  value
    .replace(/[.,](?=\d{3}(?:\D|$))/g, '')
    .replace(',', '.')
    .replace(/(\.\d*[1-9])0+$|\.0+$/, '$1')
const symbols: Record<string, string> = { '€': 'eur', euro: 'eur', '%': 'percent', prozent: 'percent' }
// The same thing in another form, such as Gärtner and Gärtnern or customer and customers.
export function stem(unit: string) {
  let word = symbols[unit] ?? unit
  for (let next = ''; next !== word;) {
    next = word
    word = word.replace(/(?<=.{4})(?:en|es|er|e|n|s)$/u, '')
  }
  return word
}

export function figures(text: string): Figure[] {
  const found: Figure[] = []
  for (const sentence of text.matchAll(/[^\n.!?]+(?:[.!?](?!\s|$)[^\n.!?]*)*/gu)) {
    const context = terms(sentence[0])
    for (const match of sentence[0].matchAll(
      /(?<![\p{L}\p{N}.,/-])(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:[.,]\d+)?)(?![\p{N}/-]|[.,]\d)\s?([€%]|\p{L}{2,})?/gu,
    )) {
      const value = plain(match[1]!)
      const word = match[2]?.toLowerCase()
      const year =
        /^(?:1[89]|20)\d\d$/.test(match[1]!) &&
        (!word ||
          filler.has(word) ||
          yearCue.test(sentence[0].slice(Math.max(0, match.index - 30), match.index)))
      if (!year && (!word || filler.has(word))) continue
      found.push({
        value,
        unit: year ? 'year' : stem(word!),
        context,
        at: sentence.index + match.index,
        length: match[1]!.length,
      })
    }
  }
  return found
}
const shares = (a: Set<string>, b: Set<string>, unit: string): boolean => {
  if (b.size < a.size) return shares(b, a, unit)
  for (const word of a) if (b.has(word) && stem(word) !== unit) return true
  return false
}

// Match in NFC, but select whole characters in the original paragraph.
const characters = new Intl.Segmenter('und', { granularity: 'grapheme' })
export function unprovenPlace(block: string, paragraph: number) {
  const number = /\p{N}+(?:[.,]\p{N}+)*/u.exec(block)
  const start = number?.index ?? 0
  const length = number?.[0].length ?? 0
  const end = start + length
  const segments = characters.segment(block)
  // A number in an image address may precede the visible one.
  const safe =
    length > 0 &&
    !block.slice(0, start).includes('](') &&
    segments.containing(start)?.index === start &&
    (end === block.length || segments.containing(end)?.index === end)
  return {
    paragraph,
    quote: quoteAt(block, start),
    position: safe ? { start, length } : null,
    replacement: null,
  }
}

function boundaries(block: string) {
  const offsets = new Map<number, number>([[0, 0]])
  let at = 0
  for (const { index, segment } of characters.segment(block)) {
    at += segment.normalize('NFC').length
    offsets.set(at, index + segment.length)
  }
  return offsets
}

type Hit = Omit<FactConflict, 'quote' | 'position'> & { at: number; length: number }
function locate(blocks: string[], parts: string[], hits: Hit[]): FactConflict[] {
  const mapped = new Map<number, Map<number, number>>()
  return hits.map(({ paragraph, at, length, ...hit }) => {
    const block = blocks[paragraph - 1]!
    const part = parts[paragraph - 1]!
    let position: FactConflict['position'] = { start: at, length }
    if (/[^\p{ASCII}]/u.test(block)) {
      const offsets = mapped.get(paragraph) ?? boundaries(block)
      mapped.set(paragraph, offsets)
      const start = offsets.get(at)
      const end = offsets.get(at + length)
      position = start === undefined || end === undefined ? null : { start, length: end - start }
    }
    const quote = position ? quoteAt(block, position.start) : quoteAt(part, at)
    return { ...hit, paragraph, quote, position }
  })
}

export function factConflicts(
  blocks: string[],
  facts: Fact[],
  brand: string | undefined,
  used?: Set<Fact>,
): FactConflict[] {
  if (!facts.length) return []
  const known = Map.groupBy(
    facts.flatMap((fact) => figures(fact.text.normalize('NFC')).map((figure) => ({ fact, figure }))),
    ({ figure }) => figure.unit,
  )
  // All figures in one sentence share their context. Compare each unit once.
  function matches(context: Set<string>, unit: string) {
    const related =
      known
        .get(unit)
        ?.slice(0, 1000)
        .filter(({ figure }) => shares(context, figure.context, unit)) ?? []
    for (const { fact } of related) used?.add(fact)
    return { first: related[0], values: new Set(related.map(({ figure }) => figure.value)) }
  }
  const parts = blocks.map((block) => block.normalize('NFC'))
  const name = brand?.normalize('NFC')
  const spelling = name ? brandPattern(name) : undefined
  const conflicts: Hit[] = []
  const source = ({ documentId, title, text, updatedAt }: Fact, at: number) => ({
    documentId,
    title,
    quote: quoteAt(text.normalize('NFC'), at),
    updatedAt,
  })
  for (const [index, block] of parts.entries()) {
    const paragraph = index + 1
    const cache = new Map<string, ReturnType<typeof matches>>()
    let sentence: Set<string> | undefined
    for (const { value, unit, context, at, length } of figures(block)) {
      if (sentence !== context) {
        sentence = context
        cache.clear()
      }
      if (!known.has(unit)) continue
      const related = cache.get(unit) ?? matches(context, unit)
      cache.set(unit, related)
      // One confirmed match settles it, even when another note names another number.
      const { first, values } = related
      if (first && !values.has(value) && conflicts.length < 50)
        conflicts.push({
          paragraph,
          at,
          length,
          kind: 'number',
          replacement: null,
          fact: source(first.fact, first.figure.at),
        })
    }
    for (const match of spelling ? block.matchAll(spelling) : []) {
      used?.add(facts[0]!)
      if (conflicts.length === 50) break
      if (match[0].replace(/\s+/g, ' ') !== name) {
        conflicts.push({
          paragraph,
          at: match.index,
          length: match[0].length,
          kind: 'brand',
          replacement: brand!,
          fact: source(facts[0]!, 0),
        })
      }
    }
  }
  return locate(blocks, parts, [...conflicts, ...wordConflicts(parts, facts, used)])
}

function wordPattern(value: string, exact = false) {
  const edge = String.raw`[\p{L}\p{M}\p{N}_]`
  const literal = value
    .normalize('NFC')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/gu, '\\s+')
  return new RegExp('(?<!' + edge + ')' + literal + '(?!' + edge + ')', exact ? 'gu' : 'giu')
}

// Scan each rule once across the draft. A paragraph boundary cannot match whitespace.
function wordConflicts(parts: string[], facts: Fact[], used?: Set<Fact>) {
  const rules = facts.flatMap((fact) => (fact.words ?? []).map((rule) => ({ fact, ...rule })))
  if (!rules.length) return []
  const text = parts.join('\0')
  const hits: Hit[] = []
  for (const { fact, avoid, use } of rules) {
    const preferred = use ? text.matchAll(wordPattern(use, true)) : undefined
    let correct: RegExpExecArray | undefined
    let start = 0
    let index = 0
    let count = 0
    for (const hit of text.matchAll(wordPattern(avoid))) {
      used?.add(fact)
      while (preferred && (!correct || correct.index + correct[0].length <= hit.index)) {
        correct = preferred.next().value
        if (!correct) break
      }
      if (
        correct &&
        correct.index <= hit.index &&
        correct.index + correct[0].length >= hit.index + hit[0].length
      )
        continue
      while (start + parts[index]!.length <= hit.index) start += parts[index++]!.length + 1
      hits.push({
        paragraph: index + 1,
        at: hit.index - start,
        length: hit[0].length,
        replacement: use,
        kind: 'word',
        avoid,
        use,
        fact: {
          documentId: fact.documentId,
          title: fact.title,
          updatedAt: fact.updatedAt,
          quote: avoid,
        },
      })
      if (++count === 50) break
    }
  }
  return hits.sort((a, b) => a.paragraph - b.paragraph || a.at - b.at).slice(0, 50)
}
// The name in another spelling, for example Crawlfoundry or crawl-foundry for Crawl
// Foundry. An ordinary single word such as Garten is no evidence, and neither is an address.
function brandPattern(brand: string) {
  const parts = brand.match(/[\p{L}\p{N}]+/gu) ?? []
  if (parts.length < 2 && !/\p{Ll}\p{Lu}|\p{Lu}{2}/u.test(brand)) return undefined
  if (parts.join('').length < 4) return undefined
  return new RegExp(
    `(?<![\\p{L}\\p{N}./@_-])${parts.join('[\\s-]?')}(?![\\p{L}\\p{N}/@_-]|\\.\\p{L})`,
    'giu',
  )
}
