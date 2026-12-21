import { z } from 'zod'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AutomationMember,
  type AutomationPolicy,
  AutomationPolicyCommand,
  type AutomationRunRecord,
  type AutomationSchedule,
  type AutomationToolKind,
  type BulkActionResult,
  type BulkScheduleCommand,
  type CreateScheduleInput,
  JobScheduleBackref,
  NotificationListResponse,
  type NotificationRule,
  type NotificationRuleInput,
  type ScheduleId,
  type ScheduleRhythm,
  type ScheduleScope,
  type UpdateScheduleInput,
} from '@crawlfoundry/contracts/automation'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  automation,
  bind,
  sharedReports,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, resolveScope, workspaceCommand, workspaceQuery } from './access.ts'
import { computeNextRunAt, monthWindowMs, scheduleEndsAt } from './automation-schedule.ts'
import { automationViews, organizationScopes } from './automation-views.ts'
import { moduleCommand } from './modules.ts'
import type { VisibilityService } from './visibility-runs.ts'
import {
  estimateScopeCost,
  defaultRulesForCreator,
  type RateLookup,
  runSlot,
} from './automation-runs.ts'

export {
  trackingChunks,
  nextDigestDueAt,
  type RateLookup,
  runAutomationPlannerTick,
  enqueueDueAutomationDeliveries,
  processAutomationDelivery,
  reconcileAutomationCompletions,
} from './automation-runs.ts'

export {
  buildCalendarData,
  computeNextRunAt,
  formatRhythmSummary,
  formatScopeSummary,
  monthWindowMs,
  occurrencesInRange,
  scheduleEndsAt,
  upcomingRuns,
} from './automation-schedule.ts'

// A new or moved end date must lie in the future. An unchanged one may lie in the past,
// so an ended schedule can still be renamed (jobs.guard_automation_end repeats this).
function checkEnd(rhythm: ScheduleRhythm, nowMs: number, before?: ScheduleRhythm) {
  const end = scheduleEndsAt(rhythm)
  if (end === null) return
  if (before && before.endDate === rhythm.endDate && before.timezone === rhythm.timezone) return
  if (end <= nowMs) throw new Fault('invalid_request')
}

const moduleForTool = {
  tracking: 'keywords',
  competitors: 'competition',
  links: 'backlinks',
  visibility: 'visibility',
  reports: 'reports',
  audit: null,
  market: null,
} as const

async function runWorkspaceCommand<T>(
  tool: AutomationToolKind,
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  exec: (tx: Tx, scope: Scope, queue: Database['queue']) => Promise<T>,
) {
  const mod = moduleForTool[tool]
  return mod ? moduleCommand(mod, db, actor, site, exec) : workspaceCommand(db, actor, site, exec)
}

async function validateRecipients(tx: Tx, scope: Scope, rules: NotificationRuleInput[] | undefined) {
  if (!rules?.some((r) => r.recipients.length > 0)) return
  const members = new Set((await automation.listMembers(tx, scope)).map((m) => m.userId))
  if (rules.some((r) => r.recipients.some((id) => !members.has(id)))) throw new Fault('invalid_request')
}

// A scheduled report names one report of the website and issues weekly or monthly
// editions. One schedule per report, so two schedules never issue the same slot twice.
async function checkReportSchedule(
  tx: Tx,
  scope: Scope,
  scheduleScope: ScheduleScope,
  rhythm: ScheduleRhythm,
  except: ScheduleId | null,
  monthStart: number,
  monthEnd: number,
) {
  if (scheduleScope.kind !== 'reports') return
  if (!('reportId' in scheduleScope) || !scheduleScope.reportId) throw new Fault('invalid_request')
  if (rhythm.frequency !== 'weekly' && rhythm.frequency !== 'monthly') throw new Fault('invalid_request')
  if (rhythm.frequency === 'weekly' && (rhythm.weekdays?.length ?? 1) !== 1)
    throw new Fault('invalid_request')
  if (rhythm.frequency === 'monthly' && (rhythm.monthDay ?? 1) > 28) throw new Fault('invalid_request')
  const reportId = DocumentId.parse(scheduleScope.reportId)
  if (!(await sharedReports.schedule(tx, scope, reportId))) throw new Fault('not_found')
  const taken = (await automation.listSchedules(tx, scope, monthStart, monthEnd)).some(
    (other) =>
      other.id !== except &&
      other.scope.kind === 'reports' &&
      'reportId' in other.scope &&
      other.scope.reportId === reportId,
  )
  if (taken) throw new Fault('conflict')
}

