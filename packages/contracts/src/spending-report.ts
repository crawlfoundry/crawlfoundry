import { z } from 'zod'
import { PurchaseKind } from './runs.ts'
import { Cents, OperationId, OrganizationId, WorkspaceId } from './access.ts'
import { Trigger } from './activity.ts'
import { Window } from './analytics.ts'
import { Timezone } from './automation.ts'
import { DecimalAmount, sumUsd } from './order-money.ts'
import { PeriodRequest, ReportPeriod } from './periods.ts'
import { WebsiteDomain } from './settings.ts'

// Spending on the page "Balance". One set of jobs feeds the big figure, the bars,
// both breakdowns and the job list, so they agree to the cent. Two currencies are
// never added: cents left the prepaid balance, usd is what the providers charged.
// Nothing here is estimated. Balance, limits and holds stay in Funds.
export const spendingDays = 30
// Websites beyond this are summed up as one entry "others".
export const spendingSites = 50

const count = z.int().nonnegative()
const time = z.int().positive()
const day = z.iso.date()

export const SpendTool = z.enum([
  ...PurchaseKind.options,
  'discovery',
  'area',
  'agent',
  'chat',
  'connect',
])
export type SpendTool = z.infer<typeof SpendTool>
// running: accepted and not finished. none: finished without any result.
// unclear: the provider never confirmed whether it charged, so usd is null.
export const SpendResult = z.enum(['running', 'delivered', 'partial', 'none', 'cancelled', 'unclear'])
export type SpendResult = z.infer<typeof SpendResult>

export const SpendingRequest = z.strictObject({ zone: Timezone })
export type SpendingRequest = z.infer<typeof SpendingRequest>

const Sum = z.strictObject({
  jobs: count,
  cents: Cents,
  usd: DecimalAmount,
  hidden: z.literal(true).optional(),
})
export type SpendSum = z.infer<typeof Sum>
export const SpendDay = Sum.extend({ date: day })
export type SpendDay = z.infer<typeof SpendDay>
// Only days with jobs, oldest first.
const Part = Sum.extend({ days: z.array(SpendDay).min(1).max(spendingDays) })
const ToolPart = Part.extend({
  // Null: the job belongs to a website this person may not see.
  tool: SpendTool.nullable(),
})
export type ToolPart = z.infer<typeof ToolPart>
const SitePart = Part.extend({
  // none: no website of this organization that this person may see.
  site: z.union([WorkspaceId, z.literal(['none', 'others'])]),
  domain: WebsiteDomain.nullable(),
})
export type SitePart = z.infer<typeof SitePart>

// The course of the month against the monthly limit of the organization. Only
// sent when the stored bookings add up to the counter of the limit exactly.
const Month = z
  .strictObject({
    start: time,
    end: time,
    maximumCents: Cents,
    consumedCents: Cents,
    reservedCents: Cents,
    // Consumed since the start of the month at the end of each day up to today.
    days: z
      .array(z.strictObject({ date: day, cents: Cents }))
      .min(1)
      .max(32),
  })
  .refine(
    ({ start, end, days, consumedCents }) =>
      start < end &&
      ascending(days) &&
      days.every((item, i) => !i || days[i - 1]!.cents <= item.cents) &&
      days.at(-1)?.cents === consumedCents,
  )
export type SpendingMonth = z.infer<typeof Month>

export const SpendingReport = z
  .strictObject({
    organizationId: OrganizationId,
    asOf: time,
    // Which amounts exist here. Neither: the page counts jobs.
    wallet: z.boolean(),
    supplier: z.boolean(),
    eurPerUsd: DecimalAmount.optional(),
    // Every calendar day in the requested time zone, oldest first, today last.
    days: z.array(SpendDay).length(spendingDays),
    totals: Sum.extend({
      results: z.record(SpendResult, count),
      // Charged by a provider without a complete result, and the jobs behind it.
      undeliveredUsd: DecimalAmount,
      undelivered: count,
    }),
    // Largest first.
    tools: z.array(ToolPart).max(SpendTool.options.length + 1),
    sites: z.array(SitePart).max(spendingSites + 2),
    month: Month.nullable(),
  })
  .refine(
    ({ days, totals, tools, sites }) =>
      ascending(days) &&
      [days, tools, sites].every((parts) => equal(parts, totals)) &&
      [...tools, ...sites].every((part) => ascending(part.days) && equal(part.days, part)) &&
      Object.values(totals.results).reduce((sum, n) => sum + n, 0) === totals.jobs,
  )
