import type { Quote } from '@crawlfoundry/contracts/content-comparison'
import type { Passage } from './passages.ts'
import { figures } from './content-facts.ts'
import { commands, labText, visible } from './passages.ts'
import { terms } from './passage-rank.ts'

export const address =
  /(?:[<>\p{Cf}\p{Cc}]|(?:https?|ftp|mailto|data|javascript):|\/\/|www\.|[\p{L}\d-]+\.\p{L}{2,}\b|\]\s*\(|\b\d{1,3}(?:\.\d{1,3}){3}\b)/iu
const amounts = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .match(/(?:[$€£¥]\s*)?[+−-]?\p{N}+(?:[.,:/-]\p{N}+)*(?:\s*(?:[%€$£¥°]|\p{L}+))?/gu)
    ?.map((value) => value.replace(/\s+/g, '')) ?? []

export function exactQuote(row: { quote: string; from: number; to: number }, quote: string) {
  if (!quote.trim() || !quote.isWellFormed() || commands(quote) || /[\r\n]/u.test(quote)) return false
  const known = new Set(amounts(row.quote))
  if (amounts(quote).some((value) => !known.has(value))) return false
  const offset = row.quote.indexOf(quote)
  if (offset < 0 || row.from + offset + quote.length > row.to) return false
  const cutsWord = (i: number) =>
    i > 0 &&
    i < row.quote.length &&
    /[\p{L}\p{M}\p{N}]$/u.test(row.quote.slice(Math.max(0, i - 2), i)) &&
    /^[\p{L}\p{M}\p{N}]/u.test(row.quote.slice(i, i + 2))
  return !cutsWord(offset) && !cutsWord(offset + quote.length)
}

export function supported(text: string, quotes: string[]) {
  if (!text.trim() || address.test(visible(text)) || commands(text) || labText(text) !== text)
    return false
  const known = new Set(quotes.flatMap(amounts))
  if (amounts(text).some((value) => !known.has(value))) return false
  const facts = quotes.flatMap(figures)
  if (
    figures(text).some((f) => !facts.some((other) => other.unit === f.unit && other.value === f.value))
  )
    return false
  const words = new Set(quotes.flatMap(terms))
  const matched = terms(text).filter((word) => words.has(word))
  if (!matched.length && !amounts(text).length) return false
  const denies = (value: string) => negation.test(value)
  if (denies(text) !== quotes.some(denies)) return false
  if (terms(text).some((word) => !words.has(word))) return false
  return quotes.every(
    (quote) =>
      terms(quote).some((word) => matched.includes(word)) ||
      amounts(quote).some((value) => amounts(text).includes(value)),
  )
}

export function quoteOf(source: string, part: Passage, text: string): Quote | undefined {
  if (
    text.length < 3 ||
    text.length > 240 ||
    part.to - part.from !== part.text.length ||
    !exactQuote({ quote: part.text, from: part.from, to: part.to }, text)
  )
    return
  const offset = part.text.indexOf(text)
  const before = part.text
    .slice(0, offset)
    .split(/[.!?\n]/u)
    .at(-1)!
  const after = part.text.slice(offset + text.length).split(/[.!?\n]/u)[0]!
  if (negation.test(before) || (!/[.!?]$/u.test(text) && negation.test(after))) return
  const start = part.from + offset
  return { source, text, start, end: start + text.length }
}

export const negation =
  /\b(?:nicht|nie|kein[enmrs]*|ohne|not|never|no|without|neither|cannot|isn't|doesn't)\b/iu
