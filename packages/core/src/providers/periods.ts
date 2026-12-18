import type { Window } from '@crawlfoundry/contracts/analytics'
import { dashboardStart } from '@crawlfoundry/contracts/monitoring'
import type {
  DashboardSpan,
  AnalyticsDay,
  AnalyticsValues,
  Ranked,
} from '@crawlfoundry/contracts/monitoring'

export const dayMs = 86400000
export const dayName = (ms: number) => new Date(ms).toISOString().slice(0, 10)
// Every source report ends yesterday, the last complete day. The running day is
// never part of a report.
export const lastDay = (now: number) => dayName(now - dayMs)
export function rangeEnding(lastDay: string, days: number) {
  const last = Date.parse(lastDay)
  const period = (end: number) => ({ from: dayName(end - (days - 1) * dayMs), to: dayName(end) })
  return { current: period(last), previous: period(last - days * dayMs) }
}
// Every span counts fixed days back from one inclusive end.
export function dashboardWindows(last: string, span: DashboardSpan) {
  const end = Date.parse(last)
  return rangeEnding(last, 1 + (end - dashboardStart(end, span)) / dayMs)
}

export type Windows = ReturnType<typeof rangeEnding>
export const windowLength = ({ from, to }: Window) => 1 + (Date.parse(to) - Date.parse(from)) / dayMs
export const comparisonCutoff = (window: Window, through: number) =>
  through - windowLength(window) * dayMs

export function filledDays(period: Window, load: (day: string) => AnalyticsValues): AnalyticsDay[] {
  const first = Date.parse(period.from)
  return Array.from({ length: 1 + (Date.parse(period.to) - first) / dayMs }, (_, index) => {
    const date = dayName(first + index * dayMs)
    return { date, ...load(date) }
  })
}
export const missing: AnalyticsValues = {
  views: null,
  visitors: null,
  visits: null,
  bounce: null,
  duration: null,
}
export const zero: AnalyticsValues = { views: 0, visitors: 0, visits: 0, bounce: null, duration: null }
export function ranking(
  values: Map<string, number>,
  before?: Map<string, number>,
  base?: number | null,
): Ranked[] {
  const sum = base ?? Array.from(values.values()).reduce((a, b) => a + b, 0)
  return [...values]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 500)
    .map(([name, value]) => ({
      name,
      value,
      before: before?.get(name) ?? null,
      share: sum && value <= sum ? (value * 100) / sum : null,
    }))
}

export async function batch<T, U>(items: readonly T[], limit: number, load: (item: T) => Promise<U>) {
  const results: U[] = []
  let index = 0
  let failure: { error: unknown } | undefined
  async function run() {
    while (!failure && index < items.length) {
      const i = index++
      const item = items[i]
      try {
        if (item !== undefined) results[i] = await load(item)
      } catch (error) {
        failure ??= { error }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, run))
  if (failure) throw failure.error
  return results
}
