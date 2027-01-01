import { isDeepStrictEqual } from 'node:util'
import { Cents } from '@crawlfoundry/contracts/access'
import {
  type AutomationSchedule,
  type AutomationToolKind,
  NewScheduleTool,
  type NotificationRuleInput,
  type NotificationThreshold,
  type RhythmChange,
  type RunLine,
  ScheduleRhythm,
  type ScheduleScope,
  type UpdateScheduleInput,
} from '@crawlfoundry/contracts/automation'
import type {
  AlertInput,
  LimitName,
  NewTool,
  SchedulePreview,
  SchedulePreviewInput,
} from '@crawlfoundry/contracts/schedules'
import { VisibilityProvider, isAppProvider } from '@crawlfoundry/contracts/visibility'
import { visibilityTotal } from '@crawlfoundry/contracts/visibility-schedule'
import { auditPageLimit, unverifiedPageLimit } from '@crawlfoundry/contracts/fetch'
import { evidence, type Scope, type Tx } from '@crawlfoundry/database'
import type { z } from 'zod'
import type { PriceLookups } from './automation.ts'
import { type EstimateOutcome, estimateScopeCost } from './automation-runs.ts'
import { addDaysYmd, dayIn, occurrencesInRange, parseIsoDate, toIsoDate } from './automation-schedule.ts'
import { Fault } from './fault.ts'

const dayMs = 86_400_000
export const kindOf = {
  audit: 'audit',
  tracking: 'tracking',
  metrics: 'metrics',
  backlinks: 'links',
  visibility: 'visibility',
  reports: 'reports',
  index: 'index',
  watch: 'watch',
} as const satisfies Record<NewTool, NewScheduleTool>
export const isPaid = (kind: AutomationToolKind) =>
  !['audit', 'reports', 'index', 'watch'].includes(kind)
export const needsPreview = () =>
  new Fault('invalid_request', { fields: [{ path: 'previewId', issue: 'required' }] })

// Names a person can change. German is the default language of the product.
const names: Record<NewScheduleTool, string> = {
  audit: 'Site Audit',
  tracking: 'Rankings',
  metrics: 'Kennzahlen',
  links: 'Backlinks',
  visibility: 'KI-Sichtbarkeit',
  reports: 'Bericht',
  index: 'Google-Index',
  watch: 'Beobachtung',
}

export const price = (
  tx: Tx,
  scope: Scope,
  kind: AutomationToolKind,
  config: ScheduleScope,
  look: PriceLookups,
) =>
  estimateScopeCost(
    tx,
    scope,
    kind,
    config,
    kind === 'tracking' || kind === 'metrics' ? look.getRates?.(scope) : undefined,
    look.getMarket,
    look.getVisibility,
  )

// What one run is expected to cost. The second measurement it holds back is a line of its own.
export const expectedRunCents = (cents: number, lines: readonly RunLine[] = []) =>
  Cents.parse(cents - (lines.find(({ id }) => id === 'recheck')?.cents ?? 0))

// Everything the website watches. AI questions go to every provider with a price, without the apps,
// because they cost extra.
async function usualScope(
  tx: Tx,
  scope: Scope,
  kind: NewScheduleTool,
  { getVisibility }: PriceLookups,
): Promise<ScheduleScope> {
  if (kind === 'audit') {
    const { offline } = await evidence.origin(tx, scope)
    return { kind, mode: 'standard', maxPages: offline ? auditPageLimit : unverifiedPageLimit }
  }
  if (kind === 'tracking') return { kind, depth: 10, filter: 'all', protect: true }
  if (kind === 'metrics') return { kind, olderThanDays: 27 }
  if (kind !== 'visibility') return { kind }
  const providers: VisibilityProvider[] = []
  for (const provider of VisibilityProvider.options)
    if (!isAppProvider(provider) && (await getVisibility?.(tx, scope, [provider])))
      providers.push(provider)
  if (!providers.length) throw new Fault('not_configured')
  return { kind, prompts: 'tracked', providers }
}

