import { z } from 'zod'
import { Payer } from './order-money.ts'
import { Cents, Revision, WorkspaceId } from './access.ts'
import {
  AutomationRunRecord,
  AutomationRunStatus,
  GivenRhythmChange,
  NotificationRule,
  NotificationRuleId,
  NotificationRuleInput,
  NotificationThreshold,
  RunLine,
  ScheduleFrequency,
  ScheduleId,
  ScheduleRhythm,
  ScheduleScope,
  UnifiedScheduleRow,
} from './automation.ts'

// Everything that repeats in one shape, whoever stores it. Local grids and domain data keep their
// dates in their own area (schedules.sql) and are paused, resumed and ended here like all others.
export const ScheduleTool = z.enum([
  'audit',
  'tracking',
  'metrics',
  'backlinks',
  'visibility',
  'reports',
  'index',
  'watch',
  'local',
  'domain',
])
export type ScheduleTool = z.infer<typeof ScheduleTool>
// Local grids and domain data are created in their area, where a place or a domain is chosen.
export const NewTool = ScheduleTool.exclude(['local', 'domain'])
export type NewTool = z.infer<typeof NewTool>
export const FreeTool = NewTool.extract(['audit', 'reports', 'index', 'watch'])
export type FreeTool = z.infer<typeof FreeTool>

const instant = z.int().nonnegative()
const count = z.int().nonnegative()
const Name = z.string().trim().min(1).max(120)
const cursor = z.string().min(1).max(120).optional()

// Cents of EUR. The smallest limit always decides.
export const ScheduleLimits = z.strictObject({
  perRunCents: Cents.nullable(),
  // Calendar month in the time zone of the schedule.
  perMonthCents: Cents.nullable(),
  // From the agreement until the end.
  totalCents: Cents.nullable(),
  maximumRuns: count.nullable(),
})
export type ScheduleLimits = z.infer<typeof ScheduleLimits>

// Why only a new preview makes it run again. account: the answers would come from another account.
// permission: the person it runs for may no longer buy.
export const ConfirmReason = z.enum(['price', 'run_limit', 'total_limit', 'account', 'permission'])
export type ConfirmReason = z.infer<typeof ConfirmReason>

export const Schedule = z.strictObject({
  id: ScheduleId,
  workspaceId: WorkspaceId,
  domain: z.string(),
  tool: ScheduleTool,
  name: z.string(),
  state: z.enum(['active', 'paused', 'blocked', 'ended']),
  // The stored code of a blocked schedule or of its last run.
  reason: z.string().nullable(),
  needsConfirmation: ConfirmReason.nullable(),
  // Null where the area keeps it.
  scope: ScheduleScope.nullable(),
  rhythm: ScheduleRhythm.nullable(),
  frequency: ScheduleFrequency,
  limits: ScheduleLimits,
  // The most one run held back when the schedule was saved.
  estimatedRunCents: Cents,
  // What a run costs today when it needs no second measurement. Only for schedules that have one.
  expectedRunCents: UnifiedScheduleRow.shape.expectedRunCents,
  missing: UnifiedScheduleRow.shape.missing,
  spent: z.strictObject({ monthCents: Cents, totalLeftCents: Cents.nullable(), runs: count }),
  // The next dates, at most four.
  next: z.array(instant).max(4),
  last: z
    .strictObject({
      at: instant.nullable(),
      status: AutomationRunStatus,
      reason: z.string().nullable(),
      costCents: Cents.nullable(),
    })
    .nullable(),
  alerts: z.array(NotificationRule),
  // Null: a plan of an earlier version that only its own area changes.
  version: Revision.nullable(),
  createdBy: z.string().nullable(),
})
export type Schedule = z.infer<typeof Schedule>

export const ScheduleQuery = z.strictObject({
  tools: z.array(ScheduleTool).min(1).max(ScheduleTool.options.length).optional(),
  states: z.array(Schedule.shape.state).min(1).max(4).optional(),
  // Only across an organization.
  sites: z.array(WorkspaceId).min(1).max(200).optional(),
  limit: z.int().min(1).max(500).default(50),
  cursor,
})
export type ScheduleQuery = z.input<typeof ScheduleQuery>
export const SchedulePage = z.strictObject({
  items: z.array(Schedule),
  nextCursor: z.string().nullable(),
})
export type SchedulePage = z.infer<typeof SchedulePage>

