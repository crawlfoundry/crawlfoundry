import { periodWindow, windowEnding, type PeriodStep } from '@crawlfoundry/contracts/monitoring'
import type { Translate } from './messages.ts'

// The product-wide period choice of a page head (PeriodPicker). The address keeps
// range and compare, every card, table delta and detail reads the same period.
export const ranges = ['7d', '1m', '3m', '6m', '12m', '16m'] as const
export type Range = (typeof ranges)[number]
// Rankings also offer two months, for what happened around a single change.
export const rankingRanges = ['7d', '1m', '2m', '3m', '6m', '12m', '16m'] as const
export type RankingRange = (typeof rankingRanges)[number]
export const defaultRange: Range = '3m'
export type DayPeriod = { from: string; to: string }
// The fixed days of each step, from the one definition of a period.
export const rangeDays = {
  '7d': 7,
  '1m': 30,
  '2m': 60,
  '3m': 90,
  '6m': 180,
  '12m': 365,
  '16m': 480,
} as const satisfies Record<Range, PeriodStep> & { '2m': number }
// Addresses of an older version: four weeks read as one month, twelve as three.
export const formerRange = (value: unknown) => (value === '4w' ? '1m' : value === '12w' ? '3m' : value)

// Fixed days back to yesterday (UTC), the last complete day. Measurements of the
// running day stay visible, so the period reaches up to today. The comparison is the
// equally long period right before.
const day = 86400000
export function periodOf(range: RankingRange, now = Date.now()): DayPeriod {
  return {
    from: periodWindow(rangeDays[range], now).current.from,
    to: new Date(now).toISOString().slice(0, 10),
  }
}
export function previousOf({ from, to }: DayPeriod): DayPeriod {
  return windowEnding(Date.parse(from) - day, (Date.parse(to) - Date.parse(from)) / day).current
}

const short = {
  '7d': 'prShort7d',
  '1m': 'prShort1m',
  '2m': 'prShort2m',
  '3m': 'prShort3m',
  '6m': 'prShort6m',
  '12m': 'prShort12m',
  '16m': 'prShort16m',
} as const
const long = {
  '7d': 'prLong7d',
  '1m': 'prLong1m',
  '2m': 'prLong2m',
  '3m': 'prLong3m',
  '6m': 'prLong6m',
  '12m': 'prLong12m',
  '16m': 'prLong16m',
} as const
export const rangeName = (t: Translate, range: RankingRange) => t(long[range])
export const rangeShort = (t: Translate, range: RankingRange) => t(short[range])
const options = <R extends RankingRange>(t: Translate, list: readonly R[]) =>
  list.map((value) => ({ value, label: t(short[value]), title: t(long[value]) }))
export const rangeOptions = (t: Translate) => options(t, ranges)
export const rankingOptions = (t: Translate) => options(t, rankingRanges)
