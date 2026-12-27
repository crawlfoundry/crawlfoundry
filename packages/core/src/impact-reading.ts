import { impactDays, type ImpactMeasurement, type SearchMetrics } from '@crawlfoundry/contracts/agents'
import { searchSummary, type SearchValue, type Window } from '@crawlfoundry/contracts/analytics'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import type { impact } from '@crawlfoundry/database'

// Turns delivered Search Console days into the two windows of one task. Google
// leaves out a page on days without impressions, exactly like a day it has not
// delivered. The days of the whole website tell both apart: a day the website has
// and the page has not is a real zero, a day both lack is unknown.

type Windows = ImpactMeasurement['windows']
export type SearchDays = ReadonlyMap<string, SearchValue>
export type ImpactRequest = Pick<impact.Ticket, 'pages' | 'windows'>

const none: SearchValue = { clicks: 0, impressions: 0, position: null }
// The same weekdays one year earlier.
export const yearShift = -364

function delivered(range: Window, website: SearchDays, pages: SearchDays, shift = 0) {
  return Array.from({ length: impactDays }, (_, index) => shiftDay(range.from, index + shift))
    .filter((day) => website.has(day) || pages.has(day))
    .map((day) => ({ page: pages.get(day) ?? none, website: website.get(day) }))
}
function metrics(rows: SearchValue[]): SearchMetrics {
  const { clicks, impressions, ctr, position } = searchSummary(rows)
  return {
    clicks,
    impressions,
    ctr: Math.round((ctr ?? 0) * 100) / 10_000,
    position: position === null ? null : Math.round(position * 10) / 10,
  }
}
const clicks = (rows: SearchValue[]) => rows.reduce((sum, row) => sum + row.clicks, 0)

export function impactReading(
  windows: Windows,
  website: SearchDays,
  pages: SearchDays,
): Omit<impact.Reading, 'terms'> {
  const read = (shift?: number) =>
    [windows.before, windows.after].map((range) => delivered(range, website, pages, shift))
  // Two sums are only comparable when both windows are complete. Null is unknown, never zero.
  const compared = (sets: ReturnType<typeof read>, pick: 'page' | 'website') => {
    const [before = [], after = []] = sets.map((rows) => rows.flatMap((row) => row[pick] ?? []))
    if (before.length < impactDays || after.length < impactDays) return null
    return { before: clicks(before), after: clicks(after) }
  }
  const current = read()
  const [before = [], after = []] = current
  const part = (rows: typeof before) => ({
    days: rows.length,
    metrics: rows.length ? metrics(rows.map((row) => row.page)) : null,
  })
  return {
    before: part(before),
    after: part(after),
    context: {
      site: compared(current, 'website'),
      lastYear: compared(read(yearShift), 'page'),
    },
  }
}

// Search Console reports the address Google chose: with or without www, http and
// a final slash. One expression per page keeps query filters exact.
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export function pageExpressions(pages: readonly string[], limit?: number) {
  return expressions(
    pages.map((page) => {
      const url = new URL(page)
      const path = url.pathname.replace(/\/+$/, '')
      const host = escaped(url.hostname.replace(/^www\./, ''))
      return 'https?://(www\\.)?' + host + (path ? escaped(path) + '/?' : '/')
    }),
    limit,
  )
}
export const termExpressions = (terms: readonly string[]) => expressions(terms.map(escaped))
function expressions(all: readonly string[], limit = 2000) {
  const patterns = new Set(all)
  const groups: string[][] = []
  let size = Infinity
  for (const pattern of patterns) {
    if (size + pattern.length > limit) {
      groups.push([])
      size = 0
    }
    groups.at(-1)?.push(pattern)
    size += pattern.length + 1
  }
  return groups.map((group) => '^(' + group.join('|') + ')$')
}
