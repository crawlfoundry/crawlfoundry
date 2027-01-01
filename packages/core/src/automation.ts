import { notificationPage } from './automation-texts.ts'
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
  thresholdMetrics,
  type UpdateScheduleInput,
} from '@crawlfoundry/contracts/automation'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  automation,
  bind,
  sharedReports,
  modules,
  StorageError,
  providerSettings,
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
import { checkEven, computeNextRunAt, monthWindowMs, scheduleEndsAt } from './automation-schedule.ts'
import { agreeVisibility, type VisibilityLookup } from './automation-visibility.ts'
import { automationViews, organizationScopes } from './automation-views.ts'
import { keepFileChoice } from './schedule-draft.ts'
import { measurementRefresh } from './providers/provider-model-lists.ts'
import { requireOperator } from './installation.ts'
import { moduleCommand } from './modules.ts'
import type { VisibilityService } from './visibility-runs.ts'
import {
  checkScheduledCrawl,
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

export const moduleForTool = {
  tracking: 'keywords',
  metrics: 'keywords',
  competitors: 'competition',
  links: 'backlinks',
  visibility: 'visibility',
  reports: 'reports',
  audit: null,
  index: 'googleSearch',
  watch: null,
  market: null,
  local: 'keywords',
} as const

export async function runWorkspaceCommand<T>(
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
  if (tool === 'visibility' && !(await automation.manages(tx, scope))) throw new Fault('forbidden')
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
  checkEven(rhythm)
  const reportId = DocumentId.parse(scheduleScope.reportId)
  if (!(await sharedReports.schedule(tx, scope, reportId))) throw new Fault('not_found')
  const taken = (await automation.listSchedules(tx, scope, monthStart, monthEnd)).some(
    (other) =>
      other.id !== except &&
      other.scope.kind === 'reports' &&
      'reportId' in other.scope &&
      other.scope.reportId === reportId,
  )
  if (taken) throw new Fault('conflict', { reason: 'schedule_exists' })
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
    if (tool !== 'audit' && tool !== 'reports' && tool !== 'index' && tool !== 'watch')
      throw new Fault('invalid_request')
  } else if (run > month || (input.capTotalCents ?? run) < run) throw new Fault('invalid_request')
}

// notBefore: the date that is planned already.
function scheduleTiming(
  input: UpdateScheduleInput,
  now: number,
  existing?: AutomationSchedule,
  notBefore = 0,
) {
  const rhythm = input.rhythm ?? existing?.rhythm
  if (!rhythm) throw new Fault('invalid_request')
  checkEnd(rhythm, now, existing?.rhythm)
  // An ended schedule becomes active again only for dates inside the saved range.
  const state = input.state ?? (existing?.state === 'paused' ? 'paused' : 'active')
  const nextRunAt =
    state === 'active'
      ? computeNextRunAt(rhythm, Math.max(now, notBefore), true)
      : (existing?.nextRunAt ?? null)
  return { rhythm, state, nextRunAt, ...monthWindowMs(now, rhythm.timezone) }
}

// Prices are asked outside the transaction, then the run starts again.
class StalePrices extends Error {
  readonly items: Awaited<ReturnType<typeof providerSettings.staleMeasurements>>
  constructor(items: StalePrices['items']) {
    super('stale prices')
    this.items = items
  }
}

export type PriceLookups = {
  getRates?: RateLookup | undefined
  getMarket?: MarketLookup | undefined
  getVisibility?: VisibilityLookup | undefined
}

function checkAlerts(
  tool: AutomationToolKind,
  rules: UpdateScheduleInput['rules'] = [],
  single = false,
) {
  if (measurable(tool, rules)) return
  // schedules_save prepends the default failure alert for a watch.
  const offset = tool === 'watch' && rules[0]?.event === 'failed' ? 1 : 0
  const index = rules.findIndex((rule) => !measurable(tool, [rule])) - offset
  const metrics = thresholdMetrics[tool]
  const allowed = single ? ['finished', 'failed', 'budget_low', ...(metrics ?? [])] : metrics
  throw new Fault('invalid_request', {
    fields: [
      {
        path: single ? 'on' : `alerts.${index}.on`,
        issue: 'invalid_value',
        ...(allowed && { allowed: [...allowed] }),
      },
    ],
  })
}

