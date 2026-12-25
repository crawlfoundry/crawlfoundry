import { z } from 'zod'
import { Cents, OperationId, OrganizationId, WorkspaceId } from './access.ts'
import { OrderId, QuoteLine, RankDepth } from './keyword-orders.ts'
import { promptLimit, runProviderLimit, VisibilityConsent, VisibilityProvider } from './visibility.ts'

export const DomainName = z.string().trim().min(1).max(255)
export const UserId = z.string().trim().min(1).max(128)

export const ScheduleId = z.uuid()
export type ScheduleId = z.infer<typeof ScheduleId>

export const AutomationRunId = z.uuid()
export type AutomationRunId = z.infer<typeof AutomationRunId>

export const NotificationRuleId = z.uuid()
export type NotificationRuleId = z.infer<typeof NotificationRuleId>

export const NotificationId = z.uuid()
export type NotificationId = z.infer<typeof NotificationId>

export const AutomationToolKind = z.enum([
  'audit',
  'tracking',
  'visibility',
  'market',
  'links',
  'competitors',
  'reports',
  'index',
])
export type AutomationToolKind = z.infer<typeof AutomationToolKind>

export const ScheduleFrequency = z.enum(['once', 'daily', 'weekly', 'monthly'])
export type ScheduleFrequency = z.infer<typeof ScheduleFrequency>

export const WeekdayNumber = z.int().min(1).max(7)
export type WeekdayNumber = z.infer<typeof WeekdayNumber>

export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
export type IsoDate = z.infer<typeof IsoDate>

export const TimeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
export type TimeOfDay = z.infer<typeof TimeOfDay>