// Apply a partial edit to the stored limits before checking them. An explicit
// null must never silently inherit a previous authorization.
function checkLimits(
  input: UpdateScheduleInput,
  tool: AutomationToolKind,
  current?: AutomationSchedule,
) {
  const run = input.capPerRunCents === undefined ? current?.capPerRunCents : input.capPerRunCents
  const month = input.capPerMonthCents === undefined ? current?.capPerMonthCents : input.capPerMonthCents
  if (run == null || month == null) {
    if (tool !== 'audit' && tool !== 'reports') throw new Fault('invalid_request')
  } else if (run > month) throw new Fault('invalid_request')
}

function scheduleTiming(input: UpdateScheduleInput, now: number, existing?: AutomationSchedule) {
  const rhythm = input.rhythm ?? existing?.rhythm
  if (!rhythm) throw new Fault('invalid_request')
  checkEnd(rhythm, now, existing?.rhythm)
  // An ended schedule becomes active again only for dates inside the saved range.
  const state = input.state ?? (existing?.state === 'paused' ? 'paused' : 'active')
  const nextRunAt =
    state === 'active' ? computeNextRunAt(rhythm, now, true) : (existing?.nextRunAt ?? null)
  return { rhythm, state, nextRunAt, ...monthWindowMs(now, rhythm.timezone) }
}

async function prepareSchedule(
  tx: Tx,
  scope: Scope,
  input: UpdateScheduleInput,
  tool: AutomationToolKind,
  getRates: RateLookup | undefined,
  existing?: AutomationSchedule,
) {
  const target = input.scope ?? existing?.scope
  if (target?.kind !== tool) throw new Fault('invalid_request')
  const timing = scheduleTiming(input, Date.now(), existing)
  checkLimits(input, tool, existing)
  await validateRecipients(tx, scope, input.rules)
  await checkReportSchedule(
    tx,
    scope,
    target,
    timing.rhythm,
    existing?.id ?? null,
    timing.startMs,
    timing.endMs,
  )
  const rates = tool === 'tracking' ? getRates?.(scope) : undefined
  const estimate =
    !existing || input.scope || rates
      ? (await estimateScopeCost(tx, scope, tool, target, rates)).estimatedRunCents
      : existing.estimatedRunCents
  return { ...timing, estimate }
}

