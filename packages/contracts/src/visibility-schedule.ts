import { z } from 'zod'
import { Cents, Revision, WorkspaceId } from './access.ts'
import { AutomationSchedule, type ScheduleRhythm } from './automation.ts'
import { DocumentId, Prompt } from './documents.ts'
import {
  appProviders,
  promptLimit,
  runProviderLimit,
  VisibilityOffer,
  VisibilityProvider,
  VisibilityTerms,
} from './visibility.ts'

const count = z.int().nonnegative()
const instant = z.int().positive()

const dayMs = 86_400_000
const dayNumber = (date: string) => Math.round(Date.parse(date) / dayMs)

// Date and time of a moment in the time zone of a schedule.
export function localTime(at: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    time: `${part('hour')}:${part('minute')}`,
  }
}

// The dates a schedule can still have from now until its end date, and the calendar months they touch.
function remainingRuns(rhythm: ScheduleRhythm, end: string, now: number) {
  const today = localTime(now, rhythm.timezone)
  const start = dayNumber(rhythm.startDate)
  const from = Math.max(start, dayNumber(today.date) + (rhythm.timeOfDay < today.time ? 1 : 0))
  const last = dayNumber(end)
  if (from > last) return { runs: 0, months: 0 }
  const [first, until] = [new Date(from * dayMs), new Date(last * dayMs)]
  const months =
    (until.getUTCFullYear() - first.getUTCFullYear()) * 12 +
    until.getUTCMonth() -
    first.getUTCMonth() +
    1
  if (rhythm.frequency === 'daily') return { runs: last - from + 1, months }
  // Day 0 was a Thursday.
  const weekday = (day: number) => ((((day + 3) % 7) + 7) % 7) + 1
  if (rhythm.frequency === 'weekly') {
    const days = rhythm.weekdays?.length ? rhythm.weekdays : [weekday(start)]
    const runs = days.map((day) =>
      Math.max(0, Math.floor((last - from - ((day - weekday(from) + 7) % 7)) / 7) + 1),
    )
    return { runs: runs.reduce((sum, n) => sum + n, 0), months }
  }
  if (rhythm.frequency === 'once') return { runs: from === start ? 1 : 0, months: 1 }
  // Short months run on their last day.
  const monthDay = rhythm.monthDay ?? Number(rhythm.startDate.slice(8))
  const inMonth = (date: Date) =>
    Math.min(monthDay, new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate())
  const missed =
    (first.getUTCDate() > inMonth(first) ? 1 : 0) + (until.getUTCDate() < inMonth(until) ? 1 : 0)
  return { runs: Math.max(0, months - missed), months }
}

// The most a schedule can cost from now until its end date: every run at its limit, or every calendar
// month at its limit when that is less. The server stores it with the approval and stops at it.
export function visibilityTotal(
  rhythm: ScheduleRhythm,
  capPerRunCents: number,
  capPerMonthCents: number,
  now: number,
) {
  if (!rhythm.endDate) return null
  const { runs, months } = remainingRuns(rhythm, rhythm.endDate, now)
  return { runs, cents: Math.min(runs * capPerRunCents, months * capPerMonthCents) }
}

// Why answers are missing. The page has a sentence for each, an unknown one falls back to unavailable.
export const VisibilityGap = z
  .enum([
    'limit',
    'provider_limit',
    'price_changed',
    'balance',
    'busy',
    'access',
    'request',
    'closed',
    'sale_closed',
    'account_changed',
    'module',
    'permission',
    'schedule',
    // A person stopped the run before this question was sent.
    'cancelled',
    'prompt',
    'invalid',
    'interrupted',
    'revoked',
    'empty',
    'unavailable',
  ])
  .catch('unavailable')
export type VisibilityGap = z.infer<typeof VisibilityGap>

export const VisibilityRunLine = z.strictObject({
  provider: VisibilityProvider,
  model: z.string().max(100),
  asked: count,
  delivered: count,
  missing: count,
  unresolved: count,
  // Ordered: paid and on its way. Waiting: not sent yet. Runs from before have neither.
  ordered: count.default(0),
  waiting: count.default(0),
  // Of the missing ones: paid, but without a text. Asking again is paid again.
  empty: count.default(0),
  // Null without the right to see costs.
  costMicros: count.nullable(),
  reason: VisibilityGap.nullable(),
})
export type VisibilityRunLine = z.infer<typeof VisibilityRunLine>

export const VisibilityRunStatus = z.enum([
  'running',
  'completed',
  'partial',
  'unresolved',
  'failed',
  'cancelled',
])
export type VisibilityRunStatus = z.infer<typeof VisibilityRunStatus>
export const VisibilityRun = z.strictObject({
  id: z.uuid(),
  source: z.enum(['schedule', 'manual']),
  status: VisibilityRunStatus,
  measuredAt: instant,
  finishedAt: instant.nullable(),
  maximumCents: Cents.nullable(),
  costCents: Cents.nullable(),
  // Still reserved for answers without a receipt, at most 24 hours after sending.
  restCents: Cents.nullable(),
  lines: z.array(VisibilityRunLine).max(runProviderLimit),
})
export type VisibilityRun = z.infer<typeof VisibilityRun>

const question = { prompt: DocumentId, version: Revision, text: Prompt.shape.text }
// One run, and the questions in it that have no answer.
export const VisibilityRunDetail = z.strictObject({
  run: VisibilityRun,
  missing: z.array(
    z.strictObject({ ...question, provider: VisibilityProvider, reason: VisibilityGap.nullable() }),
  ),
})
export type VisibilityRunDetail = z.infer<typeof VisibilityRunDetail>
export const VisibilityOverview = z.strictObject({
  canManage: z.boolean(),
  canBuy: z.boolean(),
  // Supplier accounts the balance cannot buy from at the moment.
  closed: z.array(z.string().max(40)).max(8),
  questions: z.array(z.strictObject(question)).max(promptLimit),
  runs: z.array(VisibilityRun).max(30),
  // Questions of the newest run without an answer, so they can be asked again.
  missing: z.array(
    z.strictObject({ provider: VisibilityProvider, prompt: DocumentId, version: Revision }),
  ),
  // Single plans from before the schedule of the whole website.
  plans: z.array(
    z.strictObject({
      prompt: DocumentId,
      text: Prompt.shape.text,
      provider: VisibilityProvider,
      days: z.int().positive(),
      remaining: z.int().positive(),
      reason: z.enum(['price_changed', 'prices_unavailable']).optional(),
      nextAt: instant.nullable(),
    }),
  ),
})
export type VisibilityOverview = z.infer<typeof VisibilityOverview>

export const VisibilitySchedulePage = VisibilityOverview.omit({ closed: true }).extend({
  workspaceId: WorkspaceId,
  payer: VisibilityTerms.shape.payer,
  // Null when the operator pays the provider directly and without the right to see costs.
  availableCents: Cents.nullable(),
  offers: z
    .array(
      z.strictObject({
        provider: VisibilityProvider,
        label: VisibilityOffer.shape.label,
        model: VisibilityOffer.shape.model,
        via: VisibilityOffer.shape.via,
        webSearch: VisibilityOffer.shape.webSearch,
        estimatedMicros: count,
        maximumMicros: count,
      }),
    )
    .max(runProviderLimit),
  schedule: AutomationSchedule.nullable(),
  // Apps that are not confirmed for the language of a tracked question.
  locked: z.array(z.enum(appProviders)),
  // The answers of the apps come from another account now, so a member has to agree again.
  reconfirm: z.boolean(),
})
export type VisibilitySchedulePage = z.infer<typeof VisibilitySchedulePage>