// budget_low answers when a limit reaches 80 percent. The share is fixed.
export const AlertInput = NotificationRuleInput.omit({ id: true }).extend({
  enabled: z.boolean().default(true),
  threshold: NotificationThreshold.extend({
    metric: NotificationThreshold.shape.metric.exclude(['budget_below_pct']),
  })
    .nullable()
    .optional(),
  channels: NotificationRuleInput.shape.channels.min(1).default(['in_app']),
  // Empty: the person who created the schedule.
  recipients: NotificationRuleInput.shape.recipients.default([]),
  bundling: NotificationRuleInput.shape.bundling.default('immediate'),
})
export type AlertInput = z.input<typeof AlertInput>

const changes = {
  name: Name.optional(),
  scope: ScheduleScope.optional(),
  rhythm: GivenRhythmChange.optional(),
  alerts: z.array(AlertInput).max(8).optional(),
}
const limits = z
  .strictObject({
    perRunCents: Cents.positive(),
    perMonthCents: Cents.positive(),
    totalCents: Cents.positive(),
  })
  .partial()
export const SchedulePreviewInput = z
  .strictObject({
    // Something new, or
    tool: NewTool.optional(),
    // an existing schedule, also one of a local grid or of domain data to resume it.
    scheduleId: ScheduleId.optional(),
    // The version the change starts from. If somebody else changed it since, the answer is conflict.
    version: Revision.optional(),
    ...changes,
    limits: limits.optional(),
    // Saving it also ends a pause.
    resume: z.boolean().optional(),
  })
  .refine((v) => (v.tool === undefined) !== (v.scheduleId === undefined), { path: ['tool'] })
export type SchedulePreviewInput = z.input<typeof SchedulePreviewInput>

export const LimitName = z.enum(['run', 'month', 'total', 'balance'])
export type LimitName = z.infer<typeof LimitName>
export const SchedulePreview = z.strictObject({
  // Null: saving needs none, because it is free or costs no more than agreed before, or it is not
  // possible like this (problems).
  previewId: z.uuid().nullable(),
  expiresAt: instant.nullable(),
  scheduleId: ScheduleId.nullable(),
  tool: ScheduleTool,
  name: z.string(),
  scope: ScheduleScope.nullable(),
  rhythm: ScheduleRhythm.nullable(),
  frequency: ScheduleFrequency,
  // What nobody named and the server chose.
  chosen: z.array(z.enum(['name', 'scope', 'rhythm', 'end', 'perRun', 'perMonth', 'total', 'alerts'])),
  next: z.array(instant).max(4),
  // Until the end. Null without one.
  runs: count.nullable(),
  currency: z.literal('EUR'),
  // supplier: the installation has an account of its own there and pays its invoice directly.
  paidFrom: Payer.nullable(),
  payer: z.string().nullable(),
  availableCents: Cents.nullable(),
  expected: z.strictObject({
    perRunCents: Cents,
    // What is left of this month.
    thisMonthCents: Cents,
    runsThisMonth: count,
    items: count,
    reusedItems: count,
    lines: z.array(RunLine).optional(),
    linkLists: z
      .array(
        z.strictObject({
          list: z.enum(['referrers', 'lostLinks']),
          rows: z.int().positive(),
          maximumCents: Cents,
        }),
      )
      .optional(),
    priceVersion: z.int().positive().nullable(),
  }),
  limits: ScheduleLimits,
  // The limit that stops it first.
  tightest: LimitName.nullable(),
  // Scheduled crawls are free within a quota per month.
  quota: z
    .strictObject({
      siteUsed: count,
      sitePlanned: count,
      siteLimit: count,
      accountUsed: count,
      accountPlanned: count,
      accountLimit: count,
      exceeded: z.boolean(),
      conflict: z
        .strictObject({
          scope: z.enum(['site', 'account']),
          runs: count,
          limit: count,
        })
        .optional(),
    })
    .nullable(),
  // balance and quota only warn: it can be saved, but runs would be blocked.
  problems: z.array(z.enum(['no_price', 'nothing_to_measure', 'below_expected', 'balance', 'quota'])),
  // Running schedules that measure the same keywords on the same days, and how many of them.
  alsoMeasured: z.array(z.strictObject({ name: z.string(), items: count })).optional(),
})
export type SchedulePreview = z.infer<typeof SchedulePreview>