const usualRhythm = { frequency: 'weekly', timeOfDay: '06:00', timezone: 'Europe/Berlin' } as const
export function mergeRhythm(before: ScheduleRhythm | undefined, change: RhythmChange = {}, now: number) {
  const { weekdays, monthDay, ...rest } = {
    ...(before ?? { ...usualRhythm, startDate: dayIn(change.timezone ?? usualRhythm.timezone, now) }),
    ...change,
  }
  const { success, data } = ScheduleRhythm.safeParse({
    ...rest,
    ...(rest.frequency === 'weekly' && { weekdays: weekdays ?? [1] }),
    ...(rest.frequency === 'monthly' && { monthDay: monthDay ?? 1 }),
  })
  if (!success)
    throw new Fault('invalid_request', { fields: [{ path: 'rhythm', issue: 'invalid_value' }] })
  return data
}

// An ended schedule that gets dates again starts without its old end.
const datesOf = ({ state, rhythm }: AutomationSchedule): ScheduleRhythm =>
  state === 'ended' ? { ...rhythm, endDate: null } : rhythm

// The most dates one calendar month can have.
export function monthlyRuns({ frequency, weekdays }: ScheduleRhythm) {
  if (frequency === 'daily') return 31
  return frequency === 'weekly' ? 5 * (weekdays?.length ?? 1) : 1
}

export const ruleInputs = (alerts: z.output<typeof AlertInput>[]): NotificationRuleInput[] =>
  alerts.map(({ threshold, ...alert }) => ({ ...alert, threshold: threshold ?? null }))
// What nobody named. Watching without a limit would never report anything.
export const watchLimits = [
  { metric: 'clicks_drop', value: 20 },
  { metric: 'visits_drop', value: 20 },
  { metric: 'measurement_stopped', value: 2 },
] as const satisfies NotificationThreshold[]
const usualAlerts = (kind: NewScheduleTool): NotificationRuleInput[] =>
  [
    { event: 'failed' as const, threshold: null },
    ...(isPaid(kind) ? [{ event: 'budget_low' as const, threshold: null }] : []),
    ...(kind === 'watch' ? watchLimits : []).map((threshold) => ({
      event: 'threshold_reached' as const,
      threshold,
    })),
  ].map((alert) => ({
    ...alert,
    enabled: true,
    channels: ['in_app'],
    recipients: [],
    bundling: 'immediate',
  }))

type Input = Omit<z.output<typeof SchedulePreviewInput>, 'tool' | 'scheduleId'>
type Chosen = SchedulePreview['chosen']
export type Draft = Awaited<ReturnType<typeof draftSchedule>>

// A paid schedule always ends, after twelve months if nobody says otherwise.
function endingRhythm(rhythm: ScheduleRhythm, now: number, chosen: Chosen): ScheduleRhythm {
  if (rhythm.endDate) return rhythm
  chosen.push('end')
  if (rhythm.frequency === 'once') return { ...rhythm, endDate: rhythm.startDate }
  const day = dayIn(rhythm.timezone, now)
  const last = addDaysYmd(parseIsoDate(rhythm.startDate > day ? rhythm.startDate : day), 365)
  return { ...rhythm, endDate: toIsoDate(last.year, last.month, last.day) }
}

// Limits somebody named stay. Those agreed to before stay while nothing they follow from changed.
function limitsFor(
  { limits = {} }: Input,
  existing: AutomationSchedule | undefined,
  rhythm: ScheduleRhythm,
  cost: EstimateOutcome,
  now: number,
  chosen: Chosen,
) {
  const need = cost.needCents ?? cost.estimatedRunCents
  const pick = (
    name: 'perRun' | 'perMonth' | 'total',
    named: number | undefined,
    before: number | null | undefined,
    least: number,
    usual: number,
  ) => {
    if (named !== undefined) return named
    if (before != null && before >= least) return before
    chosen.push(name)
    return usual
  }
  const advised = cost.advisedCents ?? Math.ceil(cost.estimatedRunCents * 1.25)
  const run = pick('perRun', limits.perRunCents, existing?.capPerRunCents, need, advised)
  const usual = run * monthlyRuns(rhythm)
  const sameMonth = existing && monthlyRuns(existing.rhythm) === monthlyRuns(rhythm)
  const before = sameMonth ? existing.capPerMonthCents : null
  const month = pick('perMonth', limits.perMonthCents, before, run, usual)
  const most = visibilityTotal(rhythm, run, month, now)?.cents ?? 0
  const agreed =
    run === existing?.capPerRunCents &&
    month === existing.capPerMonthCents &&
    isDeepStrictEqual(rhythm, existing.rhythm)
      ? existing.capTotalCents
      : null
  // Null while everything is free of charge.
  const total = most
    ? pick('total', limits.totalCents, agreed && Math.min(agreed, most), run, most)
    : null
  return { run, month, total, enough: run >= need && month >= run && (total ?? run) >= run }
}

