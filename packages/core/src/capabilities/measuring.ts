import type {
  Interval,
  Missing,
  Period,
  PeriodLimit,
  PeriodName,
} from '@crawlfoundry/contracts/agent/common'
import type { Place } from '@crawlfoundry/contracts/agent/rankings'
import { agentContext, Fault } from '../index.ts'
import { offset, periodOf, reach } from './paging.ts'
import type { Call } from './registry.ts'

export { homeOf, marketOf } from './home.ts'

// What rankings, local rankings and AI visibility share when they answer programs.

// Steps that keep a course short enough to read: a month in days, half a year in weeks.
export function spanOf(
  call: Call,
  input: Parameters<typeof periodOf>[1],
  usual: PeriodName,
  limit: PeriodLimit,
): { period: Period; compare: Period | null; interval: Interval } {
  const chosen = periodOf(call, input, usual, limit)
  const days = (Date.parse(chosen.period.to) - Date.parse(chosen.period.from)) / 86400000 + 1
  return { interval: days <= 31 ? 'day' : days <= 190 ? 'week' : 'month', ...chosen }
}
export const rankSpan = (call: Call, input: Parameters<typeof periodOf>[1], usual: PeriodName) =>
  spanOf(call, input, usual, reach.ranks)
export const place = (position: number | null | undefined, depth: number | null | undefined): Place =>
  position ?? (depth ? `>${depth}` : null)

// Rows with a course of their own differ a lot in size. A tool answer ends before it grows too
// long to read, and next begins with the first row left out. A unit is about 55 characters.
const readable = 100
export function fitting<T>(
  { channel, page }: Call,
  found: { items: T[]; total: number; next: string | null },
  size: (row: T) => number,
) {
  if (channel === 'api') return found
  let used = 0
  const kept = found.items.findIndex((row, i) => (used += size(row)) > readable && i > 0)
  if (kept < 0) return found
  return { ...found, items: found.items.slice(0, kept), next: String(offset(page) + kept) }
}
// The answers are strict, so what a service adds for the app has to go.
export function omit<T extends object, K extends keyof T>(value: T, ...keys: K[]) {
  const left: Partial<T> = { ...value }
  for (const key of keys) delete left[key]
  return left as Omit<T, K>
}

// Why ranks are null. An answer that could only be empty because the data has to
// stay in the app is refused, so nobody reads it as a bad result.
export async function rankGaps(
  { db, actor, site }: Call,
  { any, fields, volume }: { any: boolean; fields: string[]; volume?: string[] },
): Promise<Missing[]> {
  const withheld = await agentContext.withheldKeywordData(db, actor, site.id)
  if (!any && withheld.includes('serp')) throw new Fault('not_shared')
  const missing: Missing[] = []
  if (!any) missing.push({ fields, reason: 'not_measured' })
  else if (withheld.includes('serp')) missing.push({ fields, reason: 'not_shared' })
  if (volume && withheld.includes('metrics')) missing.push({ fields: volume, reason: 'not_shared' })
  return missing
}
