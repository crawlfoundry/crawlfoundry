import { sql } from 'drizzle-orm'
import { schedule as scheduleMail } from './mail.ts'
import { z } from 'zod'
import { Cents, OperationId, OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AutomationMember,
  AutomationPolicy,
  type AutomationPolicyCommand,
  AutomationRunId,
  AutomationRunRecord,
  AutomationSchedule,
  AutomationToolKind,
  JobScheduleBackref,
  NotificationItem,
  NotificationListResponse,
  NotificationRule,
  type NotificationRuleInput,
  ScheduleId,
  ScheduleRhythm,
  type ScheduleState,
  type AuditScopeConfig,
  type MetricsScopeConfig,
  type TrackingScopeConfig,
  UnifiedScheduleRow,
  type CreateScheduleInput,
  type UpdateScheduleInput,
} from '@crawlfoundry/contracts/automation'
import { Accepted, type AuditJobInput } from '@crawlfoundry/contracts/audit'
import { RunStats } from '@crawlfoundry/contracts/audit-stats'
import { unverifiedPageLimit } from '@crawlfoundry/contracts/fetch'
import { Keyword } from '@crawlfoundry/contracts/keywords'
import { KeywordDelivery, type OrderPlan } from '@crawlfoundry/contracts/keyword-orders'
import type { MarketPlan } from '@crawlfoundry/contracts/market-library'
import { Preferences } from '@crawlfoundry/contracts/settings'

import type { Scope } from './access.ts'
import type { Database, Principal, Tx } from './connection.ts'
import * as keywordOrders from './keyword-orders.ts'
import * as marketOrders from './market-orders.ts'
import { automationQueue, enqueue as enqueueAudit } from './queue.ts'
import { enqueueEdition } from './shared-reports.ts'

export const AuditQuotaSnapshot = z.strictObject({
  siteUsedThisMonth: z.int().nonnegative(),
  accountUsedThisMonth: z.int().nonnegative(),
  siteLimit: z.int().positive(),
  accountLimit: z.int().positive(),
  payerName: z.string(),
})
export type AuditQuotaSnapshot = z.infer<typeof AuditQuotaSnapshot>

// Active audit plans of the whole organization (jobs.audit_org_plans). A rhythm that
// no longer parses counts by its next date only.
export const AuditPlan = z.strictObject({
  id: z.string().min(1),
  rhythm: ScheduleRhythm.nullable().catch(null),
  nextRunAt: z.int().nonnegative().nullable(),
})
export type AuditPlan = z.infer<typeof AuditPlan>

export const JobLinkSummary = z.strictObject({
  jobId: z.uuid(),
  scheduleId: ScheduleId,
  scheduleName: z.string(),
  toolKind: AutomationToolKind,
})
export type JobLinkSummary = z.infer<typeof JobLinkSummary>

export const AutomationDelivery = z.strictObject({
  v: z.literal(1),
  scheduleId: ScheduleId,
  slotAt: z.int().nonnegative(),
  toolKind: AutomationToolKind,
  estimatedRunCents: z.int().nonnegative(),
})
export type AutomationDelivery = z.infer<typeof AutomationDelivery>

export const DueSchedule = z.strictObject({
  id: ScheduleId,
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  toolKind: AutomationToolKind,
  name: z.string(),
  scope: AutomationSchedule.shape.scope,
  rhythm: ScheduleRhythm,
  nextRunAt: z.int().nonnegative(),
  capPerRunCents: z.int().nonnegative().nullable(),
  capPerMonthCents: z.int().nonnegative().nullable(),
  estimatedRunCents: z.int().nonnegative(),
})
export type DueSchedule = z.infer<typeof DueSchedule>

