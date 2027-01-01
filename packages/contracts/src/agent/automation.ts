import { z } from 'zod'
import { Cents, Revision } from '../access.ts'
import {
  AutomationRunStatus,
  MetricsScopeConfig,
  NotificationBundling,
  GivenRhythmChange,
  NotificationChannel,
  NotificationThreshold,
  RhythmChange,
  ScheduleFrequency,
  UserId,
} from '../automation.ts'
import { RankDepth } from '../keyword-orders.ts'
import { ConfirmReason, LimitName, Month, Schedule, SchedulePreview } from '../schedules.ts'
import { promptLimit, runProviderLimit, VisibilityProvider } from '../visibility.ts'
import { AgentArea, Day, describedBy, Id, Instant, largestNumber } from './common.ts'
import { PurchasePreview } from './purchases.ts'

// Everything that repeats by itself, for programs. A schedule is named after the area whose
// data it renews (packages/core/src/schedules.ts keeps the older names of the tools).

// Rows the examples name. tests/capabilities/automation.ts creates them.
export const scheduleSample = {
  crawl: 'a0000000-0000-4000-8000-000000000101',
  resting: 'a0000000-0000-4000-8000-000000000102',
  spare: 'a0000000-0000-4000-8000-000000000103',
  alert: 'a0000000-0000-4000-8000-000000000111',
  spareAlert: 'a0000000-0000-4000-8000-000000000112',
} as const

export const MeasuredKind = AgentArea.extract([
  'audit',
  'rankings',
  'keywords',
  'backlinks',
  'ai_visibility',
  'reports',
  'search_console',
  'local',
  'domains',
])
// watch renews nothing. It looks at what is stored and only reports.
export const ScheduleKind = z.enum([...MeasuredKind.options, 'watch'])
export type ScheduleKind = z.infer<typeof ScheduleKind>
export const FreeScheduleKind = ScheduleKind.extract(['audit', 'reports', 'search_console', 'watch'])
export const PaidScheduleKind = ScheduleKind.extract([
  'rankings',
  'keywords',
  'backlinks',
  'ai_visibility',
])

const text = z.string()
const count = z.int().min(0)
const ids = z.array(Id).min(1).max(100)
// One flat choice instead of one shape per kind. A field of another kind is refused. Every
// character here is read by a model in each conversation, so only what a name leaves open is told.
const paidScope = {
  lostLinks: z.boolean().optional().describe('Buy lost links only if the referring list is cut.'),
  keywords: z
    .enum(['all', 'starred', 'tag', 'selected'])
    .optional()
    .describe('Which watched ones. all takes in new ones.'),
  tag: text.trim().min(1).max(80).optional(),
  keywordIds: z.array(Id).min(1).max(2000).optional(),
  depth: RankDepth.optional().describe('Results checked per search, usually 10.'),
  device: z.enum(['all', 'desktop', 'mobile']).optional(),
  market: text.trim().max(8).optional().describe('Country, such as DE.'),
  olderThanDays: MetricsScopeConfig.shape.olderThanDays
    .removeDefault()
    .optional()
    .describe('Buys figures again once they are older, usually 27.'),
  questionIds: z.array(Id).min(1).max(promptLimit).optional().describe('All watched ones if left out.'),
  providers: z.array(VisibilityProvider).min(1).max(runProviderLimit).optional(),
}
const paidFields =
  'backlinks: lostLinks. rankings: keywords, tag, keywordIds, depth, device, market. keywords: olderThanDays, market. ai_visibility: questionIds, providers.'
const PaidScope = z.strictObject(paidScope).describe(`Fields by kind. ${paidFields}`)
export const ScheduleScope = z
  .strictObject({
    ...paidScope,
    mode: z
      .enum(['standard', 'render', 'sitemap', 'list', 'sample'])
      .optional()
      .describe(
        'standard follows links, sitemap uses the homepage and sitemap, list only urls. render and sample cannot be scheduled.',
      ),
    sitemap: z.boolean().optional().describe('Must agree with mode and maxPages.'),
    render: z.boolean().optional().describe('Only false is supported. Omit for automatic sampling.'),
    maxPages: z.int().min(1).max(5000).optional(),
    assets: z.boolean().optional().describe('Check up to 500 local files per audit.'),
    include: z.array(text.trim().min(1).max(200)).max(20).optional().describe('Only these paths.'),
    exclude: z.array(text.trim().min(1).max(200)).max(20).optional(),
    urls: z
      .array(text.trim().min(1).max(500))
      .max(200)
      .optional()
      .describe('Distinct local paths for list only. No include or exclude. At most maxPages.'),
    reportId: Id.optional(),
  })
  .describe(
    `Fields by kind. audit: mode, maxPages, assets, include, exclude, urls, sitemap, render. reports: reportId, required. ${paidFields}`,
  )
