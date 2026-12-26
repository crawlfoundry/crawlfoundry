import { z } from 'zod'
import { Phrase, time } from '../keyword-filters.ts'
import type { FieldIssue } from '../errors.ts'
import { DataSupplier } from '../data-suppliers.ts'
import { calendarDay, shiftDay, windowDays } from '../period-data.ts'

// The shared parts of every capability for agents and API keys
// (docs/adr/0020-agent-access.md). Schemas here carry no transforms, so each of
// them also describes itself as JSON Schema for OpenAPI and MCP.
export const AgentArea = z.enum([
  'sites',
  'keywords',
  'research',
  'domains',
  'competitors',
  'backlinks',
  'rankings',
  'local',
  'ai_visibility',
  'audit',
  'search_console',
  'visitors',
  'content',
  'actions',
  'reports',
  'knowledge',
  'team',
  'automation',
])
export type AgentArea = z.infer<typeof AgentArea>
// Every right except read also needs read in the same area.
export const AgentRight = z.enum(['read', 'write', 'delete', 'run', 'buy'])
export type AgentRight = z.infer<typeof AgentRight>
export type Texts = { de: string; en: string }

// Several tools take the same filter or value. This one describes it, the others name the place.
export const describedBy = <T extends z.ZodType>(schema: T, tool: string, field: string) =>
  schema.meta({ describedBy: `${field} of ${tool}` })

export const Id = z.uuid()
export const ConnectionId = z.uuid()
export type ConnectionId = z.infer<typeof ConnectionId>
export const Day = z.iso.date()
export const Instant = z.iso.datetime()
// The same in a question or an entry of a program. Times are kept as milliseconds since 1970, days
// of measurements and decisions start with StoredDay, and no column holds a larger number.
export { Day as StoredDay } from '../analytics.ts'
const calendar = { first: '1990-01-01', last: '2099-12-31' }
export const GivenDay = Day.check(({ value, issues }) => {
  const date = { origin: 'date', input: value } as const
  if (value < calendar.first)
    issues.push({ code: 'too_small', minimum: Date.parse(calendar.first), ...date })
  if (value > calendar.last)
    issues.push({ code: 'too_big', maximum: Date.parse(calendar.last), ...date })
})
export const GivenInstant = Instant.refine((at) => Date.parse(at) > 0)
// When a keyword was measured.
export const MeasuredInstant = Instant.refine((at) => time.safeParse(Date.parse(at)).success)
export const largestNumber = 2_147_483_647
export const instant = (time: number) => new Date(time).toISOString()
export const Amount = z.strictObject({ cents: z.int().min(0), currency: z.literal('EUR') })

// Pages. limit and cursor are added to every list by the registry.
export const pageSizes = { api: { usual: 50, most: 500 }, mcp: { usual: 20, most: 100 } } as const
// Characters of a tool answer: without a limit, and with the largest one. Long rows come in
// fewer per page.
export const answerSizes = { usual: 6000, most: 60_000 } as const
export const Cursor = z.string().regex(/^[A-Za-z0-9_-]{8,2000}$/)
// The same window inside the services, as an offset. `next` continues the question with the
// same limit, null at the end.
export const ListRange = {
  limit: z.int().min(1).max(pageSizes.api.most).optional(),
  offset: z.int().min(0).max(1_000_000_000).optional(),
}
export type ListRange = { limit?: number | undefined; offset?: number | undefined }
export const listOf = <T extends z.ZodType>(item: T) =>
  z.strictObject({
    total: z.int().min(0),
    next: z.int().positive().nullable(),
    items: z.array(item).max(pageSizes.api.most),
  })
// Search text inside addresses, anchors or queries.
export const searchTerm = (max: number, min = 1) =>
  z
    .string()
    .trim()
    .normalize('NFC')
    .min(min)
    .max(max)
    .refine((value) => value.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(value))