const ClaimResult = z.discriminatedUnion('decision', [
  // stale: a planned date that already has a run. The caller moves the schedule on.
  z.strictObject({ decision: z.literal('duplicate'), stale: z.boolean().optional() }),
  z.strictObject({ decision: z.literal('paused') }),
  z.strictObject({ decision: z.literal('skipped'), runId: AutomationRunId, reason: z.string() }),
  z.strictObject({
    decision: z.literal('failed'),
    runId: AutomationRunId,
    reason: z.string(),
    workspaceId: WorkspaceId.optional(),
    organizationId: OrganizationId.optional(),
    scheduleName: z.string().optional(),
  }),
  z.strictObject({
    decision: z.literal('blocked_quota'),
    runId: AutomationRunId,
    reason: z.string(),
    workspaceId: WorkspaceId,
    organizationId: OrganizationId,
    scheduleName: z.string(),
  }),
  z.strictObject({
    decision: z.literal('blocked_budget'),
    runId: AutomationRunId,
    reason: z.string(),
    workspaceId: WorkspaceId,
    organizationId: OrganizationId,
    scheduleName: z.string(),
  }),
  z.strictObject({
    decision: z.literal('admit_audit'),
    runId: AutomationRunId,
    operationId: OperationId,
    workspaceId: WorkspaceId,
    organizationId: OrganizationId,
    scheduleName: z.string(),
    accepted: Accepted,
  }),
  // A website stored by host name. The claim started its crawl in the same transaction.
  z.strictObject({
    decision: z.literal('admit_site_crawl'),
    runId: AutomationRunId,
    operationId: OperationId,
    workspaceId: WorkspaceId,
    organizationId: OrganizationId,
    scheduleName: z.string(),
  }),
  z.strictObject({
    decision: z.literal('admit_links'),
    runId: AutomationRunId,
    workspaceId: WorkspaceId,
    organizationId: OrganizationId,
    scheduleName: z.string(),
    // None when a list of the same day already exists.
    deliveries: z.array(marketOrders.Message).max(2),
  }),
  // The AI answers of the website. The web server sends the questions, so nothing is delivered here.
  z.strictObject({
    decision: z.literal('admit_visibility'),
    runId: AutomationRunId,
    workspaceId: WorkspaceId,
    organizationId: OrganizationId,
    scheduleName: z.string(),
  }),
  // The crawler does not report yet. The date stays due and is tried again.
  z.strictObject({ decision: z.literal('deferred') }),
  z.strictObject({
    decision: z.literal('admit_tracking'),
    runId: AutomationRunId,
    delivery: KeywordDelivery,
    // Every order of the run. A run holds at most 100 keywords per order.
    deliveries: z.array(KeywordDelivery).min(1),
    workspaceId: WorkspaceId,
    organizationId: OrganizationId,
    scheduleName: z.string(),
  }),
  // A scheduled report. The claim created its edition in the same transaction.
  z.strictObject({
    decision: z.literal('admit_report'),
    runId: AutomationRunId,
    delivery: z.uuid(),
    workspaceId: WorkspaceId,
    organizationId: OrganizationId,
    scheduleName: z.string(),
  }),
  // Evaluates stored index checks. The run is already completed and its messages follow.
  z.strictObject({
    decision: z.literal('admit_index'),
    runId: AutomationRunId,
    workspaceId: WorkspaceId,
    organizationId: OrganizationId,
    scheduleName: z.string(),
  }),
  // Looks at stored measurements. Completed at once like the index checks.
  z.strictObject({
    decision: z.literal('admit_watch'),
    runId: AutomationRunId,
    workspaceId: WorkspaceId,
    organizationId: OrganizationId,
    scheduleName: z.string(),
  }),
  z.strictObject({
    decision: z.literal('completed'),
    runId: AutomationRunId,
    workspaceId: WorkspaceId,
    organizationId: OrganizationId,
    scheduleName: z.string(),
    costCents: Cents,
  }),
])
export type ClaimResult = z.infer<typeof ClaimResult>