function problemsOf(cost: EstimateOutcome, enough: boolean): SchedulePreview['problems'] {
  if (cost.rateVersion === null) return ['no_price']
  if (!cost.itemCount) return ['nothing_to_measure']
  return enough ? [] : ['below_expected']
}

export function keepFileChoice(scope: ScheduleScope, before?: AutomationSchedule) {
  return scope.kind === 'audit' &&
    scope.assets === undefined &&
    before?.scope.kind === 'audit' &&
    before.scope.assets === false
    ? { ...scope, assets: false }
    : scope
}

// Fills in what nobody named and prices it. A paid schedule always gets an end and all three limits.
export async function draftSchedule(
  tx: Tx,
  scope: Scope,
  kind: NewScheduleTool,
  input: Input,
  existing: AutomationSchedule | undefined,
  look: PriceLookups,
) {
  const now = Date.now()
  const chosen: Chosen = []
  const fill = <T>(name: Chosen[number], value: T): T => {
    chosen.push(name)
    return value
  }
  const paid = isPaid(kind)
  const config = input.scope
    ? keepFileChoice(input.scope, existing)
    : (existing?.scope ?? fill('scope', await usualScope(tx, scope, kind, look)))
  if (config.kind !== kind)
    throw new Fault('invalid_request', { fields: [{ path: 'scope.kind', issue: 'invalid_value' }] })
  if (!existing && !input.rhythm) chosen.push('rhythm')
  // Search volumes change once a month. Looking costs nothing, so it happens every day.
  const usual = { metrics: 'monthly', watch: 'daily' } as const
  const dates =
    !existing && (kind === 'metrics' || kind === 'watch')
      ? { frequency: usual[kind], ...input.rhythm }
      : input.rhythm
  const merged = mergeRhythm(existing && datesOf(existing), dates, now)
  const rhythm = paid ? endingRhythm(merged, now, chosen) : merged
  const next = occurrencesInRange(rhythm, now, now + 400 * dayMs, 4)
  if (!next.length) {
    const path = rhythm.frequency === 'once' ? 'rhythm.startDate' : 'rhythm.endDate'
    throw new Fault('invalid_request', { fields: [{ path, issue: 'too_small' }] })
  }

  const cost = await price(tx, scope, kind, config, look)
  const caps = paid ? limitsFor(input, existing, rhythm, cost, now, chosen) : null
  const rules = input.alerts
    ? ruleInputs(input.alerts)
    : existing
      ? undefined
      : fill('alerts', usualAlerts(kind))
  const change: UpdateScheduleInput & { name: string } = {
    name: input.name ?? existing?.name ?? fill('name', names[kind]),
    scope: config,
    rhythm,
    ...(input.resume && { state: 'active' }),
    ...(caps && {
      capPerRunCents: caps.run as Cents,
      capPerMonthCents: caps.month as Cents,
      ...(caps.total !== null && { capTotalCents: caps.total as Cents }),
    }),
    ...(rules && { rules }),
  }
  const runs = visibilityTotal(rhythm, 0, 0, now)?.runs ?? null
  const problems = caps ? problemsOf(cost, caps.enough) : []
  return { kind, paid, change, rhythm, config, cost, next, runs, chosen, problems }
}

// What somebody asks for as a change of a stored schedule. Limits only where someone named them.
export const asUpdate = (
  before: AutomationSchedule,
  { name, scope, rhythm, alerts, limits }: Input,
): UpdateScheduleInput => ({
  ...(name && { name }),
  ...(scope && { scope: keepFileChoice(scope, before) }),
  ...(rhythm && { rhythm: mergeRhythm(datesOf(before), rhythm, Date.now()) }),
  ...(alerts && { rules: ruleInputs(alerts) }),
  ...(limits?.perRunCents !== undefined && { capPerRunCents: limits.perRunCents }),
  ...(limits?.perMonthCents !== undefined && { capPerMonthCents: limits.perMonthCents }),
  ...(limits?.totalCents !== undefined && { capTotalCents: limits.totalCents }),
})

