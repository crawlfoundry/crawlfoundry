import type { Translate } from './messages.ts'

// The product-wide period choice of a page head (PeriodPicker). The address keeps
// range and compare, every card, table delta and detail reads the same period.
export const ranges = ['7d', '4w', '12w', '6m', '12m', '16m'] as const
export type Range = (typeof ranges)[number]
export const defaultRange: Range = '12w'
export type DayPeriod = { from: string; to: string }

const day = 86400000
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10)

// Both days included, ending today (UTC). Months count calendar months and stay
// inside 16 months (488 days).
export function periodOf(range: Range, now = Date.now()): DayPeriod {
  const end = Math.floor(now / day) * day
  const weeks = { '7d': 1, '4w': 4, '12w': 12 } as const
  if (range in weeks)
    return { from: iso(end - (weeks[range as keyof typeof weeks] * 7 - 1) * day), to: iso(end) }
  const months = Number(range.slice(0, -1))
  const start = new Date(end)
  start.setUTCMonth(start.getUTCMonth() - months)
  return { from: iso(Math.max(start.getTime() + day, end - 487 * day)), to: iso(end) }
}

// The equally long period right before.
export function previousOf({ from, to }: DayPeriod): DayPeriod {
  const length = (Date.parse(to) - Date.parse(from)) / day + 1
  return { from: iso(Date.parse(from) - length * day), to: iso(Date.parse(from) - day) }
}

const short = {
  '7d': 'prShort7d',
  '4w': 'prShort4w',
  '12w': 'prShort12w',
  '6m': 'prShort6m',
  '12m': 'prShort12m',
  '16m': 'prShort16m',
} as const
const long = {
  '7d': 'prLong7d',
  '4w': 'prLong4w',
  '12w': 'prLong12w',
  '6m': 'prLong6m',
  '12m': 'prLong12m',
  '16m': 'prLong16m',
} as const
export const rangeName = (t: Translate, range: Range) => t(long[range])
export const rangeOptions = (t: Translate) =>
  ranges.map((value) => ({ value, label: t(short[value]), title: t(long[value]) }))