function scheduleCommands(
  db: Database,
  getRates: RateLookup | undefined,
  getSchedule: ReturnType<typeof automationViews>['getSchedule'],
) {
  async function createSchedule(actor: Principal, workspaceId: WorkspaceId, input: CreateScheduleInput) {
    return runWorkspaceCommand(input.toolKind, db, actor, workspaceId, async (tx, scope) => {
      const { nextRunAt, estimate, startMs, endMs } = await prepareSchedule(
        tx,
        scope,
        input,
        input.toolKind,
        getRates,
      )
      const rules = defaultRulesForCreator(input.rules, scope.actor)
      return automation.createSchedule(tx, scope, input, nextRunAt, estimate, rules, startMs, endMs)
    })
  }

  // Discover the immutable tool first. Read the current schedule again under
  // the module lock so a stale view can never supply limits or target keywords.
  async function scheduleCommand<T>(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    exec: (tx: Tx, scope: Scope, schedule: AutomationSchedule, queue: Database['queue']) => Promise<T>,
  ) {
    const { toolKind } = await getSchedule(actor, workspaceId, scheduleId)
    return runWorkspaceCommand(toolKind, db, actor, workspaceId, async (tx, scope, queue) => {
      const { startMs, endMs } = monthWindowMs(Date.now())
      const existing = await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)
      if (!existing || existing.toolKind !== toolKind) throw new Fault('not_found')
      return exec(tx, scope, existing, queue)
    })
  }

  async function updateSchedule(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    input: UpdateScheduleInput,
  ) {
    return scheduleCommand(actor, workspaceId, scheduleId, async (tx, scope, existing) => {
      const { state, nextRunAt, estimate, startMs, endMs } = await prepareSchedule(
        tx,
        scope,
        input,
        existing.toolKind,
        getRates,
        existing,
      )
      const updated = await automation.updateSchedule(
        tx,
        scope,
        scheduleId,
        existing.state === 'ended' ? { ...input, state } : input,
        nextRunAt,
        estimate,
        startMs,
        endMs,
      )
      if (!updated) throw new Fault('not_found')
      return updated
    })
  }

  async function pauseSchedule(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
  ): Promise<AutomationSchedule> {
    return workspaceCommand(db, actor, workspaceId, async (tx, scope) => {
      const { startMs, endMs } = monthWindowMs(Date.now())
      const updated = await automation.setScheduleState(
        tx,
        scope,
        scheduleId,
        'paused',
        null,
        startMs,
        endMs,
      )
      if (!updated) throw new Fault('not_found')
      return updated
    })
  }

  async function resumeSchedule(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
  ): Promise<AutomationSchedule> {
    return scheduleCommand(actor, workspaceId, scheduleId, async (tx, scope, existing) => {
      const n = Date.now()
      const { startMs, endMs } = monthWindowMs(n, existing.rhythm.timezone)
      // An ended schedule needs a new end date or none, set by saving it.
      if (existing.state === 'ended') throw new Fault('conflict')
      const nextRunAt = computeNextRunAt(existing.rhythm, n, true)
      const updated = await automation.setScheduleState(
        tx,
        scope,
        scheduleId,
        'active',
        nextRunAt,
        startMs,
        endMs,
      )
      if (!updated) throw new Fault('not_found')
      return updated
    })
  }

  async function deleteSchedule(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
  ): Promise<{ deleted: true }> {
    return workspaceCommand(db, actor, workspaceId, async (tx, scope) => {
      const ok = await automation.deleteSchedule(tx, scope, scheduleId)
      if (!ok) throw new Fault('not_found')
      return { deleted: true }
    })
  }

  async function runNow(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
  ): Promise<AutomationRunRecord> {
    return scheduleCommand(actor, workspaceId, scheduleId, async (tx, scope, existing, queue) => {
      const n = Date.now()
      const claim = await runSlot(tx, queue, existing, n, n, scope, getRates)
      if (claim.decision === 'deferred') throw new Fault('unavailable')
      if (!('runId' in claim)) throw new Fault('conflict')
      // The order and its receipt must succeed together. Never substitute an
      // estimate or risk reporting a failed command after a committed order.
      await automation.recordRequester(tx, claim.runId)
      const { startMs, endMs } = monthWindowMs(n, existing.rhythm.timezone)
      const updated = await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)
      const receipt = updated?.recentRuns.find((run) => run.id === claim.runId)
      if (!receipt) throw new Fault('conflict')
      return receipt
    })
  }
  return { createSchedule, updateSchedule, pauseSchedule, resumeSchedule, deleteSchedule, runNow }
}

function bulkCommands(db: Database, commands: ReturnType<typeof scheduleCommands>) {
  const change = {
    pause: commands.pauseSchedule,
    resume: commands.resumeSchedule,
    delete: commands.deleteSchedule,
  }

  async function apply(
    actor: Principal,
    cmd: BulkScheduleCommand,
    workspace: (id: ScheduleId) => WorkspaceId | undefined,
  ): Promise<BulkActionResult> {
    const started: AutomationRunRecord[] = []
    const failed: BulkActionResult['failed'] = []
    let affected = 0
    for (const id of new Set(cmd.ids)) {
      try {
        const site = workspace(id)
        if (!site) throw new Fault('not_found')
        if (cmd.action === 'run_now') started.push(await commands.runNow(actor, site, id))
        else await change[cmd.action](actor, site, id)
        affected++
      } catch (err) {
        failed.push({ id, reason: err instanceof Fault ? err.code : 'error' })
      }
    }
    return { affected, started, failed }
  }

  async function bulkWorkspaceAction(
    actor: Principal,
    workspaceId: WorkspaceId,
    cmd: BulkScheduleCommand,
  ) {
    await workspaceCommand(db, actor, workspaceId, () => Promise.resolve())
    return apply(actor, cmd, () => workspaceId)
  }

  async function bulkOrganizationAction(
    actor: Principal,
    organizationId: OrganizationId | undefined,
    cmd: BulkScheduleCommand,
  ) {
    const sites = await db.read(actor, async (tx) => {
      const scopes = await organizationScopes(tx, organizationId)
      if (scopes.length > 0 && scopes.every((s) => !s.writable)) throw new Fault('forbidden')
      const byId = new Map<ScheduleId, WorkspaceId>()
      const { startMs, endMs } = monthWindowMs(Date.now())
      // Only native schedules can be changed. Each command rechecks write access.
      for (const scope of scopes) {
        await bind(tx, scope, 'read')
        const schedules = await automation.listSchedules(tx, scope, startMs, endMs)
        for (const schedule of schedules) byId.set(schedule.id, scope.site)
      }
      return byId
    })
    return apply(actor, cmd, (id) => sites.get(id))
  }
  return { bulkWorkspaceAction, bulkOrganizationAction }
}

