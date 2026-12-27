import type { Season, TrendMonth } from '@crawlfoundry/contracts/agent/search-trends'
import { median } from '@crawlfoundry/contracts/domain-field'

// Reads the season out of monthly searches: which calendar months are stronger than the average
// one, year after year.

// From which strength on a month counts as strong, against the average month of 100.
const strongFrom = 120
const seasonFrom = { mild: 130, strong: 170 } as const
const monthOf = (name: string) => Number(name.slice(5, 7))
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
const before = (month: number) => ((month + 10) % 12) + 1
const after = (month: number) => (month % 12) + 1

// The months without a gap up to the newest one.
function unbroken(months: readonly TrendMonth[]) {
  let first = months.length - 1
  while (first > 0 && follows(months[first - 1]!.month, months[first]!.month)) first--
  return months.slice(Math.max(0, first))
}
const monthIndex = (name: string) => Number(name.slice(0, 4)) * 12 + monthOf(name)
function follows(a: string, b: string) {
  return monthIndex(b) - monthIndex(a) === 1
}

export type Seasonal = {
  average: number | null
  yearChange: number | null
  season: Season
  strong: number[]
  index: number[]
  starts: number | null
  peak: number | null
  ends: number | null
}
const flat = { strong: [], index: [], starts: null, peak: null, ends: null }
// Whole years are counted back from the newest month, so a running year is not lost.
export function seasonOf(all: readonly TrendMonth[]): Seasonal {
  const months = unbroken(all)
  const years: TrendMonth[][] = []
  for (let end = months.length; end >= 12; end -= 12) years.push(months.slice(end - 12, end))
  const means = years.map((year) => mean(year.map(({ volume }) => volume)))
  const [last, previous] = means
  const latest = all.at(-1)
  const recent = latest
    ? all
        .filter(({ month }) => monthIndex(month) > monthIndex(latest.month) - 12)
        .map(({ volume }) => volume)
    : []
  const known = {
    average: recent.length ? Math.round(last ?? mean(recent)) : null,
    yearChange: last !== undefined && previous ? Math.round((last / previous - 1) * 1000) / 10 : null,
  }
  // A year without searches says nothing about its months.
  const measured = years.filter((_, n) => means[n]! > 0)
  if (measured.length < 2) return { ...known, ...flat, season: 'unknown' }
  // The middle of all years, so a single event makes no season.
  const index = Array.from({ length: 12 }, (_, n) =>
    Math.min(
      1200,
      Math.round(
        median(
          measured.map((year) => {
            const own = year.find(({ month }) => monthOf(month) === n + 1)!
            return (own.volume / mean(year.map(({ volume }) => volume))) * 100
          }),
        ) ?? 0,
      ),
    ),
  )
  const top = Math.max(...index)
  if (top < seasonFrom.mild) return { ...known, ...flat, index, season: 'none' }
  const isStrong = (month: number) => index[month - 1]! >= strongFrom
  const peak = index.indexOf(top) + 1
  let starts = peak
  while (isStrong(before(starts)) && before(starts) !== peak) starts = before(starts)
  let ends = peak
  while (isStrong(after(ends)) && after(ends) !== starts) ends = after(ends)
  const strong = index
    .map((value, n) => ({ month: n + 1, value }))
    .filter(({ month }) => isStrong(month))
    .sort((a, b) => b.value - a.value)
    .map(({ month }) => month)
  return {
    ...{ ...known, index, strong, starts, peak, ends },
    season: top >= seasonFrom.strong ? 'strong' : 'mild',
  }
}

// How long before a season the work starts, and when pages have to be online to be found in time.
const lead = { prepare: 3, online: 1 } as const
// Months counted from the year 0.
const monthName = (index: number) =>
  `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
// The next season from a month such as 2026-12.
export function nextSeason(
  { starts, peak, ends }: Pick<Seasonal, 'starts' | 'peak' | 'ends'>,
  now: string,
) {
  if (starts === null || peak === null || ends === null) return null
  const today = Number(now.slice(0, 4)) * 12 + monthOf(now) - 1
  const ahead = (starts - monthOf(now) + 12) % 12
  // In the season itself the next one is a year later, unless it begins this very month.
  const start = today + ahead
  return {
    prepareFrom: monthName(start - lead.prepare),
    onlineBy: monthName(start - lead.online),
    startsIn: monthName(start),
    peaksIn: monthName(start + ((peak - starts + 12) % 12)),
  }
}

// What the next twelve months from a month such as 2026-12 bring, one entry for each stretch.
export function seasonPlan(
  { starts, ends }: Pick<Seasonal, 'starts' | 'ends'>,
  now: string,
): { kind: 'prepare' | 'season'; from: string; to: string }[] {
  if (starts === null || ends === null) return []
  const today = Number(now.slice(0, 4)) * 12 + monthOf(now) - 1
  const length = (ends - starts + 12) % 12
  const plan: { kind: 'prepare' | 'season'; from: string; to: string }[] = []
  for (let step = 0; step < 12; step++) {
    const month = ((today + step) % 12) + 1
    const into = (month - starts + 12) % 12
    const kind = into <= length ? 'season' : into >= 12 - lead.prepare ? 'prepare' : null
    if (!kind) continue
    const name = monthName(today + step)
    const last = plan.at(-1)
    if (last?.kind === kind && last.to === monthName(today + step - 1)) last.to = name
    else plan.push({ kind, from: name, to: name })
  }
  return plan
}

export function yearsOf(months: readonly TrendMonth[]) {
  const years = new Map<number, TrendMonth[]>()
  for (const entry of months) {
    const year = Number(entry.month.slice(0, 4))
    years.set(year, [...(years.get(year) ?? []), entry])
  }
  return [...years].map(([year, entries]) => {
    const best = entries.reduce((top, entry) => (entry.volume > top.volume ? entry : top))
    return {
      ...{ year, months: entries.length },
      average: entries.length === 12 ? Math.round(mean(entries.map(({ volume }) => volume))) : null,
      peakMonth: monthOf(best.month),
    }
  })
}
