import { Statistics, Results } from '@crawlfoundry/contracts/keywords'
import { numberOrNull, records } from './delimited.ts'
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