export const CompletedRunNotificationPayload = z.strictObject({
  runId: AutomationRunId,
  scheduleId: ScheduleId,
  scheduleName: z.string(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  toolKind: AutomationToolKind,
  createdBy: z.string(),
  status: z.enum(['completed', 'failed']),
  costCents: z.int().nonnegative().nullable(),
  reason: z.string().nullable(),
  summary: z.record(z.string(), z.unknown()).nullable(),
  monthSpentCents: z.int().nonnegative(),
  capPerMonthCents: z.int().nonnegative().nullable(),
  availableCents: z.int().nonnegative().nullable(),
  rules: z.array(
    z.strictObject({
      id: z.uuid(),
      event: NotificationItem.shape.event,
      enabled: z.boolean(),
      threshold: NotificationRule.shape.threshold,
      channels: NotificationRule.shape.channels,
      recipients: NotificationRule.shape.recipients,
      bundling: NotificationRule.shape.bundling,
    }),
  ),
})
export type CompletedRunNotificationPayload = z.infer<typeof CompletedRunNotificationPayload>

const Language = z.enum(['de', 'en'])

export const ScheduleNotificationContext = z.strictObject({
  scheduleId: ScheduleId,
  scheduleName: z.string(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  domain: z.string(),
  toolKind: AutomationToolKind,
  createdBy: z.string(),
  rules: CompletedRunNotificationPayload.shape.rules,
  memberEmails: z.record(z.string(), z.string()),
  // Only members who chose a language.
  memberLanguages: z.record(z.string(), Language),
})
export type ScheduleNotificationContext = z.infer<typeof ScheduleNotificationContext>

export const PendingDigestItem = z.strictObject({
  id: z.uuid(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  domain: z.string(),
  recipientUserId: z.string(),
  recipientEmail: z.string(),
  language: Language,
  scheduleId: ScheduleId,
  scheduleName: z.string(),
  toolKind: AutomationToolKind,
  runId: z.uuid().nullable(),
  event: NotificationItem.shape.event,
  title: z.string(),
  message: z.string(),
  createdAt: z.int().nonnegative(),
})
export type PendingDigestItem = z.infer<typeof PendingDigestItem>

export async function listSchedules(
  tx: Tx,
  s: Scope,
  monthStart: number,
  monthEnd: number,
): Promise<AutomationSchedule[]> {
  const result = await tx.execute(
    sql`SELECT jobs.automation_schedules(${s.site},${monthStart},${monthEnd}) AS value`,
  )
  return z.array(AutomationSchedule).parse(result.rows[0]?.value ?? [])
}

export async function getSchedule(
  tx: Tx,
  s: Scope,
  id: ScheduleId,
  monthStart: number,
  monthEnd: number,
): Promise<AutomationSchedule | null> {
  const result = await tx.execute(
    sql`SELECT jobs.automation_schedule_get(${s.site},${id},${monthStart},${monthEnd}) AS value`,
  )
  return AutomationSchedule.nullable().parse(result.rows[0]?.value ?? null)
}

export async function listUnifiedSchedules(
  tx: Tx,
  s: Scope,
  monthStart: number,
  monthEnd: number,
  operatorPrices: Readonly<Record<string, number>> = {},
): Promise<UnifiedScheduleRow[]> {
  const result = await tx.execute(
    sql`SELECT jobs.unified_schedules(${s.site},${monthStart},${monthEnd},${JSON.stringify(operatorPrices)}::jsonb) AS value`,
  )
  return z.array(UnifiedScheduleRow).parse(result.rows[0]?.value ?? [])
}

export async function listRunsInWindow(
  tx: Tx,
  s: Scope,
  fromMs: number,
  toMs: number,
): Promise<AutomationRunRecord[]> {
  const result = await tx.execute(
    sql`SELECT jobs.automation_runs_in_window(${s.site},${fromMs},${toMs}) AS value`,
  )
  return z.array(AutomationRunRecord).parse(result.rows[0]?.value ?? [])
}

export async function auditQuotaSnapshot(
  tx: Tx,
  s: Scope,
  monthStart: number,
  monthEnd: number,
): Promise<AuditQuotaSnapshot> {
  const result = await tx.execute(
    sql`SELECT jobs.audit_quota_snapshot(${s.site},${monthStart},${monthEnd}) AS value`,
  )
  return AuditQuotaSnapshot.parse(result.rows[0]?.value)
}

export async function auditOrgPlans(
  tx: Tx,
  s: Scope,
  monthStart: number,
  monthEnd: number,
): Promise<AuditPlan[]> {
  const result = await tx.execute(
    sql`SELECT jobs.audit_org_plans(${s.site},${monthStart},${monthEnd}) AS value`,
  )
  return z.array(AuditPlan).parse(result.rows[0]?.value ?? [])
}

export async function jobBackref(tx: Tx, s: Scope, jobId: string): Promise<JobScheduleBackref | null> {
  const result = await tx.execute(sql`SELECT jobs.automation_job_backref(${s.site},${jobId}) AS value`)
  return JobScheduleBackref.nullable().parse(result.rows[0]?.value ?? null)
}

export async function jobLinks(tx: Tx, s: Scope, jobIds: string[]): Promise<JobLinkSummary[]> {
  if (jobIds.length === 0) return []
  const result = await tx.execute(
    sql`SELECT jobs.automation_job_links(${s.site},${sql.param(jobIds)}::uuid[]) AS value`,
  )
  return z.array(JobLinkSummary).parse(result.rows[0]?.value ?? [])
}

const notificationPage = NotificationListResponse.extend({
  items: z.array(
    NotificationItem.extend({
      mailStatus: z.enum(['confirmation', 'expired', 'timeout', 'unavailable', 'upgrade']).nullable(),
      mailLanguage: z.enum(['de', 'en']),
    }),
  ),
})

export type NotificationPage = z.infer<typeof notificationPage>
export async function listNotifications(
  tx: Tx,
  s: Scope,
  includeRead: boolean,
): Promise<NotificationPage> {
  const result = await tx.execute(
    sql`SELECT app.automation_notifications(${s.site},${includeRead}) AS value`,
  )
  return notificationPage.parse(result.rows[0]?.value)
}

export async function listMembers(tx: Tx, s: Scope): Promise<AutomationMember[]> {
  const result = await tx.execute(sql`SELECT app.automation_members(${s.site}) AS value`)
  return z.array(AutomationMember).parse(result.rows[0]?.value ?? [])
}

export async function createSchedule(
  tx: Tx,
  s: Scope,
  input: CreateScheduleInput,
  nextRunAt: number | null,
  estimatedCents: number,
  rules: NotificationRuleInput[],
  monthStart: number,
  monthEnd: number,
): Promise<AutomationSchedule> {
  const payload = {
    toolKind: input.toolKind,
    name: input.name,
    scope: input.scope,
    rhythm: input.rhythm,
    state: input.state ?? 'active',
    capPerRunCents: input.capPerRunCents ?? null,
    capPerMonthCents: input.capPerMonthCents ?? null,
    // AI questions keep the total with their approval.
    capTotalCents: input.toolKind === 'visibility' ? null : (input.capTotalCents ?? null),
  }
  const result = await tx.execute(
    sql`SELECT jobs.create_automation_schedule(${s.site},${JSON.stringify(payload)}::jsonb,${nextRunAt},${estimatedCents},${JSON.stringify(rules)}::jsonb,${monthStart},${monthEnd}) AS value`,
  )
  return AutomationSchedule.parse(result.rows[0]?.value)
}

export async function updateSchedule(
  tx: Tx,
  s: Scope,
  id: ScheduleId,
  input: UpdateScheduleInput,
  nextRunAt: number | null,
  estimatedCents: number | null,
  monthStart: number,
  monthEnd: number,
  // Someone agreed to the limits again, so the total starts from now.
  renew = false,
): Promise<AutomationSchedule | null> {
  const payload: Record<string, unknown> = { renew }
  if (input.name !== undefined) payload.name = input.name
  if (input.scope !== undefined) payload.scope = input.scope
  if (input.rhythm !== undefined) payload.rhythm = input.rhythm
  if (input.state !== undefined) payload.state = input.state
  if (input.capPerRunCents !== undefined) payload.capPerRunCents = input.capPerRunCents
  if (input.capPerMonthCents !== undefined) payload.capPerMonthCents = input.capPerMonthCents
  if (input.capTotalCents !== undefined && input.scope?.kind !== 'visibility')
    payload.capTotalCents = input.capTotalCents
  const hasRules = input.rules !== undefined
  const rules = input.rules ?? []
  const result = await tx.execute(
    sql`SELECT jobs.update_automation_schedule(${s.site},${id},${JSON.stringify(payload)}::jsonb,${nextRunAt},${estimatedCents},${hasRules},${JSON.stringify(rules)}::jsonb,${monthStart},${monthEnd}) AS value`,
  )
  return AutomationSchedule.nullable().parse(result.rows[0]?.value ?? null)
}

export async function setScheduleState(
  tx: Tx,
  s: Scope,
  id: ScheduleId,
  state: ScheduleState,
  nextRunAt: number | null,
  monthStart: number,
  monthEnd: number,
): Promise<AutomationSchedule | null> {
  const result = await tx.execute(
    sql`SELECT jobs.set_automation_state(${s.site},${id},${state},${nextRunAt},${monthStart},${monthEnd}) AS value`,
  )
  return AutomationSchedule.nullable().parse(result.rows[0]?.value ?? null)
}

// Without a version the row is only taken. 'conflict': someone changed it since.
export async function lockSchedule(tx: Tx, s: Scope, id: ScheduleId, version: number | undefined) {
  const result = await tx.execute(
    sql`SELECT jobs.lock_automation_schedule(${s.site},${id},${version ?? null}) AS value`,
  )
  return z.enum(['ok', 'conflict', 'not_found']).parse(result.rows[0]?.value)
}

// Its runs stay. 30 days in the trash, then only they are left.
// A person who manages the website, or a connection of such a person.
export async function manages(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT jobs.manages_schedules(${s.site}) AS value`)
  return result.rows[0]?.value === true
}

export async function deleteSchedule(tx: Tx, s: Scope, id: ScheduleId): Promise<boolean> {
  const result = await tx.execute(sql`SELECT jobs.delete_automation_schedule(${s.site},${id}) AS ok`)
  return result.rows[0]?.ok === true
}

export async function saveRules(
  tx: Tx,
  s: Scope,
  id: ScheduleId,
  rules: NotificationRuleInput[],
): Promise<NotificationRule[] | null> {
  const result = await tx.execute(
    sql`SELECT app.save_automation_rules(${s.site},${id},${JSON.stringify(rules)}::jsonb) AS value`,
  )
  const val = result.rows[0]?.value
  if (val === null || val === undefined) return null
  return z.array(NotificationRule).parse(val)
}

export async function markNotificationsRead(tx: Tx, s: Scope, ids: string[]): Promise<number> {
  const result = await tx.execute(
    sql`SELECT app.mark_automation_notifications_read(${s.site},${sql.param(ids)}::uuid[]) AS cnt`,
  )
  return z
    .int()
    .nonnegative()
    .parse(result.rows[0]?.cnt ?? 0)
}

// Before the module lock of "Run now", so a click locks in the order of every purchase.
export async function lockPayer(tx: Tx, s: Scope, scheduleId: ScheduleId) {
  await tx.execute(sql`SELECT jobs.lock_automation_payer(${s.site},${scheduleId})`)
}

// What a run of this ranking schedule may still cost under its own limits. Null
// without limits. The claim checks them again under its lock.
export async function trackingRoom(tx: Tx, scheduleId: ScheduleId, slotAt: number) {
  const result = await tx.execute(
    sql`SELECT jobs.automation_tracking_room(${scheduleId},${slotAt})::float8 AS cents`,
  )
  return z.number().int().nullable().parse(result.rows[0]?.cents)
}

// The sample and laboratory adapters accept only the standard page limit.
export async function auditScheduleIssue(tx: Tx, s: Scope, config: AuditScopeConfig) {
  const result = await tx.execute(sql`
    SELECT CASE
      WHEN octet_length(choice::text)>32768 THEN 'too_big'
      WHEN w.offline AND w.origin IS NOT NULL THEN 'not_supported'
      WHEN NOT w.offline AND (choice-ARRAY['kind','mode','maxPages','assets']<>'{}'::jsonb
        OR choice->>'mode'<>'standard' OR choice->'assets'='true'::jsonb
        OR (choice->>'maxPages')::int>${unverifiedPageLimit}) THEN 'page_limit_only'
    END AS issue
    FROM app.workspace w, (SELECT ${JSON.stringify(config)}::jsonb AS choice) c
    WHERE w.id=${s.site} AND w.organization_id=${s.org} AND w.customer_id=${s.customer}`)
  return z.enum(['too_big', 'not_supported', 'page_limit_only']).nullable().parse(result.rows[0]?.issue)
}

export async function claimAndAdmitSlot(
  tx: Tx,
  queue: Database['queue'],
  scheduleId: ScheduleId,
  slotAt: number,
  // Orders or the validated input to compare with the locked crawl schedule.
  plans: OrderPlan[] | MarketPlan[] | AuditJobInput | null = null,
): Promise<ClaimResult | null> {
  const result = await tx.execute(
    sql`SELECT jobs.claim_automation_slot(${scheduleId},${slotAt},${plans ? JSON.stringify(plans) : null}::jsonb) AS value`,
  )
  const parsed = ClaimResult.nullable().parse(result.rows[0]?.value ?? null)
  if (!parsed) return null
  if (parsed.decision === 'admit_audit') {
    await enqueueAudit(tx, queue, parsed.operationId, false)
  } else if (parsed.decision === 'admit_site_crawl') {
    await enqueueAudit(tx, queue, parsed.operationId, true)
  } else if (parsed.decision === 'admit_tracking') {
    for (const delivery of parsed.deliveries) await keywordOrders.enqueue(tx, queue, delivery)
  } else if (parsed.decision === 'admit_links') {
    for (const delivery of parsed.deliveries)
      await marketOrders.enqueue(
        tx,
        queue,
        { site: delivery.workspaceId, org: delivery.organizationId },
        delivery.id,
      )
  } else if (parsed.decision === 'admit_report') {
    await enqueueEdition(tx, queue, parsed.delivery)
  }
  return parsed
}

// Records the member who pressed "Run now" on the run this transaction just claimed.
export async function recordRequester(tx: Tx, runId: AutomationRunId) {
  await tx.execute(sql`SELECT jobs.set_automation_run_requester(${runId})`)
}

export function policy(db: Database, actor: Principal) {
  return db.read(actor, async (tx) =>
    AutomationPolicy.parse(
      (await tx.execute(sql`SELECT app.automation_policy_view() AS value`)).rows[0]?.value,
    ),
  )
}

export function savePolicy(db: Database, actor: Principal, command: AutomationPolicyCommand) {
  return db.write(actor, async (tx) => {
    const result = await tx.execute(
      sql`SELECT app.save_automation_policy(${command.version},${command.siteRuns},${command.accountRuns}) AS value`,
    )
    const issue = z.enum(['ok', 'conflict', 'invalid_request']).parse(result.rows[0]?.value)
    const current = AutomationPolicy.parse(
      (await tx.execute(sql`SELECT app.automation_policy_view() AS value`)).rows[0]?.value,
    )
    return { issue, policy: current }
  })
}

export async function advanceSchedule(
  tx: Tx,
  scheduleId: ScheduleId,
  nextRunAt: number | null,
  lastRunAt: number | null,
  lastResult: Record<string, unknown> | null,
) {
  await tx.execute(
    sql`SELECT jobs.advance_automation_schedule(${scheduleId},${nextRunAt},${lastRunAt},${lastResult ? JSON.stringify(lastResult) : null}::jsonb)`,
  )
}

// "Run now" records its result and leaves the planned date alone.
export async function noteRun(
  tx: Tx,
  scheduleId: ScheduleId,
  lastRunAt: number,
  lastResult: Record<string, unknown>,
) {
  await tx.execute(
    sql`SELECT jobs.note_automation_run(${scheduleId},${lastRunAt},${JSON.stringify(lastResult)}::jsonb)`,
  )
}

// Marks a missed planned date as a gap and moves the schedule to the latest due date.
export async function missSlot(
  tx: Tx,
  scheduleId: ScheduleId,
  slotAt: number,
  nextRunAt: number,
  missed: number,
) {
  const result = await tx.execute(
    sql`SELECT jobs.miss_automation_slot(${scheduleId},${slotAt},${nextRunAt},${missed}) AS value`,
  )
  return result.rows[0]?.value === true
}

// The schedule of one queued slot, if that slot is still its due date.
export async function dueSlot(db: Database, scheduleId: ScheduleId, slotAt: number, atMs: number) {
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT jobs.due_automation_slot(${scheduleId},${slotAt},${atMs}) AS value`,
    )
    return DueSchedule.nullable().parse(result.rows[0]?.value ?? null)
  })
}