export function validTimezone(value: string) {
  if (!value || value.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

export const Timezone = z.string().trim().min(1).max(64).refine(validTimezone, 'Invalid timezone')
export type Timezone = z.infer<typeof Timezone>

export const ScheduleRhythm = z
  .strictObject({
    frequency: ScheduleFrequency,
    weekdays: z
      .array(WeekdayNumber)
      .max(7)
      .refine((days) => new Set(days).size === days.length)
      .optional(),
    monthDay: z.int().min(1).max(31).nullable().optional(),
    timeOfDay: TimeOfDay,
    timezone: Timezone,
    startDate: IsoDate,
    // Optional last day with a run, in the schedule's time zone ("Ends on").
    endDate: IsoDate.nullable().optional(),
  })
  .refine((value) => {
    if (value.endDate && value.endDate < value.startDate) return false
    if (value.frequency === 'weekly' && value.weekdays !== undefined && value.weekdays.length === 0)
      return false
    return true
  })
export type ScheduleRhythm = z.infer<typeof ScheduleRhythm>

export const ScheduleState = z.enum(['active', 'paused'])
export type ScheduleState = z.infer<typeof ScheduleState>

// What a member sees. A schedule past its end date reads as ended, whatever it stores.
// A new end date, or none, makes it run again.
export const ScheduleStatus = z.enum(['active', 'paused', 'ended'])
export type ScheduleStatus = z.infer<typeof ScheduleStatus>

export const AuditScopeConfig = z.strictObject({
  kind: z.literal('audit'),
  mode: z.enum(['standard', 'render', 'sitemap', 'list', 'sample']).default('standard'),
  // Same page limit as the "New crawl" button.
  maxPages: z.int().min(1).max(5000).default(5000),
  sitemap: z.boolean().optional(),
  render: z.boolean().optional(),
  assets: z.boolean().optional(),
  include: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  exclude: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  urls: z.array(z.string().trim().min(1).max(500)).max(200).optional(),
})
export type AuditScopeConfig = z.infer<typeof AuditScopeConfig>

export const TrackingScopeConfig = z.strictObject({
  kind: z.literal('tracking'),
  depth: RankDepth.default(10),
  filter: z.enum(['all', 'starred', 'tag', 'selected']).default('all'),
  tag: z.string().trim().max(80).optional(),
  keywordIds: z.array(z.uuid()).max(2000).optional(),
  fresh: z.boolean().optional(),
  // Protection against shortened result lists. A schedule confirmed without it
  // keeps its price and its terms until someone confirms the new costs.
  protect: z.literal(true).optional(),
  device: z.enum(['all', 'desktop', 'mobile']).optional(),
  market: z.string().trim().max(8).optional(),
})
export type TrackingScopeConfig = z.infer<typeof TrackingScopeConfig>

export const GenericToolScopeConfig = z.strictObject({
  kind: z.enum(['market', 'links', 'competitors', 'reports']),
  label: z.string().trim().max(120).optional(),
  domain: z.string().trim().max(255).optional(),
  market: z.string().trim().max(8).optional(),
  reportId: z.uuid().optional(),
  reportType: z.string().trim().max(64).optional(),
})
export type GenericToolScopeConfig = z.infer<typeof GenericToolScopeConfig>

// The one AI schedule of a website. tracked: every tracked question, new ones join while the confirmed
// limit covers them. selected: only promptIds. agreed is written by the server, whatever a client sends.
export const VisibilityScopeConfig = z
  .strictObject({
    kind: z.literal('visibility'),
    prompts: z.enum(['tracked', 'selected']),
    promptIds: z.array(z.uuid()).min(1).max(promptLimit).optional(),
    providers: z
      .array(VisibilityProvider)
      .min(1)
      .max(runProviderLimit)
      .refine((list) => new Set(list).size === list.length),
    agreed: VisibilityConsent.optional(),
  })
  .refine((v) => (v.prompts === 'selected') === (v.promptIds !== undefined))
export type VisibilityScopeConfig = z.infer<typeof VisibilityScopeConfig>

// The Google index watch of the website. It evaluates stored checks and has nothing to choose.
export const IndexScopeConfig = z.strictObject({ kind: z.literal('index') })

export const ScheduleScope = z.discriminatedUnion('kind', [
  AuditScopeConfig,
  TrackingScopeConfig,
  VisibilityScopeConfig,
  IndexScopeConfig,
  GenericToolScopeConfig,
])
export type ScheduleScope = z.infer<typeof ScheduleScope>

export const NotificationEvent = z.enum(['finished', 'failed', 'threshold_reached', 'budget_low'])
export type NotificationEvent = z.infer<typeof NotificationEvent>

export const NotificationChannel = z.enum(['in_app', 'email'])
export type NotificationChannel = z.infer<typeof NotificationChannel>

export const NotificationBundling = z.enum(['immediate', 'daily_08', 'weekly'])
export type NotificationBundling = z.infer<typeof NotificationBundling>

export const NotificationThreshold = z.strictObject({
  metric: z.enum([
    'score_drop',
    'errors_min',
    'rank_drop',
    'visibility_drop',
    'links_lost',
    'index_dropped',
    'budget_below_pct',
  ]),
  value: z.number().finite().min(0).max(1000000),
})
export type NotificationThreshold = z.infer<typeof NotificationThreshold>

// The limits a tool can measure. A new alert adds its metric here, its facts to
// jobs.automation_alert_facts and its comparison to core/src/automation-alerts.ts.
export type MeasuredMetric = Exclude<NotificationThreshold['metric'], 'budget_below_pct'>
export const thresholdMetrics: Partial<Record<AutomationToolKind, readonly MeasuredMetric[]>> = {
  audit: ['errors_min', 'score_drop'],
  tracking: ['rank_drop', 'visibility_drop'],
  links: ['links_lost'],
  index: ['index_dropped'],
}

export const NotificationRuleInput = z.strictObject({
  id: NotificationRuleId.optional(),
  event: NotificationEvent,
  enabled: z.boolean(),
  threshold: NotificationThreshold.nullable().optional(),
  channels: z.array(NotificationChannel).max(2),
  recipients: z.array(UserId).max(50),
  bundling: NotificationBundling,
})
export type NotificationRuleInput = z.infer<typeof NotificationRuleInput>

export const NotificationRule = z.strictObject({
  id: NotificationRuleId,
  scheduleId: ScheduleId,
  workspaceId: WorkspaceId,
  event: NotificationEvent,
  enabled: z.boolean(),
  threshold: NotificationThreshold.nullable(),
  channels: z.array(NotificationChannel),
  recipients: z.array(UserId),
  bundling: NotificationBundling,
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
})
export type NotificationRule = z.infer<typeof NotificationRule>

export const AutomationRunStatus = z.enum([
  'claimed',
  'started',
  'completed',
  'failed',
  'blocked_quota',
  'blocked_budget',
  'skipped',
])
export type AutomationRunStatus = z.infer<typeof AutomationRunStatus>

export const AutomationRunRecord = z.strictObject({
  id: AutomationRunId,
  scheduleId: ScheduleId,
  slotAt: z.int().nonnegative(),
  workspaceId: WorkspaceId,
  status: AutomationRunStatus,
  operationId: OperationId.nullable(),
  keywordOrderId: OrderId.nullable(),
  costCents: Cents.nullable(),
  reason: z.string().nullable(),
  summary: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.int().nonnegative(),
  finishedAt: z.int().nonnegative().nullable(),
  // Position in the schedule's chain of runs, starting at 1.
  runNumber: z.int().positive().optional(),
  // The edition of a scheduled report run. It is an ordinary report document.
  reportDocumentId: z.uuid().nullable().optional(),
  // The member who pressed "Run now". Planned runs have none.
  requestedBy: UserId.nullable().optional(),
  requestedByName: z.string().nullable().optional(),
})
export type AutomationRunRecord = z.infer<typeof AutomationRunRecord>

export const QuotaRef = z.strictObject({
  model: z.literal('site_audit_monthly'),
  siteLimit: z.int().positive(),
  accountLimit: z.int().positive(),
})
export type QuotaRef = z.infer<typeof QuotaRef>

export const AutomationSchedule = z.strictObject({
  id: ScheduleId,
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  domain: DomainName,
  siteLabel: z.string().nullable(),
  toolKind: AutomationToolKind,
  name: z.string().trim().min(1).max(120),
  scope: ScheduleScope,
  rhythm: ScheduleRhythm,
  state: ScheduleStatus,
  // Exclusive end in UTC milliseconds: the start of the day after rhythm.endDate in the
  // schedule's time zone. No run starts at or after it.
  endsAt: z.int().nonnegative().nullable(),
  nextRunAt: z.int().nonnegative().nullable(),
  lastRunAt: z.int().nonnegative().nullable(),
  lastResult: z
    .strictObject({
      runId: AutomationRunId.nullable(),
      status: AutomationRunStatus,
      operationId: OperationId.nullable().optional(),
      keywordOrderId: OrderId.nullable().optional(),
      costCents: Cents.nullable().optional(),
      reason: z.string().nullable().optional(),
      summary: z.record(z.string(), z.unknown()).nullable().optional(),
      finishedAt: z.int().nonnegative().nullable().optional(),
      runNumber: z.int().positive().optional(),
      reportDocumentId: z.uuid().nullable().optional(),
      requestedBy: UserId.nullable().optional(),
      requestedByName: z.string().nullable().optional(),
    })
    .nullable(),
  capPerRunCents: Cents.nullable(),
  capPerMonthCents: Cents.nullable(),
  monthSpentCents: Cents,
  quotaRef: QuotaRef.nullable(),
  estimatedRunCents: Cents,
  runCount: z.int().nonnegative(),
  recentRuns: z.array(AutomationRunRecord).max(15),
  rules: z.array(NotificationRule),
  createdBy: UserId,
  createdByName: z.string().nullable(),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
})
export type AutomationSchedule = z.infer<typeof AutomationSchedule>

export const CreateScheduleInput = z
  .strictObject({
    toolKind: AutomationToolKind,
    name: z.string().trim().min(1).max(120),
    scope: ScheduleScope,
    rhythm: ScheduleRhythm,
    state: ScheduleState.optional(),
    capPerRunCents: Cents.nullable().optional(),
    capPerMonthCents: Cents.nullable().optional(),
    rules: z.array(NotificationRuleInput).max(8).optional(),
  })
  .refine((v) => v.scope.kind === v.toolKind, 'Scope kind must match toolKind')
  .refine(
    (v) =>
      v.capPerRunCents == null || v.capPerMonthCents == null || v.capPerMonthCents >= v.capPerRunCents,
    'Monthly ceiling must cover per-run ceiling',
  )
export type CreateScheduleInput = z.infer<typeof CreateScheduleInput>

export const UpdateScheduleInput = z
  .strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    scope: ScheduleScope.optional(),
    rhythm: ScheduleRhythm.optional(),
    state: ScheduleState.optional(),
    capPerRunCents: Cents.nullable().optional(),
    capPerMonthCents: Cents.nullable().optional(),
    rules: z.array(NotificationRuleInput).max(8).optional(),
  })
  .refine(
    (v) =>
      v.capPerRunCents == null || v.capPerMonthCents == null || v.capPerMonthCents >= v.capPerRunCents,
    'Monthly ceiling must cover per-run ceiling',
  )