export type ScheduleScope = z.infer<typeof ScheduleScope>

const Metric = NotificationThreshold.shape.metric.exclude(['budget_below_pct'])
export const AlertOn = z.enum(['finished', 'failed', 'budget_low', ...Metric.options])
export type AlertOn = z.infer<typeof AlertOn>
export const AlertMetric = Metric
const alert = {
  on: AlertOn.describe(
    'finished, failed, budget_low (80% of a limit used), or with value a change since the run before. rankings: rank_drop (places of one keyword), top10_lost, target_changed (keywords showing another page than chosen), visibility_drop (percentage points). backlinks: links_lost, links_gained (important referring domains, gains need two complete lists). audit: errors_min, score_drop. search_console: index_dropped (pages). ai_visibility: mentions_drop, voice_drop (percentage points), citations_lost (own pages). watch: clicks_drop, visits_drop (percent in 7 days), measurement_stopped (days), local_found_drop, local_top3_drop (percentage points), tasks_waiting.',
  ),
  value: z
    .number()
    .positive()
    .max(1000000)
    .optional()
    .describe('Smallest change that counts. More than 5 places is 6.'),
  channels: z.array(NotificationChannel).min(1).max(2).optional().describe('Usually in_app.'),
  recipients: z
    .array(UserId)
    .max(50)
    .optional()
    .describe('IDs from view recipients of schedules_list. Usually the person behind this connection.'),
  bundling: NotificationBundling.optional(),
  enabled: z.boolean().optional(),
}
export const NewAlert = z.strictObject(alert)
export type NewAlert = z.infer<typeof NewAlert>
// What the paid kinds can tell. Each call costs a model every character, so the others stay out.
const PaidAlertOn = AlertOn.extract([
  ...(['finished', 'failed', 'budget_low', 'rank_drop', 'top10_lost', 'target_changed'] as const),
  ...([
    'visibility_drop',
    'links_lost',
    'links_gained',
    'mentions_drop',
    'voice_drop',
    'citations_lost',
  ] as const),
]).describe(
  'finished, failed, budget_low, or with value a change since the run before. rankings: rank_drop (places of one keyword), top10_lost, target_changed (keywords showing another page than chosen), visibility_drop (percentage points). backlinks: links_lost, links_gained (important referring domains, gains need two complete lists). ai_visibility: mentions_drop, voice_drop (percentage points), citations_lost (own pages).',
)
// One list for both, so a tool describes it once.
const AlertEdit = NewAlert.partial().extend({
  alertId: Id.optional().describe('Changes this one. Left out: adds one, which needs on.'),
})
export type AlertEdit = z.infer<typeof AlertEdit>
export const ScheduleAlert = z.strictObject({
  id: Id,
  on: AlertOn,
  value: z.number().nullable(),
  enabled: z.boolean(),
  channels: z.array(NotificationChannel),
  recipients: z.array(UserId),
  bundling: NotificationBundling,
})
export type ScheduleAlert = z.infer<typeof ScheduleAlert>

const rhythm = describedBy(GivenRhythmChange, 'schedules_save', 'rhythm').describe(
  'Only what differs. Usual: Mondays (1) at 06:00 Europe/Berlin, watch daily, keywords monthly.',
)
const Limits = z.strictObject({
  perRunCents: Cents.nullable(),
  // Calendar month in the time zone of the schedule.
  perMonthCents: Cents.nullable(),
  // From the agreement until the end.
  totalCents: Cents.nullable(),
  // Only local and domains.
  maximumRuns: count.nullable(),
})
const LimitChange = z
  .strictObject({
    perRunCents: Cents.positive(),
    perMonthCents: Cents.positive(),
    totalCents: Cents.positive().max(largestNumber),
  })
  .partial()
  .describe('Euro cents. The smallest one decides.')

const row = {
  id: Id,
  kind: ScheduleKind,
  name: text,
  state: Schedule.shape.state,
  // The code why it is blocked or how its last run failed.
  reason: text.nullable(),
  // Runs again only after a person or schedules_preview confirmed it anew.
  needsConfirmation: ConfirmReason.nullable(),
  frequency: ScheduleFrequency,
  nextAt: Instant.nullable(),
  expectedRunCents: Cents.nullable(),
  missing: Schedule.shape.missing,
  spentMonthCents: Cents.nullable(),
  limits: Limits,
  // Null without the right to read the area it measures.
  last: z
    .strictObject({
      at: Instant.nullable(),
      state: AutomationRunStatus,
      reason: text.nullable(),
      costCents: Cents.nullable(),
    })
    .nullable(),
}
export const ScheduleRow = z.strictObject(row)
export type ScheduleRow = z.infer<typeof ScheduleRow>
export const ScheduleDetail = z.strictObject({
  ...row,
  // Null for local and domains, whose area keeps them.
  scope: ScheduleScope.nullable(),
  rhythm: RhythmChange.nullable(),
  // The next four dates.
  next: z.array(Instant).max(4),
  runs: count,
  leftTotalCents: Cents.nullable(),
  alerts: z.array(ScheduleAlert),
  // Send it back with a change, so nobody overwrites one they have not seen.
  version: Revision.nullable(),
})
export type ScheduleDetail = z.infer<typeof ScheduleDetail>