// Closes a due slot that could not start, so the next schedule is not blocked.
export async function failSlot(
  db: Database,
  scheduleId: ScheduleId,
  slotAt: number,
  nextRunAt: number | null,
  reason: string,
) {
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT jobs.fail_automation_slot(${scheduleId},${slotAt},${nextRunAt},${reason}) AS value`,
    )
    return result.rows[0]?.value === true
  })
}

// The website a backlink schedule checks. The customer selects the supplier grant.
const LinkTarget = z.strictObject({
  domain: z.string(),
  market: Preferences.shape.market,
  language: Preferences.shape.language,
  customerId: z.uuid(),
})
export async function linkTarget(tx: Tx, id: ScheduleId) {
  const result = await tx.execute(sql`SELECT jobs.automation_link_target(${id}) AS value`)
  return LinkTarget.nullable().parse(result.rows[0]?.value ?? null)
}

export async function dueSchedules(db: Database, atMs: number, maxCount = 20): Promise<DueSchedule[]> {
  return db.process(async (tx) => {
    const result = await tx.execute(
      sql`SELECT jobs.due_automation_schedules(${atMs},${maxCount}) AS value`,
    )
    return z.array(DueSchedule).parse(result.rows[0]?.value ?? [])
  })
}

export async function enqueueSlotJob(
  db: Database,
  delivery: AutomationDelivery,
): Promise<string | null> {
  const jobKey = `${delivery.scheduleId}:${delivery.slotAt}`
  const msg = AutomationDelivery.parse(delivery)
  const sent = await db.queue.send(automationQueue, msg, { singletonKey: jobKey })
  return sent
}

export async function completeRuns(
  db: Database,
  atMs: number,
): Promise<CompletedRunNotificationPayload[]> {
  return db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT jobs.complete_automation_runs(${atMs}) AS value`)
    return z.array(CompletedRunNotificationPayload).parse(result.rows[0]?.value ?? [])
  })
}

