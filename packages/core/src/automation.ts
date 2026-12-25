import { isDeepStrictEqual } from 'node:util'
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
  settings,
  sharedReports,
  modules,
  StorageError,
  visibilityApp,
  visibilityRuns,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, resolveScope, workspaceCommand, workspaceQuery } from './access.ts'
import { measurable } from './automation-alerts.ts'
import { checkLinkSchedule, type MarketLookup } from './automation-links.ts'
import { computeNextRunAt, monthWindowMs, scheduleEndsAt } from './automation-schedule.ts'
import { agreeVisibility, type VisibilityLookup } from './automation-visibility.ts'
import { automationViews, organizationScopes } from './automation-views.ts'
import { moduleCommand } from './modules.ts'
import type { VisibilityService } from './visibility-runs.ts'
import {
  estimateScopeCost,
  defaultRulesForCreator,
  type RateLookup,
  runSlot,
  SecondNotCovered,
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
  index: 'googleSearch',
  market: null,
} as const

async function runWorkspaceCommand<T>(
  tool: AutomationToolKind,
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  exec: (tx: Tx, scope: Scope, queue: Database['queue']) => Promise<T>,
  // A purchase locks its payer before the module check locks the website.
  payer?: (tx: Tx, scope: Scope) => Promise<void>,
) {
  const mod = moduleForTool[tool]
  if (!payer)
    return mod ? moduleCommand(mod, db, actor, site, exec) : workspaceCommand(db, actor, site, exec)
  return workspaceCommand(db, actor, site, async (tx, scope, queue) => {
    await payer(tx, scope)
    if (mod) await modules.lock(tx, scope, mod)
    return exec(tx, scope, queue)
  })
}

// Repeated AI questions belong to the manage level from the first save to the last. The edit level
// may still rename and pause the paid schedules of other tools (SQL repeats this).
async function checkManager(tx: Tx, scope: Scope, tool: AutomationToolKind) {
  if (tool === 'visibility' && !(await settings.preferences(tx, scope)).canManage)
    throw new Fault('forbidden')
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
    if (tool !== 'audit' && tool !== 'reports' && tool !== 'index') throw new Fault('invalid_request')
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
  getMarket: MarketLookup | undefined,
  getVisibility: VisibilityLookup | undefined,
  existing?: AutomationSchedule,
) {
  const target = input.scope ?? existing?.scope
  if (target?.kind !== tool) throw new Fault('invalid_request')
  const timing = scheduleTiming(input, Date.now(), existing)
  checkLimits(input, tool, existing)
  if (!measurable(tool, input.rules)) throw new Fault('invalid_request')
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
  if (tool === 'links')
    await checkLinkSchedule(tx, scope, timing.rhythm, existing?.id ?? null, timing.startMs, timing.endMs)
  // Renaming or pausing keeps the approval from before. Saving the scope agrees to today's prices.
  if (target.kind === 'visibility') {
    const limits = {
      rhythm: timing.rhythm,
      run: input.capPerRunCents ?? existing?.capPerRunCents ?? 0,
      month: input.capPerMonthCents ?? existing?.capPerMonthCents ?? 0,
    }
    if (!input.scope && existing) {
      const { rhythm, capPerRunCents: run, capPerMonthCents: month } = existing
      // Another end date or limit needs a new approval.
      if (!isDeepStrictEqual(limits, { rhythm, run, month })) throw new Fault('invalid_request')
      return { ...timing, estimate: existing.estimatedRunCents, config: undefined, account: null }
    }
    const { config, estimate, account } = await agreeVisibility(
      tx,
      scope,
      target,
      timing.rhythm,
      limits,
      existing?.id ?? null,
      timing.startMs,
      timing.endMs,
      getVisibility,
    )
    return { ...timing, estimate, config, account }
  }
  if (tool === 'index') {
    // Two schedules would report the same pages twice.
    const others = await automation.listSchedules(tx, scope, timing.startMs, timing.endMs)
    if (others.some((other) => other.id !== existing?.id && other.toolKind === 'index'))
      throw new Fault('conflict')
  }
  const rates = tool === 'tracking' ? getRates?.(scope) : undefined
  const stored = existing?.estimatedRunCents ?? 0
  const priced =
    !existing || input.scope || rates || tool === 'links'
      ? (await estimateScopeCost(tx, scope, tool, target, rates, getMarket)).estimatedRunCents
      : stored
  const estimate = tool === 'links' ? priced || stored : priced
  // Without a price nobody could agree to a limit, and the schedule would never run.
  if (tool === 'links' && !estimate && !existing) throw new Fault('unavailable')
  return { ...timing, estimate, config: undefined, account: null }
}