export type UpdateScheduleInput = z.infer<typeof UpdateScheduleInput>

export const BulkScheduleCommand = z.strictObject({
  action: z.enum(['pause', 'resume', 'run_now', 'delete']),
  ids: z.array(ScheduleId).min(1).max(100),
})
export type BulkScheduleCommand = z.infer<typeof BulkScheduleCommand>

export const ScheduleSourceKind = z.enum([
  'automation',
  'legacy_area_schedule',
  'legacy_market_series',
  'legacy_report_schedule',
  'legacy_public_https',
  'legacy_visibility_plan',
])
export type ScheduleSourceKind = z.infer<typeof ScheduleSourceKind>

export const UnifiedScheduleRow = z.strictObject({
  id: z.string().min(1),
  source: ScheduleSourceKind,
  isLegacy: z.boolean(),
  workspaceId: WorkspaceId,
  domain: DomainName,
  siteLabel: z.string().nullable(),
  toolKind: AutomationToolKind,
  name: z.string(),
  scopeSummary: z.string(),
  rhythmSummary: z.string(),
  timeOfDay: TimeOfDay.nullable(),
  timezone: z.string().nullable(),
  state: ScheduleStatus,
  nextRunAt: z.int().nonnegative().nullable(),
  lastRunAt: z.int().nonnegative().nullable(),
  lastStatus: z.string().nullable(),
  estimatedRunCents: Cents,
  capPerMonthCents: Cents.nullable(),
  monthSpentCents: Cents,
  runCount: z.int().nonnegative(),
  automationSchedule: AutomationSchedule.nullable(),
})
export type UnifiedScheduleRow = z.infer<typeof UnifiedScheduleRow>