// What was already low after a run, so a warning is given once until it recovers.
export const AlertLow = z.strictObject({
  month: z.string(),
  balance: z.boolean(),
  cap: z.boolean(),
  quota: z.boolean(),
})
export type AlertLow = z.infer<typeof AlertLow>
const place = z.int().min(1).max(100).nullable()
const AuditFacts = z.strictObject({
  ruleVersion: z.int().positive(),
  // The other stored counts are not needed here.
  stats: RunStats.pick({
    assets: true,
    checked: true,
    errors: true,
    affected: true,
    levels: true,
    rules: true,
  }).strip(),
})
// One finished run and the earlier run it may be compared with, read by the worker.
// Pages that left the Google index since the previous run. Null when nothing was checked.
const IndexFacts = z.strictObject({
  since: z.int().nonnegative(),
  until: z.int().nonnegative(),
  checked: z.int().positive(),
  dropped: z.int().nonnegative(),
  // At most three, the ones with the most clicks first. The reason is the state of the page.
  pages: z.array(z.strictObject({ path: z.string(), reason: z.int().min(2).max(12) })).max(3),
})

const LinkChanges = z.array(
  z.strictObject({
    domain: z.string(),
    rank: z.int().nonnegative().nullable(),
    links: z.int().nonnegative(),
    nofollow: z.int().nonnegative().nullable(),
    spam: z.int().nonnegative().nullable(),
  }),
)