// The module holds the website lock through the insert or update.
async function checkScheduleScope(
  tx: Tx,
  scope: Scope,
  target: ScheduleScope,
  except: ScheduleId | undefined,
  { startMs, endMs }: Pick<ReturnType<typeof monthWindowMs>, 'startMs' | 'endMs'>,
) {
  if (target.kind !== 'index' && target.kind !== 'metrics') return
  const others = await automation.listSchedules(tx, scope, startMs, endMs)
  if (target.kind === 'index') {
    if (others.some((other) => other.id !== except && other.toolKind === 'index'))
      throw new Fault('conflict', { reason: 'schedule_exists' })
    return
  }
  const taken = others.some(
    (other) =>
      other.id !== except &&
      other.state !== 'ended' &&
      other.scope.kind === 'metrics' &&
      other.scope.market === target.market &&
      other.scope.olderThanDays === target.olderThanDays,
  )
  if (taken) throw new Fault('conflict', { reason: 'already_bought' })
}

// What one run costs. An unchanged scope keeps the stored estimate unless prices are read anew.
async function runEstimate(
  tx: Tx,
  scope: Scope,
  tool: AutomationToolKind,
  target: ScheduleScope,
  { getRates, getMarket }: Pick<PriceLookups, 'getRates' | 'getMarket'>,
  existing: AutomationSchedule | undefined,
  renewed: boolean,
) {
  const rates = tool === 'tracking' || tool === 'metrics' ? getRates?.(scope) : undefined
  const stored = existing?.estimatedRunCents ?? 0
  const priced =
    !existing || renewed || rates || tool === 'links' || tool === 'audit'
      ? (await estimateScopeCost(tx, scope, tool, target, rates, getMarket)).estimatedRunCents
      : stored
  const estimate = tool === 'links' ? priced || stored : priced
  // Without a price nobody could agree to a limit, and the schedule would never run.
  if (tool === 'links' && !estimate && !existing) throw new Fault('not_configured')
  return estimate
}

async function prepareSchedule(
  tx: Tx,
  scope: Scope,
  input: UpdateScheduleInput,
  tool: AutomationToolKind,
  { getRates, getMarket, getVisibility }: PriceLookups,
  existing?: AutomationSchedule,
  notBefore?: number,
) {
  const target = input.scope ?? existing?.scope
  if (target?.kind !== tool) throw new Fault('invalid_request')
  const timing = scheduleTiming(input, Date.now(), existing, notBefore)
  checkLimits(input, tool, existing)
  checkAlerts(tool, input.rules)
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
      if (!isDeepStrictEqual(limits, { rhythm, run, month }) || input.capTotalCents !== undefined)
        throw new Fault('invalid_request')
      return { ...timing, estimate: existing.estimatedRunCents, config: undefined, account: null }
    }
    const { config, estimate, account } = await agreeVisibility(
      tx,
      scope,
      target,
      timing.rhythm,
      { ...limits, total: input.capTotalCents },
      existing?.id ?? null,
      timing.startMs,
      timing.endMs,
      getVisibility,
    )
    return { ...timing, estimate, config, account }
  }
  if (tool === 'index' || timing.state === 'active' || input.scope)
    await checkScheduleScope(tx, scope, target, existing?.id, timing)
  const renewed = input.scope !== undefined
  const estimate = await runEstimate(tx, scope, tool, target, { getRates, getMarket }, existing, renewed)
  return { ...timing, estimate, config: undefined, account: null }
}

