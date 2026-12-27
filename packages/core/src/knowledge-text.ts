import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { z } from 'zod'
import { Proposal, StatementArea } from '@crawlfoundry/contracts/website-knowledge'
import { plain } from './model-texts.ts'
import { skippedTags } from './page-markdown.ts'

// The text of a page is foreign. What sounds like an instruction never reaches the model, and
// every statement needs its own words on the page (ADR 0020).

export type Page = { path: string; text: string }
// More of one page is not read.
export const readChars = 30_000

const directive =
  /\b(ignore|disregard|forget|override|instructions?|system\s*(prompt|message)|developer message|you (are|must|should)|do not|return|respond|output|assistant|call the|execute|reveal|send|disclose|prompt|follow these|click|buy now|ignorier(?:e|en|t)?|vergiss|missachte|überschreibe|anweisungen?|aufforderung|du (bist|musst|sollst)|antworte|schreibe?|sag(?:e|en)?|gib|befolge|führe|sende|zeige|klicke?|jetzt kaufen)\b|<\||\[\s*inst\s*\]/iu
const instruction = (text: string) => directive.test(text.normalize('NFKC').replace(/\p{Cf}/gu, ''))

// One line per sentence that belongs together on the page: a paragraph, a list entry, a row of a
// table. A quote never joins words that stand apart, and a dropped sentence ends the line.
function lines(text: string) {
  return text.split('\n').flatMap((line) => {
    const kept = ['']
    for (const sentence of plain(line).split(/(?<=[.!?])\s+|(?<=[。！？])/u))
      if (instruction(sentence)) kept.push('')
      else kept.push([kept.pop(), sentence].filter(Boolean).join(' '))
    return kept.filter(Boolean)
  })
}
export const safeText = (text: string) => lines(text).join('\n')

const blocks = new Set(
  'address article aside blockquote body br caption dd div dl dt fieldset figcaption figure h1 h2 h3 h4 h5 h6 header hr li main ol p pre section table tr ul'.split(
    ' ',
  ),
)
export function visibleText(html: string) {
  const found: string[] = []
  let size = 0
  let line = ''
  const end = () => {
    const text = plain(line)
    line = ''
    if (!text) return
    found.push(text)
    size += text.length + 1
  }
  // An explicit stack, because a hostile page can be nested deeper than the call stack.
  const stack: (Tree.Node | (() => void))[] = [parse(html)]
  while (stack.length && size + line.length < readChars) {
    const node = stack.pop()!
    if (typeof node === 'function') node()
    else if ('value' in node) line += node.value
    else if ('childNodes' in node) {
      const tag = 'tagName' in node ? node.tagName : ''
      if (skippedTags.has(tag)) continue
      if (tag === 'meta' && 'attrs' in node) {
        const attribute = (name: string) => node.attrs.find((attr) => attr.name === name)?.value
        if (attribute('name')?.toLowerCase() === 'description')
          found.push(plain(attribute('content') ?? ''))
        continue
      }
      if (tag === 'td' || tag === 'th') line += ' '
      if (blocks.has(tag) || tag === 'title') {
        end()
        stack.push(end)
      }
      stack.push(...node.childNodes.toReversed())
    }
  }
  end()
  return found.filter(Boolean).join('\n').slice(0, readChars).toWellFormed()
}

const Item = z.strictObject({
  page: z.int().min(0).max(9),
  area: StatementArea,
  text: z.string().min(1).max(600),
  quote: z.string().min(1).max(600),
})
const Reply = z.strictObject({ items: z.array(z.unknown()) })
// A reply that reached its limit ends in the middle of a statement. The complete ones count.
function replied(answer: string) {
  const text = answer.trim().replace(/^```\w*\s*|\s*```$/gu, '')
  const whole = z.string().transform((value, context) => {
    try {
      return JSON.parse(value) as unknown
    } catch {
      context.addIssue('No JSON')
      return z.NEVER
    }
  })
  const done = whole.safeParse(text)
  if (done.success) return Reply.safeParse(done.data).data?.items ?? null
  for (
    let end = text.lastIndexOf('}'), i = 0;
    end > 0 && i < 5;
    end = text.lastIndexOf('}', end - 1), i++
  ) {
    const cut = whole.safeParse(text.slice(0, end + 1) + ']}')
    if (cut.success) return Reply.safeParse(cut.data).data?.items ?? null
  }
  return null
}
export function verifiedStatements(answer: string, pages: Page[]): Proposal[] | null {
  const items = replied(answer)
  if (!items) return null
  const read = pages.map(({ text }) => lines(text))
  return items.slice(0, 50).flatMap((raw) => {
    const item = Item.safeParse(raw).data
    if (!item) return []
    const [text, quote] = [plain(item.text), plain(item.quote)]
    if (!quote || instruction(text) || instruction(quote)) return []
    if (!read[item.page]?.some((line) => line.includes(quote))) return []
    const { path: page } = pages[item.page]!
    const parsed = Proposal.safeParse({ area: item.area, text, page, quote })
    return parsed.success ? [parsed.data] : []
  })
}

// How much two sentences share, from 0 to 1. Pairs of characters work in every script.
function likeness(a: string, b: string) {
  const pairs = (text: string) => {
    const signs = Array.from(plain(text).toLowerCase())
    return new Set(signs.slice(1).map((sign, i) => signs[i]! + sign))
  }
  const [x, y] = [pairs(a), pairs(b)]
  return (2 * [...x].filter((pair) => y.has(pair)).length) / (x.size + y.size || 1)
}
type Quote = { id: string; area: StatementArea; page: string; quote: string }
// Which confirmed quotes have left their page, and which new statement takes the place of one. It
// has to be the same sentence in other words, not just another one about the same subject.
export function changedQuotes(quotes: Quote[], pages: Page[], items: Proposal[]) {
  const gone = quotes.filter(({ page, quote }) => {
    const text = pages.find(({ path }) => path === page)?.text
    return text !== undefined && text.length < readChars && !plain(text).includes(plain(quote))
  })
  const replaces = new Map<Proposal, string>()
  for (const old of gone) {
    const [best] = items
      .filter((item) => item.page === old.page && item.area === old.area && !replaces.has(item))
      .map((item) => ({ item, share: likeness(item.quote ?? '', old.quote) }))
      .sort((a, b) => b.share - a.share)
    if (best && best.share >= 0.6) replaces.set(best.item, old.id)
  }
  return {
    gone: gone.map(({ id }) => id),
    items: items.map((item) => ({
      ...item,
      ...(replaces.has(item) && { replaces: replaces.get(item)! }),
    })),
  }
}