export function automationService(
  db: Database,
  getRates?: RateLookup,
  visibilityPrices?: VisibilityService['schedulePrices'],
) {
  const views = automationViews(db, getRates, visibilityPrices)
  const commands = scheduleCommands(db, getRates, views.getSchedule)

  async function listRules(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
  ): Promise<NotificationRule[]> {
    const sched = await views.getSchedule(actor, workspaceId, scheduleId)
    return sched.rules
  }

  async function saveRules(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    rules: NotificationRuleInput[],
  ): Promise<NotificationRule[]> {
    return workspaceCommand(db, actor, workspaceId, async (tx, scope) => {
      await validateRecipients(tx, scope, rules)
      const saved = await automation.saveRules(tx, scope, scheduleId, rules)
      if (!saved) throw new Fault('not_found')
      return saved
    })
  }

  async function listNotifications(
    actor: Principal,
    workspaceId: WorkspaceId,
    includeRead = true,
  ): Promise<NotificationListResponse> {
    return workspaceQuery(db, actor, workspaceId, NotificationListResponse, async (tx, scope) =>
      automation.listNotifications(tx, scope, includeRead),
    )
  }

  async function listOrganizationNotifications(
    actor: Principal,
    organizationId?: OrganizationId,
    includeRead = true,
  ): Promise<NotificationListResponse> {
    return db.read(actor, async (tx) => {
      const scopes = await organizationScopes(tx, organizationId)
      const items: NotificationListResponse['items'] = []
      let unreadCount = 0
      for (const s of scopes) {
        await bind(tx, s, 'read')
        const page = await automation.listNotifications(tx, s, includeRead)
        items.push(...page.items)
        unreadCount += page.unreadCount
      }
      items.sort((a, b) => b.createdAt - a.createdAt)
      return { items: items.slice(0, 100), unreadCount }
    })
  }

  async function markNotificationsRead(
    actor: Principal,
    workspaceId: WorkspaceId,
    ids: string[] = [],
  ): Promise<{ marked: number }> {
    // Every reader marks only their own notifications.
    return db.write(actor, async (tx) => {
      const scope = await resolveScope(tx, workspaceId, 'read')
      return { marked: await automation.markNotificationsRead(tx, scope, ids) }
    })
  }

  async function listMembers(actor: Principal, workspaceId: WorkspaceId): Promise<AutomationMember[]> {
    return workspaceQuery(db, actor, workspaceId, z.array(AutomationMember), async (tx, scope) =>
      automation.listMembers(tx, scope),
    )
  }

  async function jobBackref(
    actor: Principal,
    workspaceId: WorkspaceId,
    jobId: string,
  ): Promise<JobScheduleBackref | null> {
    return workspaceQuery(db, actor, workspaceId, JobScheduleBackref.nullable(), async (tx, scope) =>
      automation.jobBackref(tx, scope, jobId),
    )
  }

  async function jobLinks(actor: Principal, workspaceId: WorkspaceId, jobIds: string[]) {
    return workspaceQuery(
      db,
      actor,
      workspaceId,
      z.array(automation.JobLinkSummary),
      async (tx, scope) => automation.jobLinks(tx, scope, jobIds),
    )
  }

  // The automation quota of the installation. The database checks the operator again.
  async function policy(actor: Principal): Promise<AutomationPolicy> {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    return automation.policy(db, actor)
  }

  async function savePolicy(actor: Principal, raw: unknown): Promise<AutomationPolicy> {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const { issue, policy: current } = await automation.savePolicy(
      db,
      actor,
      AutomationPolicyCommand.parse(raw),
    )
    if (issue !== 'ok') throw new Fault(issue)
    return current
  }

  return {
    ...views,
    ...commands,
    ...bulkCommands(db, commands),
    policy,
    savePolicy,
    listRules,
    saveRules,
    listNotifications,
    listOrganizationNotifications,
    markNotificationsRead,
    listMembers,
    jobBackref,
    jobLinks,
  }
}