const filter = {
  kinds: z.array(ScheduleKind).min(1).max(ScheduleKind.options.length).optional(),
  states: z.array(Schedule.shape.state).min(1).max(4).optional(),
}
export const ScheduleListInput = z.strictObject(filter)
export const ScheduleList = z.strictObject({ items: z.array(ScheduleRow) })
export const ScheduleById = z.strictObject({ scheduleId: Id })
export const OrganizationScheduleList = z.strictObject({
  items: z.array(z.strictObject({ siteId: Id, domain: text, ...row })),
})

export const ScheduleRunsInput = z.strictObject({
  scheduleId: Id,
  runStates: z.array(AutomationRunStatus).min(1).max(AutomationRunStatus.options.length).optional(),
})
export const ScheduleRunRow = z.strictObject({
  id: Id,
  // The date it was planned for.
  slotAt: Instant,
  state: AutomationRunStatus,
  reason: text.nullable(),
  costCents: Cents.nullable(),
  finishedAt: Instant.nullable(),
  // For runs_get. Null when nothing was started.
  runId: Id.nullable(),
  // Somebody started it early.
  byHand: z.boolean(),
})
export const ScheduleRuns = z.strictObject({ items: z.array(ScheduleRunRow) })

export const ScheduleCalendarInput = z.strictObject({
  // The weeks of a calendar are numbered within these years.
  from: Day.refine((day) => day >= '2020-01-06' && day < '2100-12-01')
    .optional()
    .describe('A day of the first of four weeks. The current week if left out.'),
})
const date = {
  at: Instant,
  scheduleId: text,
  kind: ScheduleKind,
  name: text,
  state: z.enum(['planned', 'completed', 'failed', 'blocked', 'paused']),
  expectedCents: Cents.nullable(),
}
export const ScheduleCalendar = z.strictObject({
  from: Day,
  to: Day,
  expectedCents: Cents.nullable(),
  items: z.array(z.strictObject(date)),
})
export const OrganizationScheduleCalendar = z.strictObject({
  from: Day,
  to: Day,
  expectedCents: Cents.nullable(),
  items: z.array(z.strictObject({ siteId: Id, domain: text, ...date })),
})

export const ScheduleBudgetInput = z.strictObject({
  month: Month.optional().describe('Such as 2026-12. The current month if left out.'),
})
const amounts = {
  schedules: count,
  spentCents: Cents.nullable(),
  // Dates still to come this month at the expected price.
  plannedCents: Cents.nullable(),
  // Null as soon as one of them has no limit.
  limitCents: Cents.nullable(),
  freeCents: Cents.nullable(),
}
export const ScheduleBudget = z.strictObject({
  month: Month,
  items: z.array(z.strictObject({ siteId: Id, domain: text, kind: ScheduleKind, ...amounts })),
  total: z.strictObject(amounts),
  // Scheduled crawls are free within these numbers per month, across the organization.
  crawls: z.strictObject({ used: count, planned: count, limit: count, perSite: count }),
})
export const ScheduleAdviceInput = z.strictObject({
  budgetCents: Cents.positive()
    .optional()
    .describe('What may be spent per month. withinBudget follows it.'),
})
export const ScheduleAdvice = z.strictObject({
  items: z.array(
    z.strictObject({
      kind: ScheduleKind,
      frequency: ScheduleFrequency,
      // Keywords, questions or pages.
      items: count,
      perRunCents: Cents,
      // The most a full month can cost.
      perMonthCents: Cents,
      totalCents: Cents.nullable(),
      withinBudget: z.boolean(),
    }),
  ),
  perMonthCents: Cents,
  withinBudgetCents: Cents,
})
export const Recipients = z.strictObject({
  // No name: this person entered an address in its place.
  items: z.array(z.strictObject({ id: UserId, name: text.nullable(), role: text })),
})

const Name = text.trim().min(1).max(120)
const alerts = z
  .array(AlertEdit)
  .max(6)
  .describe(
    'failed is always there. create watch without any takes clicks_drop 20, visits_drop 20 and measurement_stopped 2.',
  )