export type SpendingReport = z.infer<typeof SpendingReport>

export const SpendingSort = z.enum(['tool', 'site', 'time', 'cents', 'usd'])
export type SpendingSort = z.infer<typeof SpendingSort>
export const spendingPageSizes = [10, 25, 50] as const
// Pages of the CSV.
export const spendingExportSize = 500
export const SpendingJobsRequest = SpendingRequest.extend({
  // asOf of the report, so that both cover the same 30 days.
  asOf: time,
  // Other days than the last 30.
  period: ReportPeriod.optional(),
  day: day.optional(),
  tool: z.union([SpendTool, z.literal('none')]).optional(),
  site: z.union([WorkspaceId, z.literal('none')]).optional(),
  result: SpendResult.optional(),
  // Exactly the jobs behind totals.undeliveredUsd.
  undelivered: z.literal(true).optional(),
  sort: SpendingSort,
  descending: z.boolean(),
  page: z.int().positive().max(10000),
  size: z.literal([...spendingPageSizes, spendingExportSize]),
})
export type SpendingJobsRequest = z.infer<typeof SpendingJobsRequest>

export const SpendingJob = z
  .strictObject({
    operationId: OperationId,
    // Both null when this person may not see the website. Size and trigger too.
    tool: SpendTool.nullable(),
    workspaceId: WorkspaceId.nullable(),
    domain: WebsiteDomain.nullable(),
    // The day the job counts for in every sum of this page.
    date: day,
    startedAt: time,
    // When it was settled. Null while it runs.
    endedAt: time.nullable(),
    result: SpendResult,
    size: z.strictObject({ unit: z.enum(['pages', 'keywords', 'rows']), count }).nullable(),
    trigger: Trigger.nullable(),
    // Null: this currency does not apply to the job, or it is not settled yet.
    cents: Cents.nullable(),
    heldCents: Cents.nullable(),
    usd: DecimalAmount.nullable(),
    undeliveredUsd: DecimalAmount.nullable(),
    // At most this much more, for parts without a receipt. In no sum, never called paid.
    openUsd: DecimalAmount.nullable(),
  })
  .refine((job) => (job.workspaceId === null) === (job.domain === null))
  .refine((job) => (job.result === 'running') === (job.endedAt === null))
export type SpendingJob = z.infer<typeof SpendingJob>
export const SpendingJobs = z.strictObject({
  organizationId: OrganizationId,
  // Of the whole selection, not of this page. A partial job costs more than its
  // part without a result, so that part has its own sum.
  total: Sum.extend({ undeliveredUsd: DecimalAmount }),
  rows: z.array(SpendingJob).max(spendingExportSize),
})
export type SpendingJobs = z.infer<typeof SpendingJobs>

// The same jobs over a free period, compared with another one and in parts.
export const SpendingGroup = z.enum(['tool', 'site', 'customer', 'result'])
export const SpendingQuery = PeriodRequest.extend({
  ...SpendingRequest.shape,
  group: SpendingGroup.default('tool'),
  tool: SpendingJobsRequest.shape.tool,
  site: SpendingJobsRequest.shape.site,
  limit: z.int().min(1).max(500).default(100),
})
export type SpendingQuery = z.input<typeof SpendingQuery>
const Total = Sum.extend({ undeliveredUsd: DecimalAmount })
export const SpendingOverview = z.strictObject({
  organizationId: OrganizationId,
  asOf: time,
  total: Total,
  previous: Total.nullable(),
  // Largest first. none: no website or tool this person may see. A part that only the
  // period compared with had stays with zero jobs.
  groups: z.array(
    Sum.extend({
      key: z.union([SpendTool, SpendResult, z.uuid(), z.literal('none')]),
      domain: WebsiteDomain.nullable(),
      previous: Sum.nullable(),
    }),
  ),
  // Parts beyond the limit.
  more: count,
  // Every part of the period, also without jobs. Null without an interval.
  course: z.array(Sum.extend(Window.shape)).nullable(),
})
export type SpendingOverview = z.infer<typeof SpendingOverview>

function ascending(days: readonly { date: string }[]) {
  return days.every((item, i) => !i || days[i - 1]!.date < item.date)
}
function equal(parts: readonly SpendSum[], total: SpendSum) {
  return (
    parts.reduce((sum, part) => sum + part.jobs, 0) === total.jobs &&
    parts.reduce((sum, part) => sum + part.cents, 0) === total.cents &&
    sumUsd(parts.map((part) => part.usd)) === sumUsd([total.usd])
  )
}