function scheduleCommands(
  db: Database,
  getRates: RateLookup | undefined,
  getMarket: MarketLookup | undefined,
  getVisibility: VisibilityLookup | undefined,
  getSchedule: ReturnType<typeof automationViews>['getSchedule'],
) {
  async function createSchedule(actor: Principal, workspaceId: WorkspaceId, input: CreateScheduleInput) {
    return runWorkspaceCommand(input.toolKind, db, actor, workspaceId, async (tx, scope) => {
      await checkManager(tx, scope, input.toolKind)
      const { nextRunAt, estimate, startMs, endMs, config, account } = await prepareSchedule(
        tx,
        scope,
        input,
        input.toolKind,
        getRates,
        getMarket,
        getVisibility,
      )
      const rules = defaultRulesForCreator(input.rules, scope.actor)
      const saved = config ? { ...input, scope: config } : input
      const schedule = await automation.createSchedule(
        tx,
        scope,
        saved,
        nextRunAt,
        estimate,
        rules,
        startMs,
        endMs,
      )
      // The schedule of the website replaces its single plans in the same moment.
      if (config) {
        await visibilityApp.saveAccount(tx, scope, schedule.id, account)
        await visibilityRuns.retirePlans(tx, scope)
      }
      return schedule
    })
  }

  // Discover the immutable tool first. Read the current schedule again under
  // the module lock so a stale view can never supply limits or target keywords.
  async function scheduleCommand<T>(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    exec: (tx: Tx, scope: Scope, schedule: AutomationSchedule, queue: Database['queue']) => Promise<T>,
    payer?: (tx: Tx, scope: Scope) => Promise<void>,
  ) {
    const { toolKind } = await getSchedule(actor, workspaceId, scheduleId)
    const run = async (tx: Tx, scope: Scope, queue: Database['queue']) => {
      const { startMs, endMs } = monthWindowMs(Date.now())
      const existing = await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)
      if (!existing || existing.toolKind !== toolKind) throw new Fault('not_found')
      await checkManager(tx, scope, toolKind)
      return exec(tx, scope, existing, queue)
    }
    return runWorkspaceCommand(toolKind, db, actor, workspaceId, run, payer)
  }

  // "Run now" may buy, so the payer comes before the website, as in every purchase.
  const purchaseCommand: typeof scheduleCommand = (actor, workspaceId, scheduleId, exec) =>
    scheduleCommand(actor, workspaceId, scheduleId, exec, (tx, scope) =>
      automation.lockPayer(tx, scope, scheduleId),
    )

  async function updateSchedule(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    input: UpdateScheduleInput,
  ) {
    return scheduleCommand(actor, workspaceId, scheduleId, async (tx, scope, existing) => {
      const { state, nextRunAt, estimate, startMs, endMs, config, account } = await prepareSchedule(
        tx,
        scope,
        input,
        existing.toolKind,
        getRates,
        getMarket,
        getVisibility,
        existing,
      )
      const saved = config ? { ...input, scope: config } : input
      const updated = await automation.updateSchedule(
        tx,
        scope,
        scheduleId,
        existing.state === 'ended' ? { ...saved, state } : saved,
        nextRunAt,
        estimate,
        startMs,
        endMs,
      )
      if (!updated) throw new Fault('not_found')
      if (config) await visibilityApp.saveAccount(tx, scope, scheduleId, account)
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
      const existing = await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)
      if (!existing) throw new Fault('not_found')
      await checkManager(tx, scope, existing.toolKind)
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
      const { startMs, endMs } = monthWindowMs(Date.now())
      const existing = await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)
      if (!existing) throw new Fault('not_found')
      await checkManager(tx, scope, existing.toolKind)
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
    const run = (second: boolean) =>
      purchaseCommand(actor, workspaceId, scheduleId, async (tx, scope, existing, queue) => {
        const n = Date.now()
        const claim = await runSlot(tx, queue, existing, n, n, scope, getRates, getMarket, second)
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
    try {
      return await run(true)
    } catch (error) {
      if (!(error instanceof SecondNotCovered)) throw error
      return run(false)
    }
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
        failed.push({
          id,
          reason: err instanceof Fault || err instanceof StorageError ? err.code : 'error',
        })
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
  getMarket?: MarketLookup,
  getVisibility?: VisibilityLookup,
) {
  const views = automationViews(db, getRates, visibilityPrices, getMarket, getVisibility)
  const commands = scheduleCommands(db, getRates, getMarket, getVisibility, views.getSchedule)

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
      const { startMs, endMs } = monthWindowMs(Date.now())
      const schedule = await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)
      if (!schedule) throw new Fault('not_found')
      await checkManager(tx, scope, schedule.toolKind)
      if (!measurable(schedule.toolKind, rules)) throw new Fault('invalid_request')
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
