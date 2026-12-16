import { z } from 'zod'
import {
  normalize,
  Phrase,
  KeywordInput,
  Statistics,
  Results,
  ReadingInput,
  importLimit,
  type ImportKeywords,
} from '@crawlfoundry/contracts/keywords'
import { numberOrNull, records, RowError } from './delimited.ts'
export const template = [
  'keyword',
  'topic',
  'volume',
  'difficulty',
  'competition',
  'cpc_minor',
  'currency',
  'intent',
  'date',
  'trend',
]
export const serpTemplate = ['absolute', 'organic', 'url', 'title']

export function metrics(fields: Record<string, string>) {
  const trend = fields.trend?.trim()
    ? fields.trend
        .trim()
        .split(/\s+/)
        .map((item) => {
          const [month, volume, extra] = item.split('=')
          return { month: month + '-01', volume: extra === undefined ? numberOrNull(volume) : null }
        })
    : []
  return Statistics.parse({
    volume: numberOrNull(fields.volume),
    difficulty: numberOrNull(fields.difficulty),
    competition: numberOrNull(fields.competition),
    cpc:
      fields.cpc_minor || fields.currency
        ? { minor: numberOrNull(fields.cpc_minor), currency: fields.currency }
        : null,
    intent: fields.intent || null,
    trend,
  })
}
export function readEntries(text: string, file: boolean): ImportKeywords['entries'] {
  if (!file) {
    const phrases = text
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean)
    if (phrases.length > importLimit) throw new RowError(importLimit + 1)
    return [
      ...new Map(
        phrases.map((phrase, i) => {
          const term = Phrase.safeParse(phrase)
          if (!term.success) throw new RowError(i + 1)
          return [normalize(term.data), { phrase: term.data, topic: null }]
        }),
      ).values(),
    ]
  }
  const seen = new Set<string>()
  return records(text, template, ['keyword'], importLimit).map((fields, i) => {
    try {
      const entry = KeywordInput.parse({ phrase: fields.keyword, topic: fields.topic || null })
      const name = normalize(entry.phrase)
      if (seen.has(name)) throw new RowError(i + 2)
      seen.add(name)
      if (!template.slice(2).some((k) => fields[k])) return entry
      const observedAt = Date.parse(z.iso.date().parse(fields.date))
      const value = metrics(fields)
      return {
        ...entry,
        metrics: ReadingInput.options[0].parse({
          kind: 'metrics',
          costCents: 0,
          observedAt,
          source: 'file',
          value,
        }),
      }
    } catch {
      throw new RowError(i + 2)
    }
  })
}
export function readResults(text: string, file: boolean) {
  const rows = file
    ? records(text, serpTemplate, ['absolute', 'organic', 'url']).map((r) => ({
        absolute: numberOrNull(r.absolute),
        organic: numberOrNull(r.organic),
        url: r.url,
        title: r.title || null,
      }))
    : text
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean)
        .map((url, i) => ({ url, title: null, absolute: i + 1, organic: i + 1 }))
  return Results.parse({ depth: rows.filter((r) => r.organic !== null).length, results: rows })
}