export const AlertFacts = z.strictObject({
  runId: AutomationRunId,
  scheduleId: ScheduleId,
  scheduleName: z.string(),
  toolKind: AutomationToolKind,
  status: z.enum(['completed', 'failed']),
  finishedAt: z.int().nonnegative().nullable(),
  // A newer run already reported the present state.
  stale: z.boolean(),
  costCents: z.int().nonnegative().nullable(),
  reason: z.string().nullable(),
  summary: z.record(z.string(), z.unknown()).nullable(),
  audit: AuditFacts.extend({
    before: AuditFacts.extend({ at: z.int().nonnegative() }).nullable(),
  }).nullable(),
  rankings: z
    .strictObject({
      depth: z.int().min(1).max(100),
      keywords: z.array(
        z.strictObject({
          phrase: z.string(),
          now: place,
          before: place,
          at: z.int().nonnegative(),
          // Present when both runs measured every keyword.
          whole: z.strictObject({ before: place, volume: z.int().nonnegative().nullable() }).nullable(),
        }),
      ),
    })
    .nullable(),
  links: z
    .strictObject({
      at: z.int().nonnegative(),
      lost: LinkChanges,
      partial: z.boolean().optional(),
      reported: LinkChanges.optional(),
      gained: LinkChanges.optional(),
    })
    .nullable(),
  index: IndexFacts.nullable(),
  budget: z
    .union([
      z.strictObject({
        spentCents: z.int().nonnegative(),
        capCents: z.int().nonnegative().nullable(),
        availableCents: z.int().nonnegative().nullable(),
      }),
      z.strictObject({
        siteUsed: z.int().nonnegative(),
        siteLimit: z.int().positive(),
        accountUsed: z.int().nonnegative(),
        accountLimit: z.int().positive(),
      }),
    ])
    .nullable(),
  month: z.string(),
  low: AlertLow.nullable(),
  untracked: z.boolean(),
  rules: z.array(
    z.strictObject({
      id: z.uuid(),
      event: NotificationItem.shape.event,
      threshold: NotificationRule.shape.threshold,
    }),
  ),
})
export type AlertFacts = z.infer<typeof AlertFacts>

