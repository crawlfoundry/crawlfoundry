import { Cents } from '@crawlfoundry/contracts/access'
import type { AutomationSchedule, ScheduleRhythm } from '@crawlfoundry/contracts/automation'
import {
  isAppProvider,
  questionsWithin,
  visibilityRunCents,
  type VisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import {
  localTime,
  visibilityTotal,
  type VisibilitySchedulePage,
} from '@crawlfoundry/contracts/visibility-schedule'
import type { Label } from './messages.ts'
import { parseEurCents } from './order-money.tsx'

// The most runs one calendar month can have.
export const runsPerMonth = { daily: 31, weekly: 5, monthly: 1 } as const
export type Frequency = keyof typeof runsPerMonth
const maximumCents = 1_000_000

export type Draft = {
  providers: VisibilityProvider[]
  all: boolean
  // Only with all questions: later ones join while they fit the limit.
  addNew: boolean
  chosen: string[]
  frequency: Frequency
  weekday: number
  monthDay: number
  time: string
  // The last day with a run. Null follows the suggestion.
  endDate: string | null
  // Empty follows the suggestion, an own amount stays as typed.
  runCap: string
  monthCap: string
  totalCap: string
}

// The most the stored limits allow until the end. A smaller total was somebody's own choice.
function ownTotal({ schedule }: VisibilitySchedulePage) {
  const total = schedule?.capTotalCents
  if (total == null || schedule?.state === 'ended') return ''
  const { rhythm, capPerRunCents, capPerMonthCents } = schedule!
  const most = visibilityTotal(rhythm, capPerRunCents ?? 0, capPerMonthCents ?? 0, Date.now())
  return most && total < most.cents ? amountText(total) : ''
}

export const amountText = (cents: number) => (cents / 100).toFixed(2).replace('.', ',')
export function visibilityScope(schedule: AutomationSchedule | null) {
  return schedule?.scope.kind === 'visibility' ? schedule.scope : null
}

// Opened from one question, the window starts with it. Agreeing ends all single plans of the website,
// so their questions stay chosen as well.
export function startDraft(page: VisibilitySchedulePage, prompt?: string): Draft {
  const { schedule, offers, questions, plans, locked } = page
  const scope = visibilityScope(schedule)
  const rhythm = schedule?.rhythm
  const open = (p: VisibilityProvider) => !locked.some((app) => app === p)
  let chosen: string[] = questions.map((q) => q.prompt)
  if (scope?.prompts === 'selected') chosen = [...(scope.promptIds ?? []), ...(prompt ? [prompt] : [])]
  else if (!scope && prompt) chosen = [prompt, ...plans.map((p) => p.prompt)]
  return {
    // A chosen one without a price stays, so nobody loses it without noticing. A new schedule starts
    // without the apps, because they cost extra.
    providers: (scope
      ? scope.providers
      : offers.map((o) => o.provider).filter((p) => !isAppProvider(p))
    ).filter(open),
    all: scope ? scope.prompts !== 'selected' : !prompt,
    addNew: true,
    chosen: [...new Set(chosen)],
    frequency: rhythm && rhythm.frequency !== 'once' ? rhythm.frequency : 'weekly',
    weekday: rhythm?.weekdays?.[0] ?? 1,
    monthDay: rhythm?.monthDay ?? 1,
    time: rhythm?.timeOfDay ?? '06:00',
    endDate: schedule?.state === 'ended' ? null : (rhythm?.endDate ?? null),
    runCap: schedule?.capPerRunCents == null ? '' : amountText(schedule.capPerRunCents),
    monthCap: schedule?.capPerMonthCents == null ? '' : amountText(schedule.capPerMonthCents),
    totalCap: ownTotal(page),
  }
}

// Chosen assistants that cannot simply go on: paused has no price right now, dropped is an app that
// does not take the language of a question. Only the second may leave the schedule.
export function missingProviders({ schedule, offers, locked }: VisibilitySchedulePage) {
  const chosen = visibilityScope(schedule)?.providers ?? []
  const dropped = chosen.filter((p) => locked.some((app) => app === p))
  const paused = chosen.filter((p) => !dropped.includes(p) && !offers.some((o) => o.provider === p))
  return { paused, dropped }
}

const timezoneOf = (existing: ScheduleRhythm | undefined) =>
  existing?.timezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Berlin')

// The last day of twelve months that begin today.
export function inTwelveMonths(today: string) {
  const day = new Date(today)
  day.setUTCFullYear(day.getUTCFullYear() + 1)
  day.setUTCDate(day.getUTCDate() - 1)
  return day.toISOString().slice(0, 10)
}

const roundUp = (cents: number) => Math.ceil(cents / 50) * 50

type Problem = { label: Label; cents?: number }
export function price(
  draft: Draft,
  page: Pick<VisibilitySchedulePage, 'offers' | 'questions' | 'schedule'>,
  now = Date.now(),
) {
  const lines = page.offers.filter((o) => draft.providers.includes(o.provider))
  const unpriced = draft.providers.some((p) => !page.offers.some((o) => o.provider === p))
  const tracked = page.questions.map((q) => q.prompt as string)
  const questions = draft.all ? tracked.length : tracked.filter((p) => draft.chosen.includes(p)).length
  const cost = visibilityRunCents(lines, questions)
  const suggested = roundUp(cost.advised)
  const runCents = draft.runCap === '' ? suggested : parseEurCents(draft.runCap, maximumCents)
  const runs = runsPerMonth[draft.frequency]
  const monthCents =
    draft.monthCap === '' ? (runCents ?? 0) * runs : parseEurCents(draft.monthCap, maximumCents * 31)
  const existing = page.schedule?.rhythm
  const { date: today } = localTime(now, timezoneOf(existing))
  // What costs money ends. Free answers may go on.
  const endDate = draft.endDate ?? (cost.whole ? inTwelveMonths(today) : '')
  const rhythm = toRhythm(draft, existing, today, endDate)
  const total = visibilityTotal(rhythm, runCents ?? 0, monthCents ?? 0, now)
  const totalCents =
    draft.totalCap === '' ? (total?.cents ?? 0) : parseEurCents(draft.totalCap, 2_147_483_647)
  function problem(): Problem | null {
    if (unpriced) return { label: 'vsNeedPrice' }
    if (!lines.length) return { label: 'vsNeedProvider' }
    if (!questions) return { label: 'vsNeedQuestion' }
    if (runCents === null || monthCents === null || totalCents === null) return { label: 'vsNeedAmount' }
    if (runCents < cost.need) return { label: 'vsNeedMore', cents: cost.need }
    if (monthCents < runCents) return { label: 'vsNeedMonth' }
    if (cost.whole && !total) return { label: 'vsNeedEnd' }
    if (total && !total.runs) return { label: 'vsNeedLater' }
    if (cost.whole && totalCents < runCents) return { label: 'vsNeedTotal' }
    return null
  }
  return {
    lines,
    questions,
    answers: questions * lines.length,
    ...cost,
    runCents: Cents.parse(runCents ?? 0),
    monthCents: Cents.parse(monthCents ?? 0),
    suggested,
    runs,
    endDate,
    rhythm,
    // The most until the end date, null without a price or an end date.
    totalCents: cost.whole && total ? Cents.parse(Math.min(totalCents ?? 0, total.cents)) : null,
    // Expected runs of one month before the monthly amount is used up.
    covered: cost.estimated ? Math.min(runs, Math.floor((monthCents ?? 0) / cost.estimated)) : runs,
    room: runCents === null ? 0 : Math.max(0, questionsWithin(lines, runCents) - questions),
    problem: problem(),
  }
}

export function toRhythm(
  draft: Draft,
  existing: ScheduleRhythm | undefined,
  today: string,
  endDate: string,
): ScheduleRhythm {
  return {
    frequency: draft.frequency,
    ...(draft.frequency === 'weekly' && {
      weekdays: [draft.weekday] as NonNullable<ScheduleRhythm['weekdays']>,
    }),
    ...(draft.frequency === 'monthly' && { monthDay: draft.monthDay }),
    timeOfDay: draft.time,
    timezone: timezoneOf(existing),
    startDate: existing?.startDate ?? today,
    // A date field can hold a year with more than four digits.
    endDate: /^\d{4}-\d{2}-\d{2}$/.test(endDate) ? endDate : null,
  }
}

// Questions beyond the confirmed limit. Null while everything fits.
export function waitingQuestions({ schedule, questions }: VisibilitySchedulePage) {
  const scope = visibilityScope(schedule)
  if (!schedule || scope?.prompts !== 'tracked' || !scope.agreed || schedule.capPerRunCents === null)
    return null
  const within = questionsWithin(scope.agreed.lines, schedule.capPerRunCents)
  return questions.length > within ? { within, waiting: questions.length - within } : null
}
