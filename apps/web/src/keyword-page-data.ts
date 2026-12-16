import type { GoogleReport, SearchResult } from '@crawlfoundry/contracts/monitoring'
import { normalize, Phrase, pageSize, type KeywordId } from '@crawlfoundry/contracts/keywords'
import { searchReadings } from './content-signals.ts'

// Query totals are supplied by Google. Never reconstruct them by adding
// page rows, or apply a whole-site number to an individual page.
export function candidateQueries(
  report: GoogleReport,
  site: { domain: string; origin?: string | null | undefined },
  path: string | undefined,
  near: boolean,
) {
  const rows = path
    ? searchReadings(report, site.domain, false, site.origin)(path).matches.map((m) => m.query)
    : (report.groups.query ?? [])
  const distinct = new Map<string, SearchResult>()
  for (const row of rows.toSorted((a, b) => b.impressions - a.impressions || b.clicks - a.clicks)) {
    const term = Phrase.safeParse(row.name)
    if (!row.impressions || !term.success) continue
    const key = normalize(term.data)
    if (!distinct.has(key)) distinct.set(key, { ...row, name: term.data })
  }
  return [...distinct.values()].filter(
    (row) => !near || (row.position !== null && row.position >= 8 && row.position <= 20),
  )
}

export const selectionLimit = 5
export const suggestionLimit = 12
export async function unsavedQueries(
  rows: SearchResult[],
  start: number,
  lookup: (terms: string[]) => Promise<(KeywordId | null)[]>,
) {
  const results: SearchResult[] = []
  let cursor = start
  // Bound each gesture even when the library already covers many queries.
  const end = Math.min(rows.length, start + pageSize * 5)
  while (cursor < end && results.length < suggestionLimit) {
    const batch = rows.slice(cursor, cursor + pageSize)
    const saved = await lookup(batch.map((row) => row.name))
    if (saved.length !== batch.length) throw new Error('Invalid keyword lookup length')
    for (const [index, row] of batch.entries()) {
      cursor++
      if (saved[index] === null) results.push(row)
      if (results.length === suggestionLimit) break
    }
  }
  return { results, cursor }
}
