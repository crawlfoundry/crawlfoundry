import { z } from 'zod'
import { PurchaseKind } from './runs.ts'
import { Identity, WorkspaceId, OrganizationId, OperationId, PackageId } from './access.ts'
import { Activity, activityKinds } from './organization.ts'
import { AgentId, AgentName, AgentType } from './agent-configuration.ts'
import { OperationState } from './audit.ts'
import { Rule } from './audit-rules.ts'
import { Timezone } from './automation.ts'
import { CheckKind } from './domain-checks.ts'
import { DataSource } from './evidence.ts'
import { Measurement, OrderState } from './keyword-orders.ts'
import { OrderConnection, OrderCounts, OrderStatus } from './orders.ts'
import { ReportPeriod, reportDays } from './periods.ts'
import { WebsiteDomain } from './settings.ts'

export const ActivityFilter = z.enum(['all', 'organization', 'audit', 'work', 'keywords'])
export type ActivityFilter = z.infer<typeof ActivityFilter>
const SiteEvent = Activity.pick({ at: true, id: true }).extend({
  workspaceId: WorkspaceId,
  actor: Identity.shape.name.nullable(),
})
const Row = z.discriminatedUnion('kind', [
  Activity.extend({ kind: z.literal('organization'), workspaceId: WorkspaceId.nullable() }),
  SiteEvent.extend({
    kind: z.literal('audit'),
    id: OperationId,
    state: OperationState,
    recheck: z.boolean(),
  }),
  SiteEvent.extend({ kind: z.literal('task'), id: PackageId }),
  SiteEvent.extend({
    kind: z.literal('decision'),
    id: PackageId,
    decision: z.enum(['applied', 'declined']),
  }),
  SiteEvent.extend({
    kind: z.literal('keywords'),
    measurement: Measurement,
    state: OrderState,
    simulated: z.boolean(),
  }),
])
export type ActivityRow = z.infer<typeof Row>
export const TimelineCursor = Activity.pick({ at: true, id: true }).extend({
  workspaceId: WorkspaceId.nullable(),
  kind: z.enum(['organization', 'audit', 'task', 'decision', 'keywords']),
})
export type TimelineCursor = z.infer<typeof TimelineCursor>
const Term = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((v) => v.isWellFormed() && !/[\p{Cc}]/u.test(v))
export const TimelineRequest = z.strictObject({
  category: ActivityFilter,
  workspaceId: WorkspaceId.optional(),
  term: Term.optional(),
  before: TimelineCursor.optional(),
})
export type TimelineRequest = z.infer<typeof TimelineRequest>
export const Timeline = z.strictObject({
  organizationId: OrganizationId,
  rows: z.array(Row).max(40),
  total: z.int().nonnegative(),
  more: z.boolean(),
})
export type Timeline = z.infer<typeof Timeline>

// The page "Activity" by whole days. Every day is a calendar day in the time
// zone of the reader, today included. Rows stay raw, the page adds the words.
const count = z.int().nonnegative()
const day = z.iso.date()
const personName = Identity.shape.name.nullable()

// Who or what started it, only as stored. A schedule or a connection belongs to
// a person, which is not the same as that person doing it. Unknown names are null.
export const Trigger = z.discriminatedUnion('by', [
  z.strictObject({ by: z.literal('person'), name: personName }),
  z.strictObject({
    by: z.literal('agent'),
    agentId: AgentId,
    type: AgentType,
    name: AgentName.nullable(),
  }),
  OrderConnection.pick({ client: true, kind: true }).extend({
    by: z.literal('connection'),
    name: personName,
  }),
  z.strictObject({ by: z.literal('schedule'), name: personName }),
])
export type Trigger = z.infer<typeof Trigger>
// Opaque, only ever taken from ActivityOverview.triggers.
const TriggerKey = z.string().regex(/^[a-z]+(?::[A-Za-z0-9._-]{1,200})?$/)

export const ActivityGroup = z.enum(['changes', 'tasks', 'jobs'])
export type ActivityGroup = z.infer<typeof ActivityGroup>
export const activityPeriods = [14, 30, 60] as const
export const activityDaysPerPage = 10
// Rows per list of one day. "full" is for the CSV.
export const activityRows = { page: 50, full: 500 } as const

const ActivityScope = z.strictObject({
  zone: Timezone,
  // Days back from today as on the page, or exact days of up to 16 months.
  period: z.union([z.literal(activityPeriods), ReportPeriod]),
  workspaceId: WorkspaceId.optional(),
  by: TriggerKey.optional(),
  term: Term.optional(),
})
export const ActivityOverviewRequest = ActivityScope
export type ActivityOverviewRequest = z.infer<typeof ActivityOverviewRequest>

// Checks of any domain are purchases of the organization. They, keyword research and local
// rankings are not in the list of jobs, each has a page of its own.
export const ActivityJobKind = z.enum([...PurchaseKind.options, 'domainCheck', 'discovery', 'area'])
export type ActivityJobKind = z.infer<typeof ActivityJobKind>

const TaskEvent = z.enum(['created', 'applied', 'declined'])
export const ActivityOverview = z
  .strictObject({
    organizationId: OrganizationId,
    // The first day with any entry, without filters. Null: nothing happened yet.
    first: day.nullable(),
    // Every day of the period, oldest first, empty days included.
    days: z
      .array(z.strictObject({ date: day, changes: count, tasks: count, states: OrderCounts }))
      .max(reportDays),
    // The same entries once more by kind, for the notes next to the sums.
    actions: z.partialRecord(z.enum(activityKinds), count),
    tasks: z.record(TaskEvent, count),
    kinds: z.partialRecord(ActivityJobKind, count),
    // Choices of the filter "By" in this period, not narrowed by that filter.
    triggers: z.array(z.strictObject({ key: TriggerKey, trigger: Trigger })).max(200),
  })
  .refine(
    ({ days, actions, tasks, kinds }) =>
      days.every((item, i) => !i || days[i - 1]!.date < item.date) &&
      add(days.map((item) => item.changes)) === add(Object.values(actions)) &&
      add(days.map((item) => item.tasks)) === add(Object.values(tasks)) &&
      add(days.flatMap((item) => Object.values(item.states))) === add(Object.values(kinds)),
  )