export const CreateSchedule = z.strictObject({
  kind: FreeScheduleKind,
  name: Name.optional(),
  scope: ScheduleScope.optional(),
  rhythm: rhythm.optional(),
  alerts: alerts.optional(),
})
export type CreateSchedule = z.infer<typeof CreateSchedule>
export const ChangeSchedule = z.strictObject({
  scheduleId: Id,
  version: Revision.optional().describe('From view one, to refuse if somebody changed it since.'),
  name: Name.optional(),
  scope: ScheduleScope.optional(),
  rhythm: rhythm.optional(),
  limits: LimitChange.optional(),
  alerts: alerts.optional(),
})
export type ChangeSchedule = z.infer<typeof ChangeSchedule>

// What costs money: a new schedule, a dearer one or one that goes on.
export const PreviewSchedule = z.strictObject({
  kind: PaidScheduleKind.optional().describe('For a new schedule.'),
  scheduleId: Id.optional().describe('Instead of kind: for a change of this one.'),
  version: Revision.optional(),
  name: Name.optional(),
  scope: PaidScope.optional(),
  rhythm: rhythm.optional(),
  limits: LimitChange.optional(),
  alerts: z
    .array(NewAlert.extend({ on: PaidAlertOn }))
    .max(6)
    .optional()
    .describe('Only with kind. failed and budget_low are always there.'),
  resume: z.boolean().optional().describe('With scheduleId: also ends its pause.'),
})
export type PreviewSchedule = z.infer<typeof PreviewSchedule>
export const PreviewedSchedule = z.strictObject({
  // For purchases_confirm. Null when nothing has to be bought, or not like this.
  previewId: Id.nullable(),
  // What to do now: purchases_confirm buys it. schedules_save saves it, because it costs no more
  // than agreed before. change_request: plan.problems or purchase.state says what is in the way.
  step: z.enum(['purchases_confirm', 'schedules_save', 'change_request']),
  plan: z.strictObject({
    kind: ScheduleKind,
    scheduleId: Id.nullable(),
    name: text,
    scope: ScheduleScope.nullable(),
    rhythm: RhythmChange.nullable(),
    // What nobody named and the server chose.
    chosen: SchedulePreview.shape.chosen,
    next: z.array(Instant).max(4),
    // Until the end.
    runs: count.nullable(),
    // Keywords, questions or domains of one run.
    items: count,
    linkLists: SchedulePreview.shape.expected.shape.linkLists,
    // Without a second measurement, which a run holds back but rarely needs.
    expectedRunCents: Cents,
    expectedThisMonthCents: Cents,
    // The most dates of one month, and how many of them limits.perMonthCents and the budget of
    // the connection pay for, beside its other schedules.
    runsPerMonth: z.strictObject({ planned: count, covered: count }),
    limits: Limits,
    // The limit that stops it before its end. Null: none of them.
    tightest: LimitName.nullable(),
    problems: SchedulePreview.shape.problems,
    // What is measured and paid for again, and what the other schedules leave of the budget.
    note: text.optional(),
  }),
  purchase: PurchasePreview.nullable(),
})
export type PreviewedSchedule = z.infer<typeof PreviewedSchedule>
export const SetScheduleState = z.strictObject({
  scheduleIds: ids,
  state: z.enum(['active', 'paused']),
})
const Outcome = z.strictObject({
  id: Id,
  result: z.enum(['done', 'failed']),
  // The code of the refusal.
  error: text.nullable(),
  state: Schedule.shape.state.nullable(),
  nextAt: Instant.nullable(),
})
export const ScheduleOutcomes = z.strictObject({ items: z.array(Outcome) })
export const OrganizationScheduleOutcomes = z.strictObject({
  // Null: no schedule of a website this connection reaches.
  items: z.array(Outcome.extend({ siteId: Id.nullable() })),
})
export const StartedRun = z.strictObject({
  scheduleId: Id,
  state: AutomationRunStatus,
  reason: text.nullable(),
  // For runs_get.
  runId: Id.nullable(),
})

export const DeleteSchedules = z.strictObject({ scheduleIds: ids })
export const DeletedSchedules = z.strictObject({
  items: z.array(
    z.strictObject({
      id: Id,
      // ended: it never runs again and stays readable in its area.
      result: z.enum(['deleted', 'ended', 'failed']),
      error: text.nullable(),
      name: text.nullable(),
      restorableUntil: Instant.nullable(),
    }),
  ),
})
export const AlertById = z.strictObject({ scheduleId: Id, alertId: Id })
export const AddAlert = z.strictObject({ scheduleId: Id, ...alert })
export const ChangeAlert = NewAlert.partial().extend({ scheduleId: Id, alertId: Id })
export const DeletedAlert = z.strictObject({ id: Id })
export type AddAlert = z.infer<typeof AddAlert>
export type ChangeAlert = z.infer<typeof ChangeAlert>