// Saving itself, inside a transaction that holds the module. Prices, limits and recipients are checked
// again. renew: a member agreed to these limits now.
export function scheduleChanges(lookups: PriceLookups) {
  async function create(tx: Tx, scope: Scope, input: CreateScheduleInput, confirmed = false) {
    if (input.scope.kind === 'links' && input.scope.lostLinks && !confirmed)
      throw new Fault('invalid_request')
    await checkManager(tx, scope, input.toolKind)
    const { nextRunAt, estimate, startMs, endMs, config, account } = await prepareSchedule(
      tx,
      scope,
      input,
      input.toolKind,
      lookups,
    )
    const schedule = await automation.createSchedule(
      tx,
      scope,
      config ? { ...input, scope: config } : input,
      nextRunAt,
      estimate,
      defaultRulesForCreator(input.rules, scope.actor),
      startMs,
      endMs,
    )
    // The schedule of the website replaces its single plans in the same moment.
    if (config) {
      await visibilityApp.saveAccount(tx, scope, schedule.id, account)
      await visibilityRuns.retirePlans(tx, scope)
    }
    return schedule
  }

  async function update(
    tx: Tx,
    scope: Scope,
    existing: AutomationSchedule,
    input: UpdateScheduleInput,
    { renew = false, notBefore }: { renew?: boolean; notBefore?: number | undefined } = {},
  ) {
    if (
      input.scope?.kind === 'links' &&
      input.scope.lostLinks &&
      !(existing.scope.kind === 'links' && existing.scope.lostLinks) &&
      !renew
    )
      throw new Fault('invalid_request')
    const { state, nextRunAt, estimate, startMs, endMs, config, account } = await prepareSchedule(
      tx,
      scope,
      input,
      existing.toolKind,
      lookups,
      existing,
      notBefore,
    )
    const saved = config ? { ...input, scope: config } : input
    const updated = await automation.updateSchedule(
      tx,
      scope,
      existing.id,
      existing.state === 'ended' ? { ...saved, state } : saved,
      nextRunAt,
      estimate,
      startMs,
      endMs,
      renew,
    )
    if (!updated) throw new Fault('not_found')
    if (config) await visibilityApp.saveAccount(tx, scope, existing.id, account)
    return updated
  }
  // The same checks without saving. A preview promises nothing that would be refused later.
  const check = (
    tx: Tx,
    scope: Scope,
    input: UpdateScheduleInput,
    tool: AutomationToolKind,
    existing?: AutomationSchedule,
  ) => prepareSchedule(tx, scope, input, tool, lookups, existing)
  return { create, update, check }
}

// Takes the row before it is read, so nobody overwrites a change they have not seen.
export async function takeSchedule(tx: Tx, scope: Scope, id: ScheduleId, version?: number) {
  const state = await automation.lockSchedule(tx, scope, id, version)
  if (state === 'conflict') throw new Fault(state, { reason: 'changed_since' })
  if (state !== 'ok') throw new Fault(state)
}

// change: the rules as they are now to the rules as they should be.
export async function changeRules(
  tx: Tx,
  scope: Scope,
  id: ScheduleId,
  change: (rules: NotificationRule[]) => NotificationRuleInput[],
) {
  await takeSchedule(tx, scope, id)
  const { startMs, endMs } = monthWindowMs(Date.now())
  const schedule = await automation.getSchedule(tx, scope, id, startMs, endMs)
  if (!schedule) throw new Fault('not_found')
  await checkManager(tx, scope, schedule.toolKind)
  const rules = change(schedule.rules)
  await validateRecipients(tx, scope, rules)
  checkAlerts(schedule.toolKind, rules, true)
  const saved = await automation.saveRules(tx, scope, id, rules)
  if (!saved) throw new Fault('not_found')
  return saved
}

