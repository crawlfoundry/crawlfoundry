import type { FactConflict } from '@crawlfoundry/contracts/agent/content'
import { textBlocks } from '@crawlfoundry/contracts/content-signals'

// A compared text with everything in it that differs from the knowledge. The server names places
// by paragraph, while a person changes the text itself with its headings and list numbers.
export type Hit = FactConflict & { id: string }
export type Compared = { text: string; paragraphs: string[]; hits: Hit[] }

// A figure is named with its unit, the way a person reads it. A year has none.
const unit = /^(?!(?:1[89]|20)\d\d(?!\d))[\p{N}.,]+(?:\s?(?:[€%]|\p{L}{2,}))?/u
const whole = ({ kind, position }: FactConflict, block = '') => {
  const words = kind === 'number' && position && unit.exec(block.slice(position.start))?.[0]
  return words ? { start: position.start, length: words.length } : position
}
export const hitsOf = (conflicts: FactConflict[], paragraphs: string[]): Hit[] =>
  conflicts
    .map((hit, i) => ({ ...hit, id: String(i), position: whole(hit, paragraphs[hit.paragraph - 1]) }))
    .sort((a, b) => a.paragraph - b.paragraph || (a.position?.start ?? 0) - (b.position?.start ?? 0))

const put = (text: string, at: number, length: number, next: string) =>
  text.slice(0, at) + next + text.slice(at + length)

// Where the place of a hit stands in the text itself. A mark in its stead has to arrive in the
// right paragraph, so the same words in a heading or further up are never meant.
export function placeIn({ text, paragraphs }: Compared, { paragraph, position }: Hit) {
  const block = paragraphs[paragraph - 1]
  if (!position || block === undefined) return
  const { start, length } = position
  const words = block.slice(start, start + length)
  const mark = '\uE000'
  const wanted = put(block, start, length, mark)
  for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1))
    if (textBlocks(put(text, at, length, mark))[paragraph - 1] === wanted) return { at, length }
  return
}

// Writes the word of the knowledge into the text. Every later place in the paragraph moves along.
export function replaceHit(compared: Compared, hit: Hit): Compared | undefined {
  const { paragraph, position, replacement } = hit
  const place = placeIn(compared, hit)
  if (!place || !position || !replacement) return
  const end = position.start + position.length
  const paragraphs = compared.paragraphs.with(
    paragraph - 1,
    put(compared.paragraphs[paragraph - 1] ?? '', position.start, position.length, replacement),
  )
  return {
    text: put(compared.text, place.at, place.length, replacement),
    paragraphs,
    hits: compared.hits.flatMap((other) => {
      if (other.id === hit.id) return []
      const own = other.position
      if (other.paragraph !== paragraph || !own || own.start + own.length <= position.start)
        return [other]
      // Both were about the same words, and those are gone.
      if (own.start < end) return []
      const start = own.start + replacement.length - position.length
      return [{ ...other, position: { ...own, start } }]
    }),
  }
}

export const canReplace = ({ replacement, position }: Hit) => !!replacement && !!position
export function replaceAll(compared: Compared) {
  return compared.hits.filter(canReplace).reduce((now, { id }) => {
    const hit = now.hits.find((other) => other.id === id)
    return (hit && replaceHit(now, hit)) ?? now
  }, compared)
}

// One whole address or a path, nothing around it. Everything else is a text.
export const looksLikeAddress = (typed: string) =>
  /^(https?:\/\/)?[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)*\.\p{L}[\p{L}\p{N}-]+(:\d+)?([/?#]\S*)?$/iu.test(
    typed.trim(),
  ) || /^\/\S*$/.test(typed.trim())

// The paragraph in pieces: plain text and the words a hit is about.
export function pieces(text: string, hits: readonly Hit[]) {
  const parts: { text: string; hit?: Hit }[] = []
  let at = 0
  for (const hit of hits) {
    if (!hit.position || hit.position.start < at) continue
    const { start, length } = hit.position
    if (start > at) parts.push({ text: text.slice(at, start) })
    parts.push({ text: text.slice(start, start + length), hit })
    at = start + length
  }
  if (at < text.length) parts.push({ text: text.slice(at) })
  return parts
}