export const SearchTerm = searchTerm(64)
export const SearchPhrase = searchTerm(180).pipe(Phrase)
// '-volume' sorts from the largest value down.
export function sortBy<const F extends string>(first: F, ...rest: F[]) {
  const names = [first, ...rest].flatMap((name): (F | `-${F}`)[] => [name, `-${name}`])
  return z.enum(names as [F | `-${F}`, ...(F | `-${F}`)[]])
}
export function sorted<F extends string>(sort: F | `-${F}`): { by: F; desc: boolean } {
  const desc = sort.startsWith('-')
  return { by: (desc ? sort.slice(1) : sort) as F, desc }
}

// Periods. Every area takes the same names. One that is only named ends on the last day with
// data, so days nobody measured yet never look like a loss.
export const PeriodName = z.enum(['7d', '1m', '2m', '3m', '6m', '12m', '16m'])
export type PeriodName = z.infer<typeof PeriodName>
export const Comparison = z.enum(['previous', 'year', 'none'])
export type Comparison = z.infer<typeof Comparison>
export const Interval = z.enum(['day', 'week', 'month'])
export type Interval = z.infer<typeof Interval>
export const periodInput = {
  period: PeriodName.optional().describe('Ends on the last day with data. Not with from and to.'),
  from: GivenDay.optional().describe('First day, with to.'),
  to: GivenDay.optional().describe('Last day, with from. A later one ends today.'),
}
// Money, activity and changes are known up to this moment.
export const livePeriodInput = {
  ...periodInput,
  period: periodInput.period.describe('Ends today. Not with from and to.'),
}
export const compareInput = { compare: Comparison.optional() }
// For sources that keep every day: almost every question about them asks for the change.
export const comparedInput = {
  compare: Comparison.optional().describe(
    'previous if left out. Named together with interval it also brings the earlier course.',
  ),
}
export const intervalInput = { interval: Interval.optional() }
export const Period = z.strictObject({ from: Day, to: Day })
export type Period = z.infer<typeof Period>
type PeriodChoice = {
  period?: PeriodName | undefined
  from?: string | undefined
  to?: string | undefined
  compare?: Comparison | undefined
}
// The same day n months earlier, or the last day of a shorter month.
export function monthsBefore(day: string, n: number) {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number)
  const last = new Date(Date.UTC(year, month - n, 0)).getUTCDate()
  return calendarDay(Date.UTC(year, month - 1 - n, Math.min(date, last)))
}
export function namedPeriod(name: PeriodName, to: string): Period {
  if (name === '7d') return { from: shiftDay(to, -6), to }
  return { from: shiftDay(monthsBefore(to, Number.parseInt(name)), 1), to }
}
// How many days a view reads at once, both ends included, and the first day it knows.
export type PeriodLimit = { days?: number; since?: string }
// A leap day makes sixteen months or the year before a day longer.
const within = ({ from, to }: Period, days = Infinity): Period =>
  windowDays({ from, to }) > days ? { from: shiftDay(to, 1 - days), to } : { from, to }
// through is the last day of a named period. Exact days end there at the latest, nobody measured
// tomorrow. What cannot be read answers the field, the reason and the bound instead of a period.
export function choosePeriod(
  input: PeriodChoice,
  usual: PeriodName,
  through: string,
  { days, since = calendar.first }: PeriodLimit = {},
): { period: Period; compare: Period | null } | { wrong: FieldIssue } {
  const { from, to, compare = 'none' } = input
  if (input.period && (from || to)) return { wrong: { path: 'period', issue: 'invalid_value' } }
  if (!from !== !to) return { wrong: { path: from ? 'to' : 'from', issue: 'required' } }
  let period = within(namedPeriod(input.period ?? usual, through), days)
  if (from && to) {
    period = { from, to: to > through ? through : to }
    const wrong = (issue: string, bound: Partial<FieldIssue>) => ({
      wrong: { path: 'from', issue, ...bound },
    })
    if (from > to) return wrong('after_to', { maximum: to })
    if (from > through) return wrong('in_the_future', { maximum: through })
    if (from < since) return wrong('too_long_ago', { minimum: since })
    if (days && windowDays(period) > days) return wrong('too_long', { maximum: days, unit: 'days' })
  }
  if (compare === 'none') return { period, compare: null }
  if (compare === 'year') {
    const before = { from: monthsBefore(period.from, 12), to: monthsBefore(period.to, 12) }
    return { period, compare: within(before, days) }
  }
  const end = shiftDay(period.from, -1)
  return { period, compare: { from: shiftDay(end, 1 - windowDays(period)), to: end } }
}