export const ScheduleListResponse = z.strictObject({
  items: z.array(UnifiedScheduleRow),
  siteQuota: z.strictObject({
    siteUsedThisMonth: z.int().nonnegative(),
    sitePlannedThisMonth: z.int().nonnegative(),
    siteLimit: z.int().positive(),
    accountUsedThisMonth: z.int().nonnegative(),
    accountPlannedThisMonth: z.int().nonnegative(),
    accountLimit: z.int().positive(),
  }),
})
export type ScheduleListResponse = z.infer<typeof ScheduleListResponse>

export const CostPreviewRequest = z
  .strictObject({
    toolKind: AutomationToolKind,
    scope: ScheduleScope,
    rhythm: ScheduleRhythm,
    capPerRunCents: Cents.nullable().optional(),
    capPerMonthCents: Cents.nullable().optional(),
    excludeScheduleId: ScheduleId.optional(),
  })
  .refine((v) => v.scope.kind === v.toolKind, 'Scope kind must match toolKind')
export type CostPreviewRequest = z.infer<typeof CostPreviewRequest>

// The items of one ranking run across all of its orders. They add up to its price.
export const RunLine = QuoteLine.extend({ quantity: z.int().positive() })
export type RunLine = z.infer<typeof RunLine>

export const CostPreviewResponse = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('quota'),
    pricePerRunCents: z.literal(0),
    payerName: z.string(),
    siteUsedThisMonth: z.int().nonnegative(),
    sitePlannedThisMonth: z.int().nonnegative(),
    siteLimit: z.int().positive(),
    accountUsedThisMonth: z.int().nonnegative(),
    accountPlannedThisMonth: z.int().nonnegative(),
    accountLimit: z.int().positive(),
    thisScheduleRunsInMonth: z.int().nonnegative(),
    priceValidUntil: z.int().nonnegative(),
    nextDates: z.array(z.int().nonnegative()).max(6),
    exceedsSiteQuota: z.boolean(),
    exceedsAccountQuota: z.boolean(),
  }),
  z.strictObject({
    mode: z.literal('cents'),
    pricePerRunCents: Cents,
    itemCount: z.int().nonnegative(),
    cachedCount: z.int().nonnegative(),
    lines: z.array(RunLine).min(2).max(3).optional(),
    capPerRunCents: Cents.nullable(),
    capPerMonthCents: Cents.nullable(),
    payerName: z.string(),
    // Null for people who may buy but do not see the billing.
    availableCents: Cents.nullable(),
    monthSpentCents: Cents,
    monthPlannedCents: Cents,
    thisScheduleMonthCents: Cents,
    runsInMonth: z.int().nonnegative(),
    priceValidUntil: z.int().nonnegative().nullable(),
    rateVersion: z.int().positive().nullable(),
    nextDates: z.array(z.int().nonnegative()).max(6),
    exceedsRunCap: z.boolean(),
    exceedsMonthCap: z.boolean(),
    exceedsBalance: z.boolean(),
  }),
])
export type CostPreviewResponse = z.infer<typeof CostPreviewResponse>

