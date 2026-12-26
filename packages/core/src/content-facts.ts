import type { DocumentId } from '@crawlfoundry/contracts/documents'
import type { FactConflict } from '@crawlfoundry/contracts/agent/content'
import { quoteAt } from '@crawlfoundry/contracts/content-signals'

// Numbers and the name of the company that differ from what a person confirmed. Every
// hit is a place to look at. The same number can mean something else in another sentence.

export type Fact = { documentId: DocumentId; title: string; text: string; updatedAt: number }

type Figure = { value: string; unit: string; context: Set<string>; at: number }
const yearCue = /(?:^|[^\p{L}])(?:seit|since|im jahr|in|from|ab|gegründet|founded|established)\s*$/iu
export const filler = new Set(
  'aber alle auch beim dass dein dieser diese dieses durch eine einem einen einer eines euch euer haben hier ihre ihrem ihren ihrer jahr jahre jahren jahres kann mehr nach nicht noch oder ohne rund sehr sein seine seit sich sind über unser unsere unserem unseren unserer unter viele werden wird about after also been from have into more most only over since some than that their there these they this those through under very were what when which with year years your'.split(
    ' ',
  ),
)
const terms = (sentence: string) =>
  new Set((sentence.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((word) => !filler.has(word)))
// 1.200 and 1,200 are the same number, 1,5 and 1.5 as well.
const plain = (value: string) => value.replace(/[.,](?=\d{3}(?:\D|$))/g, '').replace(',', '.')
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
      /(?<![\p{L}\p{N}.,/-])(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)(?![\p{N}/-])\s?([€%]|\p{L}{2,})?/gu,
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
      })
    }
  }
  return found
}
const shares = (a: Set<string>, b: Set<string>, unit: string) => {
  for (const word of a) if (stem(word) !== unit && b.has(word)) return true
  return false
}

export function factConflicts(
  blocks: string[],
  facts: Fact[],
  brand: string | undefined,
): FactConflict[] {
  const known = Map.groupBy(
    facts.flatMap((fact) => figures(fact.text).map((figure) => ({ fact, figure }))),
    ({ figure }) => figure.unit,
  )
  const spelling = brand && facts[0] ? brandPattern(brand) : undefined
  const conflicts: FactConflict[] = []
  const source = ({ documentId, title, text, updatedAt }: Fact, at: number) => ({
    documentId,
    title,
    quote: quoteAt(text, at),
    updatedAt,
  })
  for (const [index, block] of blocks.entries()) {
    const place = (at: number) => ({ paragraph: index + 1, quote: quoteAt(block, at) })
    for (const { value, unit, context, at } of figures(block)) {
      const related = (known.get(unit) ?? [])
        .slice(0, 1000)
        .filter(({ figure }) => shares(context, figure.context, unit))
      // One confirmed match settles it, even when another note names another number.
      const [first] = related
      if (first && !related.some(({ figure }) => figure.value === value))
        conflicts.push({ ...place(at), kind: 'number', fact: source(first.fact, first.figure.at) })
    }
    for (const match of spelling ? block.matchAll(spelling) : [])
      if (match[0].replace(/\s+/g, ' ') !== brand) {
        conflicts.push({ ...place(match.index), kind: 'brand', fact: source(facts[0]!, 0) })
        break
      }
  }
  return conflicts.slice(0, 50)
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