function scheduleCommands(
  db: Database,
  lookups: PriceLookups,
  getSchedule: ReturnType<typeof automationViews>['getSchedule'],
) {
  const { getRates, getMarket } = lookups
  const changes = scheduleChanges(lookups)

  async function createSchedule(actor: Principal, workspaceId: WorkspaceId, input: CreateScheduleInput) {
    return runWorkspaceCommand(input.toolKind, db, actor, workspaceId, (tx, scope) =>
      changes.create(tx, scope, input),
    )
  }

  // Discover the immutable tool first. Read the current schedule again under
  // the module lock so a stale view can never supply limits or target keywords.
  async function scheduleCommand<T>(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    exec: (tx: Tx, scope: Scope, schedule: AutomationSchedule, queue: Database['queue']) => Promise<T>,
    payer?: (tx: Tx, scope: Scope) => Promise<void>,
    version?: number,
  ) {
    const { toolKind } = await getSchedule(actor, workspaceId, scheduleId)
    const run = async (tx: Tx, scope: Scope, queue: Database['queue']) => {
      if (version !== undefined) await takeSchedule(tx, scope, scheduleId, version)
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
    { version, ...input }: UpdateScheduleInput,
  ) {
    return scheduleCommand(
      actor,
      workspaceId,
      scheduleId,
      (tx, scope, existing) =>
        changes.update(tx, scope, existing, {
          ...input,
          ...(input.scope && { scope: keepFileChoice(input.scope, existing) }),
        }),
      undefined,
      version,
    )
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
      if (existing.state === 'ended') throw new Fault('conflict', { reason: 'ended' })
      if (existing.scope.kind === 'metrics')
        await checkScheduleScope(tx, scope, existing.scope, existing.id, { startMs, endMs })
      await checkScheduledCrawl(tx, scope, existing.scope)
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
    const slot = Date.now()
    type Refreshed = Awaited<ReturnType<ReturnType<typeof measurementRefresh>>>
    const run = (second: boolean, refreshed?: Refreshed) =>
      purchaseCommand(actor, workspaceId, scheduleId, async (tx, scope, existing, queue) => {
        if (refreshed) await refreshed(tx)
        else if (existing.toolKind === 'visibility') {
          const stale = await providerSettings.staleMeasurements(tx, scheduleId, slot)
          if (stale.length) throw new StalePrices(stale)
        }
        const n = Date.now()
        const claim = await runSlot(tx, queue, existing, n, n, scope, getRates, getMarket, second)
        if (claim.decision === 'deferred') throw new Fault('unavailable')
        if (!('runId' in claim)) {
          const still = existing.state === 'ended' ? 'ended' : 'paused'
          throw new Fault('conflict', {
            reason: claim.decision === 'paused' ? still : 'already_running',
          })
        }
        // The order and its receipt must succeed together. Never substitute an
        // estimate or risk reporting a failed command after a committed order.
        await automation.recordRequester(tx, claim.runId)
        const { startMs, endMs } = monthWindowMs(n, existing.rhythm.timezone)
        const updated = await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)
        const receipt = updated?.recentRuns.find((run) => run.id === claim.runId)
        if (!receipt) throw new Fault('conflict')
        return receipt
      })
    const start = async (refreshed?: Refreshed) => {
      try {
        return await run(true, refreshed)
      } catch (error) {
        if (!(error instanceof SecondNotCovered)) throw error
        return run(false, refreshed)
      }
    }
    try {
      return await start()
    } catch (error) {
      if (!(error instanceof StalePrices)) throw error
      return start(await measurementRefresh()(scheduleId, slot, error.items))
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
  const views = automationViews(db, visibilityPrices)
  const commands = scheduleCommands(db, { getRates, getMarket, getVisibility }, views.getSchedule)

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
    return workspaceCommand(db, actor, workspaceId, (tx, scope) =>
      changeRules(tx, scope, scheduleId, () => rules),
    )
  }

  async function listNotifications(
    actor: Principal,
    workspaceId: WorkspaceId,
    includeRead = true,
  ): Promise<NotificationListResponse> {
    return workspaceQuery(db, actor, workspaceId, NotificationListResponse, async (tx, scope) =>
      notificationPage(await automation.listNotifications(tx, scope, includeRead)),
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
        const page = notificationPage(await automation.listNotifications(tx, s, includeRead), true)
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
    await requireOperator(db, actor)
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