export const CalendarDayItem = z.strictObject({
  scheduleId: z.string().min(1),
  source: ScheduleSourceKind,
  workspaceId: WorkspaceId,
  domain: DomainName,
  siteLabel: z.string().nullable(),
  toolKind: AutomationToolKind,
  name: z.string(),
  timeOfDay: z.string(),
  slotAt: z.int().nonnegative(),
  status: z.enum(['planned', 'completed', 'failed', 'blocked', 'paused']),
  estimatedCostCents: Cents,
})
export type CalendarDayItem = z.infer<typeof CalendarDayItem>

export const CalendarDay = z.strictObject({
  date: IsoDate,
  timestamp: z.int().nonnegative(),
  weekday: WeekdayNumber,
  totalCostCents: Cents,
  runCount: z.int().nonnegative(),
  blockedCount: z.int().nonnegative(),
  items: z.array(CalendarDayItem),
})
export type CalendarDay = z.infer<typeof CalendarDay>

export const CalendarWeek = z.strictObject({
  isoWeek: z.int().min(1).max(53),
  year: z.int().min(2020).max(2100),
  startDate: IsoDate,
  endDate: IsoDate,
  totalCostCents: Cents,
  runCount: z.int().nonnegative(),
})
export type CalendarWeek = z.infer<typeof CalendarWeek>

export const WebsiteScheduleGroup = z.strictObject({
  workspaceId: WorkspaceId,
  domain: DomainName,
  siteLabel: z.string().nullable(),
  scheduleCount: z.int().nonnegative(),
  activeCount: z.int().nonnegative(),
  monthCostCents: Cents,
  runsInWindow: z.int().nonnegative(),
  schedules: z.array(UnifiedScheduleRow),
})
export type WebsiteScheduleGroup = z.infer<typeof WebsiteScheduleGroup>

