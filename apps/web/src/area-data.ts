import { areaMaxKeywords, hasOperator } from '@crawlfoundry/contracts/documents'
import { normalize, Phrase } from '@crawlfoundry/contracts/keywords'
import type { Locale } from './messages.ts'

export function parseAreaKeywords(text: string) {
  const seen = new Set<string>()
  const items: string[] = []
  for (const part of text.split(/\r?\n|,/)) {
    const cleaned = part.trim().replace(/\s+/gu, ' ')
    if (!cleaned) continue
    const key = normalize(cleaned)
    if (seen.has(key)) continue
    seen.add(key)
    items.push(cleaned)
  }
  return items
}

// Adds typed phrases, one or several separated by commas or lines. Says what cannot be measured.
export function addWords(words: readonly string[], text: string) {
  const known = new Set(words.map(normalize))
  const next = [...words]
  let refused: { reason: 'operator' | 'invalid' | 'full'; phrase: string } | undefined
  for (const raw of parseAreaKeywords(text)) {
    // New input is stored in one form of its umlauts.
    const phrase = raw.normalize('NFC')
    if (known.has(normalize(phrase))) continue
    if (next.length >= areaMaxKeywords) refused ??= { reason: 'full', phrase }
    else if (hasOperator(normalize(phrase))) refused ??= { reason: 'operator', phrase }
    else if (!Phrase.safeParse(phrase).success) refused ??= { reason: 'invalid', phrase }
    else {
      known.add(normalize(phrase))
      next.push(phrase)
    }
  }
  return { words: next, refused }
}

export function areaTime(at: number, locale: Locale) {
  return (
    new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: 'UTC',
    }).format(at) + ' UTC'
  )
}