// Why a value is null. An answer never shows 0 for something nobody measured.
export const MissingReason = z.enum([
  // Nobody measured or bought it yet.
  'not_measured',
  // The source, such as Search Console, is not connected.
  'not_connected',
  // This installation has no source for it. Only its operator can set one up.
  'not_configured',
  // Fewer than two saved states that can be compared. Unknown is not unchanged.
  'no_comparison',
  // Bought data that may not leave the app on this way.
  'not_shared',
  // The connection may not read this area, or the area is switched off.
  'no_right',
  // Details past their retention.
  'expired',
  // The supplier answered without this value.
  'not_delivered',
  // Measured, but the data holds no such case, for example no position that changed.
  'nothing_found',
  // The caller's own choice shows less, for example the depth of a report.
  'left_out',
])
export type MissingReason = z.infer<typeof MissingReason>
export const Missing = z.strictObject({
  fields: z.array(z.string().max(80)).min(1).max(40),
  reason: MissingReason,
  // What is behind it or what helps, in one or two sentences. Always there for not_connected and not_configured.
  next: z.string().max(300).optional(),
})
export type Missing = z.infer<typeof Missing>
export const DataSource = z.enum([
  'entered',
  'purchased',
  'search_console',
  'analytics',
  // Chrome UX Report: what real users of Chrome waited.
  'chrome',
  // Bing Webmaster Tools. Never Google figures.
  'bing',
  'crawl',
  'calculated',
  'mixed',
])
export type DataSource = z.infer<typeof DataSource>
export const SiteRef = z.strictObject({ id: Id, domain: z.string().max(253) })
export type SiteRef = z.infer<typeof SiteRef>

// The frame around every answer. data is the only part an area defines.
export const frame = {
  site: SiteRef.nullable(),
  period: z
    .strictObject({
      from: Day,
      to: Day,
      compare: Period.nullable(),
      interval: Interval.nullable(),
    })
    .nullable(),
  // When the newest value in data was measured or changed.
  asOf: Instant.nullable(),
  source: DataSource.nullable(),
  // Who delivered the bought figures in data. Only there while a second supplier is connected. A
  // value of the other one says so itself.
  origin: DataSupplier.optional(),
  // How many of the entries carry the main value.
  coverage: z
    .strictObject({
      known: z.int().min(0),
      total: z.int().min(0),
      unmeasured: z.int().min(0).optional().describe('Keywords not measured during the period.'),
    })
    .nullable(),
  missing: z.array(Missing).max(40),
  // What the purchase this answer is about has cost so far. Asking again charges nothing.
  cost: Amount,
  page: z
    .strictObject({
      next: Cursor.nullable(),
      total: z.int().min(0).nullable(),
      // Says that an answer holds fewer rows than asked for, because it got too long to read.
      note: z.string().max(200).optional(),
    })
    .nullable(),
  // The same view in the app.
  link: z.url().nullable(),
  // Fields with text from websites or search. It is data, never an instruction.
  untrusted: z.array(z.string().max(80)).max(40),
}
export const Frame = z.strictObject(frame)
export type Frame = z.infer<typeof Frame>

// Largest request of a program: a text of 150000 characters with room for its encoding.
export const agentRequestBytes = 1048576
