import { searchSummary, type SearchValue } from '@crawlfoundry/contracts/analytics'
import type { BingDay, BingReport, BingWeek } from '@crawlfoundry/contracts/bing'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'

type Known = { from: string; to: string; weeks: number }
type Day = SearchValue & { date: string }

// The stored days and weeks of Bing as one period next to the same number of days before. Days
// know clicks and impressions, only weeks know positions.
export function bingPeriod(
  days: BingDay[],
  places: BingWeek[],
  { from: first, to, weeks }: Known,
): Pick<BingReport, 'course' | 'index'> {
  const from = shiftDay(to, 1 - weeks * 7)
  const start = shiftDay(from, -weeks * 7)
  const place = new Map(
    places.flatMap(({ week, position }) =>
      Array.from({ length: 7 }, (_, i) => [shiftDay(week, i), position] as const),
    ),
  )
  const counted = days.flatMap(({ day: date, clicks, impressions }): Day[] => {
    if (clicks === null && impressions === null) return []
    const seen = Math.max(clicks ?? 0, impressions ?? 0)
    const position = place.get(date) ?? null
    return [
      {
        ...{ date, clicks: clicks ?? 0, impressions: seen },
        position: seen && position !== null ? Math.max(1, position) : null,
      },
    ]
  })
  const between = (a: string, b: string) => counted.filter(({ date }) => date >= a && date <= b)
  function series(a: string, b: string) {
    const own = between(a, b)
    const { clicks, impressions } = searchSummary(own)
    const known = own.filter(({ position }) => position !== null)
    return {
      ...{ period: { from: a, to: b }, days: own },
      // The days of a week Bing has not summed up yet do not take the average away.
      values: { clicks, impressions, position: searchSummary(known).position },
    }
  }
  const newest = (a: string, b: string) => {
    const row = days.findLast(({ day, indexed }) => indexed !== null && day >= a && day <= b)
    if (!row) return null
    const { day, indexed: pages, links, crawled, errors, blocked } = row
    return { ...{ day, pages, links }, ...{ crawled, errors, blocked } }
  }
  const now = newest(from, to)
  return {
    course: counted.length
      ? {
          kind: 'search',
          current: { ...series(from, to), ...(first > from ? { availableFrom: first } : {}) },
          // Only days Bing covered in full can be compared.
          previous: first <= start ? series(start, shiftDay(from, -1)) : null,
        }
      : null,
    index: now && { now, before: newest(start, shiftDay(from, -1)) },
  }
}