// A change that costs no more than agreed is saved as it is. Nothing is filled in, so a schedule from
// before stays without a total and without an end.
export async function keptDraft(
  tx: Tx,
  scope: Scope,
  existing: AutomationSchedule,
  after: UpdateScheduleInput,
  look: PriceLookups,
): Promise<Draft> {
  const now = Date.now()
  const { toolKind: kind } = existing
  const config = after.scope ?? existing.scope
  const rhythm = after.rhythm ?? existing.rhythm
  const change = {
    capPerRunCents: existing.capPerRunCents,
    capPerMonthCents: existing.capPerMonthCents,
    ...(existing.capTotalCents != null && { capTotalCents: existing.capTotalCents }),
    ...after,
    name: after.name ?? existing.name,
  }
  const run = change.capPerRunCents ?? 0
  const short = (change.capPerMonthCents ?? run) < run || (change.capTotalCents ?? run) < run
  return {
    kind: NewScheduleTool.parse(kind),
    paid: isPaid(kind),
    change,
    rhythm,
    config,
    cost: await price(tx, scope, kind, config, look),
    next: occurrencesInRange(rhythm, now, now + 400 * dayMs, 4),
    runs: visibilityTotal(rhythm, 0, 0, now)?.runs ?? null,
    chosen: [],
    problems: short ? ['below_expected'] : [],
  }
}

// Which limit ends the runs before their dates do. Null: none of them.
export function tightest(
  { change, cost, rhythm, runs }: Draft,
  balanceCents: number | null,
): LimitName | null {
  const expected = cost.estimatedRunCents
  if (!expected) return null
  if (balanceCents !== null && balanceCents < expected) return 'balance'
  if ((change.capPerRunCents ?? 0) < (cost.needCents ?? expected)) return 'run'
  if (change.capPerMonthCents != null && change.capPerMonthCents < expected * monthlyRuns(rhythm))
    return 'month'
  if (change.capTotalCents !== undefined && runs !== null && change.capTotalCents < expected * runs)
    return 'total'
  return null
}

// Dates per week, as in jobs.automation_pace. A single date comes before every rhythm that repeats.
const pace = ({ frequency, weekdays }: ScheduleRhythm) =>
  ({ once: 0, monthly: 0.25, weekly: weekdays?.length ?? 1, daily: 7 })[frequency]

// Whether a change can cost more than what someone agreed to. Dates are counted over 52 whole weeks, so
// another weekday is no change of the price.
export async function dearer(
  tx: Tx,
  scope: Scope,
  before: AutomationSchedule,
  after: UpdateScheduleInput,
  look: PriceLookups,
) {
  if (before.toolKind === 'visibility')
    return !!(
      after.scope ??
      after.rhythm ??
      after.capPerRunCents ??
      after.capPerMonthCents ??
      after.capTotalCents
    )
  if (
    after.scope?.kind === 'links' &&
    after.scope.lostLinks &&
    !(before.scope.kind === 'links' && before.scope.lostLinks)
  )
    return true
  // Younger figures are bought again more often, at the same price per run.
  const age = (config: ScheduleScope | undefined) =>
    config?.kind === 'metrics' ? config.olderThanDays : Infinity
  if (after.scope && age(after.scope) < age(before.scope)) return true
  const above = (cap: number | null | undefined, limit: number | null | undefined) =>
    cap != null && (limit == null || cap > limit)
  if (
    above(after.capPerRunCents, before.capPerRunCents) ||
    above(after.capPerMonthCents, before.capPerMonthCents) ||
    (before.capTotalCents != null && above(after.capTotalCents, before.capTotalCents))
  )
    return true
  if (after.rhythm && !isDeepStrictEqual(after.rhythm, before.rhythm)) {
    const now = Date.now()
    const dates = (rhythm: ScheduleRhythm) =>
      occurrencesInRange(rhythm, now, now + 364 * dayMs, 400).length
    const last = ({ endDate }: ScheduleRhythm) => endDate ?? '9999-12-31'
    // One that begins later has few dates in these weeks, whatever its rhythm.
    if (
      last(after.rhythm) > last(before.rhythm) ||
      pace(after.rhythm) > pace(before.rhythm) ||
      dates(after.rhythm) > dates(before.rhythm)
    )
      return true
  }
  return (
    !!after.scope &&
    !isDeepStrictEqual(after.scope, before.scope) &&
    (await price(tx, scope, before.toolKind, after.scope, look)).estimatedRunCents >
      before.estimatedRunCents
  )
}