export type ActivityOverview = z.infer<typeof ActivityOverview>

export const ActivityDaysRequest = ActivityScope.extend({
  group: ActivityGroup.optional(),
  // One bar of the chart. Otherwise whole days before this date.
  day: day.optional(),
  before: day.optional(),
  full: z.literal(true).optional(),
}).refine((value) => !value.day || !value.before)
export type ActivityDaysRequest = z.infer<typeof ActivityDaysRequest>

export const ActivityChange = Activity.omit({ actor: true }).extend({
  workspaceId: WorkspaceId.nullable(),
  trigger: Trigger,
  // Only for a connected program: what it did. Null: this version no longer knows it.
  title: z.strictObject({ de: z.string().max(120), en: z.string().max(120) }).nullish(),
})
export type ActivityChange = z.infer<typeof ActivityChange>
// What the page needs to name a task. Expired evidence names no page, query or link.
export const TaskSubject = z.discriminatedUnion('from', [
  z.strictObject({ from: z.literal('audit'), rule: Rule, path: z.string().max(8192).nullable() }),
  z.strictObject({
    from: z.literal('search'),
    criterion: z.enum(['clicks', 'position']),
    detail: z.string().max(8192).nullable(),
  }),
  z.strictObject({
    from: z.literal('data'),
    source: DataSource,
    detail: z.string().max(8192).nullable(),
  }),
  z.strictObject({ from: z.literal('agent'), title: z.string().min(1).max(500) }),
])
export type TaskSubject = z.infer<typeof TaskSubject>
export const ActivityTask = z.strictObject({
  id: PackageId,
  workspaceId: WorkspaceId,
  at: Activity.shape.at,
  event: TaskEvent,
  subject: TaskSubject.nullable(),
  trigger: Trigger,
})
export type ActivityTask = z.infer<typeof ActivityTask>
// The purchase of a check and its end. Number and domain are null when the check is gone
// or not for this person. The amount is null while it runs, both are null for a played
// supplier account.
export const ActivityCheck = z.strictObject({
  kind: CheckKind,
  number: z.int().positive().nullable(),
  domain: WebsiteDomain.nullable(),
  endedAt: Activity.shape.at.nullable(),
  maximumCents: count.nullable(),
  cents: count.nullable(),
})
export type ActivityCheck = z.infer<typeof ActivityCheck>
export const ActivityJob = z.strictObject({
  id: OperationId,
  // Null only for a check without a website.
  workspaceId: WorkspaceId.nullable(),
  at: Activity.shape.at,
  status: OrderStatus,
  trigger: Trigger,
  // Only audits: the number in the address of the run, and whether it rechecks a task.
  number: z.int().positive().optional(),
  recheck: z.boolean().optional(),
  // Only AI queries.
  model: z.string().max(100).optional(),
  // Only checks of any domain.
  check: ActivityCheck.optional(),
  // Only search volume of a town.
  volume: z
    .strictObject({
      place: z.string().min(1).max(200),
      keywords: count,
      delivered: count,
      endedAt: Activity.shape.at.nullable(),
      maximumCents: count,
      cents: count.nullable(),
    })
    .optional(),
})
export type ActivityJob = z.infer<typeof ActivityJob>
// All jobs of one kind on one day. Sums, times and websites cover every job,
// rows only the newest ones.
export const ActivityJobs = z
  .strictObject({
    kind: ActivityJobKind,
    count: z.int().positive(),
    states: OrderCounts,
    from: Activity.shape.at,
    to: Activity.shape.at,
    // Zero: only purchases of the organization without a website.
    sites: count,
    triggers: z.int().positive(),
    rows: z.array(ActivityJob).min(1).max(activityRows.full),
  })
  .refine(
    (value) => value.rows.length <= value.count && add(Object.values(value.states)) === value.count,
  )
export type ActivityJobs = z.infer<typeof ActivityJobs>
export const ActivityDay = z
  .strictObject({
    date: day,
    // Every entry of the day. More than the rows: the page says how many are missing.
    changeCount: count,
    taskCount: count,
    changes: z.array(ActivityChange).max(activityRows.full),
    tasks: z.array(ActivityTask).max(activityRows.full),
    jobs: z.array(ActivityJobs).max(ActivityJobKind.options.length),
  })
  .refine(
    (value) =>
      value.changes.length <= value.changeCount &&
      value.tasks.length <= value.taskCount &&
      value.changeCount + value.taskCount + value.jobs.length > 0,
  )
export type ActivityDay = z.infer<typeof ActivityDay>
export const ActivityDays = z
  .strictObject({
    organizationId: OrganizationId,
    // Newest first, only days with entries. Counts cover the whole day.
    days: z.array(ActivityDay).max(activityDaysPerPage),
    // Days with entries that are still to load. Continue with before = last date.
    remaining: count,
  })
  .refine(({ days }) => days.every((item, i) => !i || days[i - 1]!.date > item.date))
export type ActivityDays = z.infer<typeof ActivityDays>
function add(values: readonly number[]) {
  return values.reduce((sum, value) => sum + value, 0)
}
