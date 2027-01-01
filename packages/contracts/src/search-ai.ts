import { z } from 'zod'
import { Day, SearchValue, Window } from './analytics.ts'
import { shortText } from './market-link.ts'

export const searchAiStart = '2026-05-18'
export const SearchAiValue = z.strictObject({
  clicks: SearchValue.shape.clicks,
  impressions: SearchValue.shape.impressions,
})
export type SearchAiValue = z.infer<typeof SearchAiValue>
export const SearchAiDays = z.array(SearchAiValue.extend({ date: Day })).max(550)
export type SearchAiDays = z.infer<typeof SearchAiDays>
const period = z.strictObject({ period: Window, values: SearchAiValue })
const page = SearchAiValue.extend({ name: shortText(1024), previous: SearchAiValue.nullable() })
export const SearchAi = z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['unsupported', 'unknown']), days: SearchAiDays }),
  z.strictObject({
    status: z.literal('ready'),
    days: SearchAiDays,
    current: period,
    previous: period.nullable(),
    pages: z.array(page).max(5000),
    limited: z.boolean(),
  }),
])
export type SearchAi = z.infer<typeof SearchAi>

export const SearchAiPage = z.strictObject({
  current: period,
  previous: period.nullable(),
})
export function searchAiPage(data: SearchAi | undefined, matches: (name: string) => boolean) {
  if (data?.status !== 'ready') return
  const rows = data.pages.filter((row) => matches(row.name))
  const row = rows[0]
  if (!row || rows.length !== 1) return
  const { clicks, impressions, previous } = row
  return {
    current: { period: data.current.period, values: { clicks, impressions } },
    previous: previous && data.previous && { period: data.previous.period, values: previous },
  }
}

export const SearchAiSummary = z.strictObject({
  status: z.enum(['ready', 'unsupported', 'unknown']),
  current: period.optional(),
  previous: period.nullable().optional(),
  days: SearchAiDays.optional(),
  pages: z.array(page).max(10).optional(),
  limited: z.boolean().optional(),
})
// A separate calendar, never an additional source of overall clicks.
export function searchAiSummary(
  data: SearchAi | undefined,
  range?: Window,
): z.infer<typeof SearchAiSummary> {
  if (data?.status !== 'ready') return { status: data?.status ?? 'unknown' }
  const { status, current, previous, limited } = data
  return {
    status,
    current,
    previous,
    limited,
    pages: data.pages.slice(0, 10),
    ...(range && { days: data.days.filter((day) => day.date >= range.from && day.date <= range.to) }),
  }
}