export async function pendingAlerts(db: Database): Promise<AutomationRunId[]> {
  return db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT jobs.pending_automation_alerts() AS value`)
    return z.array(AutomationRunId).parse(result.rows[0]?.value ?? [])
  })
}

// Locks the run until the messages are written. Null when it was already handled.
export async function alertFacts(tx: Tx, runId: AutomationRunId): Promise<AlertFacts | null> {
  const result = await tx.execute(sql`SELECT jobs.automation_alert_facts(${runId}) AS value`)
  return AlertFacts.nullable().parse(result.rows[0]?.value ?? null)
}

export async function closeAlerts(tx: Tx, runId: AutomationRunId, low: AlertLow | null) {
  await tx.execute(
    sql`SELECT jobs.close_automation_alerts(${runId},${low ? JSON.stringify(low) : null}::jsonb)`,
  )
}

export async function notificationContext(
  tx: Tx,
  scheduleId: ScheduleId,
): Promise<ScheduleNotificationContext | null> {
  const result = await tx.execute(sql`SELECT app.schedule_notification_context(${scheduleId}) AS value`)
  return ScheduleNotificationContext.nullable().parse(result.rows[0]?.value ?? null)
}

export async function recordNotification(
  tx: Tx,
  params: {
    workspaceId: WorkspaceId
    organizationId: OrganizationId
    scheduleId: ScheduleId
    ruleId: string | null
    recipientUserId: string
    event: NotificationItem['event']
    title: string
    message: string
    detail: Record<string, unknown> | null
    deliveredInApp: boolean
    deliveredEmail: boolean
    emailDigestStatus: 'pending' | 'sent' | null
    emailDigestDueAt: number | null
  },
): Promise<string> {
  const result = await tx.execute(
    sql`SELECT app.record_automation_notification(
      ${params.workspaceId},${params.organizationId},${params.scheduleId},${params.ruleId},
      ${params.recipientUserId},${params.event},${params.title},${params.message},
      ${params.detail ? JSON.stringify(params.detail) : null}::jsonb,
      ${params.deliveredInApp},${params.deliveredEmail},${params.emailDigestStatus},${params.emailDigestDueAt}
    ) AS id`,
  )
  return z.uuid().parse(result.rows[0]?.id)
}

export async function enqueueAutomationMail(
  tx: Tx,
  queue: Database['queue'],
  ids: string[],
  m: {
    key: string
    template: 'alert' | 'digest'
    language: 'de' | 'en'
    to: string
    domain: string
  },
) {
  const result = await tx.execute(
    sql`SELECT app.enqueue_member_mail(${sql.param(ids)}::uuid[],${m.key},${m.template},
      ${m.language},${m.to},${m.domain}) AS value`,
  )
  return scheduleMail(tx, queue, result.rows[0]?.value, -1)
}

export async function pendingDigests(db: Database, atMs: number): Promise<PendingDigestItem[]> {
  return db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT app.pending_automation_digests(${atMs}) AS value`)
    return z.array(PendingDigestItem).parse(result.rows[0]?.value ?? [])
  })
}

// The keywords whose bought figures a schedule keeps up to date. due: only those that are too old.
export async function metricKeywords(
  tx: Tx,
  workspaceId: WorkspaceId,
  scope: MetricsScopeConfig,
  due: boolean,
): Promise<Keyword[]> {
  const result = await tx.execute(
    sql`SELECT jobs.automation_metric_keywords(${workspaceId},${JSON.stringify(scope)}::jsonb,${due}) AS value`,
  )
  return z.array(Keyword).parse(result.rows[0]?.value ?? [])
}

// Every keyword the scope names, local ones included. Nothing is cut silently.
export async function loadTrackingKeywordsForSchedule(
  tx: Tx,
  workspaceId: WorkspaceId,
  scope: TrackingScopeConfig,
): Promise<Keyword[]> {
  const result = await tx.execute(
    sql`SELECT jobs.automation_tracking_keywords(${workspaceId},${scope.filter},${scope.tag ?? null},${sql.param(scope.keywordIds ?? [])}::uuid[],${scope.device ?? null},${scope.market ?? null}) AS value`,
  )
  return z.array(Keyword).parse(result.rows[0]?.value ?? [])
}