export const CalendarResponse = z.strictObject({
  fromDate: IsoDate,
  toDate: IsoDate,
  days: z.array(CalendarDay),
  weeks: z.array(CalendarWeek),
  byWebsite: z.array(WebsiteScheduleGroup),
  schedules: z.array(UnifiedScheduleRow),
  summary: z.strictObject({
    activeCount: z.int().nonnegative(),
    pausedCount: z.int().nonnegative(),
    totalMonthCostCents: Cents,
    totalRunsInWindow: z.int().nonnegative(),
  }),
})
export type CalendarResponse = z.infer<typeof CalendarResponse>

export const NotificationItem = z.strictObject({
  id: NotificationId,
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  domain: DomainName.nullable(),
  scheduleId: ScheduleId,
  scheduleName: z.string(),
  toolKind: AutomationToolKind,
  ruleId: NotificationRuleId.nullable(),
  event: NotificationEvent,
  title: z.string(),
  message: z.string(),
  detail: z.record(z.string(), z.unknown()).nullable(),
  deliveredInApp: z.boolean(),
  deliveredEmail: z.boolean(),
  readAt: z.int().nonnegative().nullable(),
  createdAt: z.int().nonnegative(),
})
export type NotificationItem = z.infer<typeof NotificationItem>

export const NotificationListResponse = z.strictObject({
  items: z.array(NotificationItem),
  unreadCount: z.int().nonnegative(),
})
export type NotificationListResponse = z.infer<typeof NotificationListResponse>

export const AutomationMember = z.strictObject({
  userId: UserId,
  name: z.string(),
  email: z.string(),
  role: z.string(),
})
export type AutomationMember = z.infer<typeof AutomationMember>

export const JobScheduleBackref = z.strictObject({
  jobId: z.uuid(),
  jobKind: z.enum(['audit', 'keyword', 'report', 'market', 'visibility']),
  scheduleId: ScheduleId,
  scheduleName: z.string(),
  toolKind: AutomationToolKind,
  rhythm: ScheduleRhythm,
  state: ScheduleState,
  runNumber: z.int().nonnegative(),
  totalScheduledRuns: z.int().nonnegative(),
  nextRunAt: z.int().nonnegative().nullable(),
  requestedBy: UserId.nullable(),
  requestedByName: z.string().nullable(),
  recentRuns: z.array(
    z.strictObject({
      runId: AutomationRunId,
      slotAt: z.int().nonnegative(),
      status: AutomationRunStatus,
      costCents: Cents.nullable(),
      finishedAt: z.int().nonnegative().nullable(),
      requestedBy: UserId.nullable(),
    }),
  ),
})
export type JobScheduleBackref = z.infer<typeof JobScheduleBackref>

export const BulkActionResult = z.strictObject({
  affected: z.int().nonnegative(),
  started: z.array(AutomationRunRecord),
  failed: z.array(z.strictObject({ id: ScheduleId, reason: z.string() })),
})
export type BulkActionResult = z.infer<typeof BulkActionResult>

// Automation quota of the installation: scheduled Site Audit runs per website and per
// organization and month. Every member reads it. Only the installation operator changes it.
export const AutomationPolicy = z.strictObject({
  siteRuns: z.int().min(1).max(1000),
  accountRuns: z.int().min(1).max(100000),
  version: z.int().nonnegative(),
  canChange: z.boolean(),
})
export type AutomationPolicy = z.infer<typeof AutomationPolicy>

export const AutomationPolicyCommand = z
  .strictObject({
    version: z.int().nonnegative(),
    siteRuns: z.int().min(1).max(1000),
    accountRuns: z.int().min(1).max(100000),
  })
  .refine((value) => value.accountRuns >= value.siteRuns, { path: ['accountRuns'] })
export type AutomationPolicyCommand = z.infer<typeof AutomationPolicyCommand>
