import type { AreaInfo, DocumentInfo } from '@crawlfoundry/contracts/documents'
import { normalize } from '@crawlfoundry/contracts/keywords'
import type { Locale } from './messages.ts'
export {
  areaStats,
  averageRank,
  areaCsvFileName,
  areaCsvRows,
  compareAreaMeasurements,
  extractedCompetitors,
  fraction,
  pairedArea,
  rankText,
  type AreaStats,
  type Band,
  type ComparisonPointRow,
  type Marker,
} from '@crawlfoundry/contracts/documents'

export type AreaRecord = DocumentInfo & { area: AreaInfo }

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

export function areaTime(at: number, locale: Locale) {
  return (
    new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: 'UTC',
    }).format(at) + ' UTC'
  )
}

export function formatAverage(avg: number | null, locale: Locale) {
  if (avg === null) return '–'
  return avg.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
}