export const SaveSchedule = z.union([
  // Exactly what the preview showed.
  z.strictObject({ previewId: z.uuid() }),
  z.strictObject({ tool: FreeTool, ...changes }),
  // Smaller, cheaper or renamed. Anything that can cost more needs a preview.
  z.strictObject({
    scheduleId: ScheduleId,
    version: Revision,
    ...changes,
    limits: limits.optional(),
  }),
])
export type SaveSchedule = z.input<typeof SaveSchedule>

export const ScheduleAction = z.enum(['pause', 'resume', 'run', 'delete'])
export type ScheduleAction = z.infer<typeof ScheduleAction>
export const BulkSchedules = z.strictObject({
  action: ScheduleAction,
  ids: z.array(ScheduleId).min(1).max(100),
})
export type BulkSchedules = z.infer<typeof BulkSchedules>
export const BulkSchedulesResult = z.strictObject({
  done: z.array(ScheduleId),
  started: z.array(AutomationRunRecord),
  failed: z.array(z.strictObject({ id: ScheduleId, error: z.string() })),
})
export type BulkSchedulesResult = z.infer<typeof BulkSchedulesResult>

export const ScheduleRunQuery = z.strictObject({
  scheduleId: ScheduleId,
  statuses: z.array(AutomationRunStatus).min(1).max(7).optional(),
  limit: z.int().min(1).max(200).default(50),
  cursor: z
    .string()
    .regex(/^\d{1,15}\.[0-9a-f-]{36}$/)
    .optional(),
})
export type ScheduleRunQuery = z.input<typeof ScheduleRunQuery>
export const ScheduleRunPage = z.strictObject({
  items: z.array(AutomationRunRecord),
  nextCursor: z.string().nullable(),
})
export type ScheduleRunPage = z.infer<typeof ScheduleRunPage>

export const SaveAlert = z.strictObject({
  scheduleId: ScheduleId,
  // Without one a new alert is added.
  alertId: NotificationRuleId.optional(),
  alert: AlertInput,
})
export type SaveAlert = z.input<typeof SaveAlert>

// What is not watched yet, in the order it helps, with what it costs together.
export const ScheduleAdvice = z.strictObject({
  items: z.array(
    z.strictObject({
      tool: NewTool,
      rhythm: ScheduleRhythm,
      items: count,
      perRunCents: Cents,
      // Without a second measurement, which is only held back.
      expectedRunCents: Cents.optional(),
      // The most a full month can cost.
      perMonthCents: Cents,
      totalCents: Cents.nullable(),
      withinBudget: z.boolean(),
    }),
  ),
  // Not watched either, but this installation has no source for them.
  unpriced: z.array(NewTool),
  perMonthCents: Cents,
  withinBudgetCents: Cents,
  budgetCents: Cents.nullable(),
})
export type ScheduleAdvice = z.infer<typeof ScheduleAdvice>

export const Month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/)
const amounts = {
  schedules: count,
  spentCents: Cents,
  // Dates still to come this month at the expected price.
  plannedCents: Cents,
  // Together of all schedules. Null as soon as one of them has none.
  limitCents: Cents.nullable(),
  freeCents: Cents.nullable(),
}
export const ScheduleBudget = z.strictObject({
  month: Month,
  items: z.array(
    z.strictObject({ workspaceId: WorkspaceId, domain: z.string(), tool: ScheduleTool, ...amounts }),
  ),
  total: z.strictObject(amounts),
  // Scheduled crawls are free within these numbers per month.
  crawls: z.strictObject({ used: count, planned: count, limit: count, perSite: count }),
})
export type ScheduleBudget = z.infer<typeof ScheduleBudget>
