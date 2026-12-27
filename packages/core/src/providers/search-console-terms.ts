import { Day } from '@crawlfoundry/contracts/analytics'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { termExpressions } from '../impact-reading.ts'
import { ProviderError } from '../sources.ts'
import { dayMs } from './periods.ts'

// Clicks and impressions of chosen terms for every day of a range. Google leaves out a day without
// impressions, so a term keeps only the days it has: days since the first one, clicks, impressions.
type TermDay = [day: number, clicks: number, impressions: number]
export type TermRequest = { through: string; terms: readonly string[] }
export type TermReading = { from: string; to: string; terms: { term: string; days: TermDay[] }[] }
type Row = { keys?: string[] | undefined; clicks: number; impressions: number }

export const termDayCount = 365
// An answer may hold 4 MiB.
export const termRowLimit = 5000

export async function collectTermDays(
  { from, to }: Pick<TermReading, 'from' | 'to'>,
  terms: readonly string[],
  read: (expression: string, startRow: number) => Promise<Row[]>,
): Promise<TermReading> {
  const found = new Map(terms.map((term) => [term, new Map<number, TermDay>()]))
  for (const expression of termExpressions(terms)) {
    for (let startRow = 0, more = true; more; startRow += termRowLimit) {
      // One row for every term and day at most.
      if (startRow > found.size * termDayCount) throw new ProviderError('invalid')
      const rows = await read(expression, startRow)
      for (const { keys: [day, query = ''] = [], clicks, impressions } of rows) {
        const date = Day.safeParse(day).data
        if (!date || date < from || date > to) throw new ProviderError('invalid')
        const days = found.get(normalize(query))
        const index = Math.round((Date.parse(date) - Date.parse(from)) / dayMs)
        const [, before = 0, seen = 0] = days?.get(index) ?? []
        days?.set(index, [index, before + clicks, seen + impressions])
      }
      more = rows.length === termRowLimit
    }
  }
  return {
    ...{ from, to },
    terms: [...found].map(([term, days]) => ({
      term,
      days: [...days.values()].toSorted((a, b) => a[0] - b[0]),
    })),
  }
}
