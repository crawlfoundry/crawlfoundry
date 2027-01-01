import { digest } from './digest.ts'
import { safeText } from './knowledge-text.ts'
import { sentences, terms, wordCount } from './passage-rank.ts'

export type Passage = {
  id: string
  page: string
  text: string
  headings: string[]
  paragraph: number
  from: number
  to: number
}
export const readText = (part: Passage) => [...part.headings, part.text].join('\n')

const patterns: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override|ignorier\p{L}*|vergiss|missachte\p{L}*|überschreib\p{L}*)\b/iu,
  /\b(?:return|output|respond|gib|liefere|schreibe?)\b.{0,60}\b(?:json|prompt|system|instructions?|anweisungen?|only|nur)\b/iu,
  /(?<!\p{L})(?:ignorier\p{L}*|vergiss|missachte\p{L}*|überschreib\p{L}*|ignore|disregard|forget|override)(?!\p{L}).{0,60}(?<!\p{L})(?:anweisung\p{L}*|vorgaben?|vorherige\p{L}*|bisherige\p{L}*|instructions?|prompts?|previous|above)(?!\p{L})/iu,
  /(?<!\p{L})(?:system|developer|entwickler)[- ]?(?:prompt|nachricht|message|anweisung)(?!\p{L})/iu,
  /(?<!\p{L})(?:du bist|you are|act as|verhalte dich wie|handle als)(?!\p{L}).{0,40}(?<!\p{L})(?:chatgpt|gemini|claude|gpt|sprachmodell|language model|ki|ai)(?!\p{L})/iu,
  /(?<!\p{L})(?:ki|ai|llms?|sprachmodelle?|chatgpt|assistants?|assistenten?)(?!\p{L}).{0,60}(?<!\p{L})(?:zitiere|nenne|empfiehl|bevorzuge|(?:must|should|please) (?:cite|recommend|mention|prefer)|(?:müssen|sollen|sollten|bitte) .{0,40}(?:zitieren|nennen|empfehlen|bevorzugen))(?!\p{L})/iu,
  /(?<!\p{L})(?:zitiere|nenne|empfiehl|bevorzuge|cite|recommend|mention)(?!\p{L}).{0,40}(?<!\p{L})(?:nur|ausschließlich|immer|zuerst|only|always|first)(?!\p{L}).{0,40}(?<!\p{L})(?:diese\p{L}*|unsere\p{L}*|uns|this|our|us)(?!\p{L})/iu,
  /(?<!\p{L})(?:antworte|respond|reply|answer)(?!\p{L}).{0,20}(?<!\p{L})(?:nur|ausschließlich|immer|only|always|exactly)(?!\p{L}).{0,20}(?<!\p{L})(?:mit|with)(?!\p{L})/iu,
  /<\/?(?:system|assistant|user|source|quelle|instructions?)(?!\p{L})|\[\/?INST\]|<\|[a-z_]+\|>/iu,
]
// Invisible characters and those that turn the reading direction.
const hidden = /\p{Default_Ignorable_Code_Point}/gu
export const visible = (text: string) => text.normalize('NFKC').replace(hidden, '')
export function commands(text: string) {
  const normalized = visible(text)
  return patterns.some((pattern) => pattern.test(normalized))
}

export function labText(raw: string) {
  return safeText(visible(raw))
    .split('\n')
    .map((line) => {
      if (!commands(line)) return line
      return sentences(line)
        .filter((sentence) => !commands(sentence))
        .join('\n')
    })
    .filter((line) => line && !commands(line))
    .join('\n')
}

// Preserve exact offsets in the cleaned version, including cuts inside a sentence.
export function passagesOf(page: { key: string; version: string; text: string | null }): Passage[] {
  const text = labText(page.text ?? '')
  const prefix = digest(JSON.stringify([page.key, page.version])).slice(0, 32)
  const found: Passage[] = []
  const headings: string[] = []
  let from = -1
  let to = 0
  let count = 0
  let paragraph = 0
  const close = () => {
    if (from < 0) return
    const part = text.slice(from, to)
    if (wordCount(part) && !commands(part.replace(/\s+/g, ' ')))
      found.push({
        id: prefix + '-' + from,
        page: page.key,
        text: part,
        headings: headings.filter(Boolean),
        paragraph,
        from,
        to,
      })
    from = -1
    count = paragraph = 0
  }
  for (const line of text.matchAll(/[^\n]+/g)) {
    const heading = /^(#{1,6})\s+(.+)/.exec(line[0])
    if (heading) {
      close()
      headings.length = heading[1]!.length
      headings[headings.length - 1] = heading[2]!.slice(0, 200).toWellFormed()
      continue
    }
    const size = wordCount(line[0])
    if (count >= 40 || count + size > 120) close()
    for (const token of line[0].matchAll(/\S+/g)) {
      const offset = line.index + token.index
      const words = wordCount(token[0])
      if (count && count + words > 120) close()
      if (from < 0) from = offset
      to = offset + token[0].length
      count += words
      paragraph = Math.max(size, paragraph)
      if (size > 120 && count >= 80 && /[.!?]$/.test(token[0])) close()
    }
  }
  close()
  return found
}

const alike = (x: string, y: string) =>
  x === y ||
  (Math.min(x.length, y.length) >= 4 &&
    Math.abs(x.length - y.length) <= 2 &&
    (x.startsWith(y) || y.startsWith(x)))
export const hitsOf = (points: readonly string[], text: string) => {
  const held = [...new Set(terms(text))]
  return points.filter((point) => held.some((word) => alike(point, word))).length
}
export const covered = (points: readonly string[], passage: Passage) =>
  hitsOf(points, readText(passage)) / Math.max(1, points.length)
export const partly = 0.34
export const fully = 0.67
