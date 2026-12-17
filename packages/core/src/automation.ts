import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Cents, OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AutomationMember,
  type AutomationPolicy,
  AutomationPolicyCommand,
  type AutomationRunRecord,
  AutomationSchedule,
  type AutomationToolKind,
  type BulkActionResult,
  type BulkScheduleCommand,
  CalendarResponse,
  type CostPreviewRequest,
  CostPreviewResponse,
  type CreateScheduleInput,
  JobScheduleBackref,
  type NotificationBundling,
  type NotificationEvent,
  NotificationListResponse,
  type NotificationRule,
  type NotificationRuleInput,
  type ScheduleId,
  ScheduleListResponse,
  type ScheduleRhythm,
  type ScheduleScope,
  type UnifiedScheduleRow,
  type UpdateScheduleInput,
} from '@crawlfoundry/contracts/automation'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { type Keyword, normalize } from '@crawlfoundry/contracts/keywords'
import { OrderId, type RateCard } from '@crawlfoundry/contracts/keyword-orders'
import {
  automation,
  bind,
  listScopes,
  readBalance,
  sharedReports,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, resolveScope, workspaceCommand, workspaceQuery } from './access.ts'
import {
  addDaysYmd,
  buildCalendarData,
  computeNextRunAt,
  monthWindowMs,
  occurrencesInRange,
  toIsoDate,
  upcomingRuns,
  zonedParts,
  zonedWallClockToUtcMs,
} from './automation-schedule.ts'
import { basis, preparePlan } from './keyword-quote.ts'
import { moduleCommand } from './modules.ts'

export {
  buildCalendarData,
  computeNextRunAt,
  formatRhythmSummary,
  formatScopeSummary,
  monthWindowMs,
  occurrencesInRange,
  upcomingRuns,
} from './automation-schedule.ts'

type EstimateOutcome = {
  estimatedRunCents: number
  itemCount: number
  cachedCount: number
  priceValidUntil: number | null
  rateVersion: number | null
}

type ModuleName = 'keywords' | 'competition' | 'backlinks' | 'visibility' | 'reports'

function moduleForTool(tool: AutomationToolKind): ModuleName | null {
  switch (tool) {
    case 'tracking':
      return 'keywords'
    case 'competitors':
      return 'competition'
    case 'links':
      return 'backlinks'
    case 'visibility':
      return 'visibility'
    case 'reports':
      return 'reports'
    case 'audit':
    case 'market':
      return null
  }
}

async function runWorkspaceCommand<T>(
  tool: AutomationToolKind,
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  exec: (tx: Tx, scope: Scope, queue: Database['queue']) => Promise<T>,
) {
  const mod = moduleForTool(tool)
  return mod ? moduleCommand(mod, db, actor, site, exec) : workspaceCommand(db, actor, site, exec)
}

function fallbackPerKeywordCents(depth: 10 | 100): number {
  return depth === 100 ? 6 : 2
}

async function estimateScopeCost(
  tx: Tx,
  scope: Scope,
  toolKind: AutomationToolKind,
  config: ScheduleScope,
  rates: RateCard | undefined,
  nowMs: number,
): Promise<EstimateOutcome> {
  if (toolKind === 'audit' || toolKind === 'reports') {
    return {
      estimatedRunCents: 0,
      itemCount: 0,
      cachedCount: 0,
      priceValidUntil: null,
      rateVersion: null,
    }
  }

  if (toolKind === 'tracking' && config.kind === 'tracking') {
    const keywords: Keyword[] = await automation.loadTrackingKeywordsForSchedule(
      tx,
      scope.site,
      config.filter,
      config.tag,
      config.keywordIds,
    )
    const count = keywords.length
    if (count === 0) {
      return {
        estimatedRunCents: 0,
        itemCount: 0,
        cachedCount: 0,
        priceValidUntil: rates?.validUntil ?? null,
        rateVersion: rates?.priceVersion ?? null,
      }
    }
    const uniqueKeys = new Set(
      keywords.map((k) => `${k.market}|${k.language}|${k.device}|${normalize(k.phrase)}`),
    )
    const payable = uniqueKeys.size
    const cachedCount = count - payable
    if (rates && rates.validUntil > nowMs) {
      const price = basis(rates, 'tracking', config.depth, payable)
      return {
        estimatedRunCents: price.maximumCents,
        itemCount: count,
        cachedCount,
        priceValidUntil: rates.validUntil,
        rateVersion: rates.priceVersion,
      }
    }
    return {
      estimatedRunCents: payable * fallbackPerKeywordCents(config.depth),
      itemCount: count,
      cachedCount,
      priceValidUntil: null,
      rateVersion: null,
    }
  }

  const nominal: Record<Exclude<AutomationToolKind, 'audit' | 'tracking' | 'reports'>, number> = {
    competitors: 250,
    market: 450,
    links: 350,
    visibility: 150,
  }
  return {
    estimatedRunCents: nominal[toolKind as keyof typeof nominal] ?? 0,
    itemCount: 1,
    cachedCount: 0,
    priceValidUntil: null,
    rateVersion: null,
  }
}

export function nextDigestDueAt(
  nowMs: number,
  bundling: NotificationBundling,
  timeZone = 'Europe/Berlin',
): number | null {
  if (bundling === 'immediate') return null
  const p = zonedParts(nowMs, timeZone)
  const todayIso = toIsoDate(p.year, p.month, p.day)
  if (bundling === 'daily_08') {
    const today08 = zonedWallClockToUtcMs(
      { year: p.year, month: p.month, day: p.day },
      { hour: 8, minute: 0 },
      timeZone,
    )
    if (today08 > nowMs) return today08
    const tomorrow = addDaysYmd({ year: p.year, month: p.month, day: p.day }, 1)
    return zonedWallClockToUtcMs(tomorrow, { hour: 8, minute: 0 }, timeZone)
  }
  // weekly Monday 08:00 local time
  for (let offset = 0; offset <= 7; offset++) {
    const ymd = addDaysYmd({ year: p.year, month: p.month, day: p.day }, offset)
    const wd = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day)).getUTCDay()
    if (wd === 1) {
      const cand = zonedWallClockToUtcMs(ymd, { hour: 8, minute: 0 }, timeZone)
      if (cand > nowMs && toIsoDate(ymd.year, ymd.month, ymd.day) >= todayIso) return cand
    }
  }
  return nowMs + 7 * 86_400_000
}

function defaultRulesForCreator(
  rules: NotificationRuleInput[] | undefined,
  creatorId: string,
): NotificationRuleInput[] {
  const base = rules ?? [
    {
      event: 'failed',
      enabled: true,
      threshold: null,
      channels: ['in_app'],
      recipients: [creatorId],
      bundling: 'immediate',
    },
  ]
  return base.map((r) => ({
    ...r,
    recipients: r.recipients.length > 0 ? r.recipients : [creatorId],
  }))
}

async function emitForDecision(
  tx: Tx,
  queue: Database['queue'],
  scheduleId: ScheduleId,
  event: NotificationEvent,
  title: string,
  message: string,
  detail: Record<string, unknown> | null,
  nowMs: number,
  timeZone = 'Europe/Berlin',
  // A paused schedule must reach someone even when its creator lost access.
  reachReaders = false,
) {
  const ctx = await automation.notificationContext(tx, scheduleId)
  if (!ctx) return
  let delivered = 0

  const matchingRules = ctx.rules.filter((r) => r.enabled && r.event === event)
  const recipientsFallback = ctx.createdBy
  // memberEmails only lists members who may still read this website.
  const allowed = (userId: string) => Object.hasOwn(ctx.memberEmails, userId)

  const targets: Array<{
    ruleId: string | null
    channels: Array<'in_app' | 'email'>
    recipients: string[]
    bundling: NotificationBundling
  }> =
    matchingRules.length > 0
      ? matchingRules.map((r) => ({
          ruleId: r.id,
          channels: r.channels,
          recipients: r.recipients.length > 0 ? r.recipients : [recipientsFallback],
          bundling: r.bundling,
        }))
      : [
          {
            ruleId: null,
            channels: ['in_app'],
            recipients: [recipientsFallback],
            bundling: 'immediate',
          },
        ]

  for (const target of targets) {
    const wantsInApp = target.channels.includes('in_app')
    const wantsEmail = target.channels.includes('email')
    for (const userId of new Set(target.recipients)) {
      if (!allowed(userId)) continue
      let emailSent = false
      let digestStatus: 'pending' | null = null
      let digestDue: number | null = null

      if (wantsEmail) {
        if (target.bundling === 'immediate') {
          const email = ctx.memberEmails[userId]
          if (email) {
            const res = await automation.enqueueAutomationMail(tx, queue, {
              key: `auto:${scheduleId}:${event}:${userId}:${nowMs}`,
              to: email,
              subject: `[CrawlFoundry] ${title}`,
              text: `${message}\n\nWebsite: ${ctx.domain}\nZeitplan: ${ctx.scheduleName}`,
            })
            emailSent = res.queued
          }
        } else {
          digestStatus = 'pending'
          digestDue = nextDigestDueAt(nowMs, target.bundling, timeZone)
        }
      }

      if (wantsInApp || wantsEmail) {
        delivered++
        await automation.recordNotification(tx, {
          workspaceId: ctx.workspaceId,
          organizationId: ctx.organizationId,
          scheduleId: ctx.scheduleId,
          ruleId: target.ruleId,
          recipientUserId: userId,
          event,
          title,
          message,
          detail,
          deliveredInApp: wantsInApp,
          deliveredEmail: emailSent,
          emailDigestStatus: digestStatus,
          emailDigestDueAt: digestDue,
        })
      }
    }
  }
  if (delivered > 0 || !reachReaders) return
  for (const userId of Object.keys(ctx.memberEmails)) {
    await automation.recordNotification(tx, {
      workspaceId: ctx.workspaceId,
      organizationId: ctx.organizationId,
      scheduleId: ctx.scheduleId,
      ruleId: null,
      recipientUserId: userId,
      event,
      title,
      message,
      detail,
      deliveredInApp: true,
      deliveredEmail: false,
      emailDigestStatus: null,
      emailDigestDueAt: null,
    })
  }
}

// The run status a claim decision leaves behind.
function runStatus(
  decision: Exclude<automation.ClaimResult['decision'], 'duplicate' | 'paused' | 'deferred'>,
) {
  return decision === 'admit_audit' ||
    decision === 'admit_site_crawl' ||
    decision === 'admit_tracking' ||
    decision === 'admit_report'
    ? 'started'
    : decision
}

// Why a scheduled run did not start, in the words of the notification.
const reasonTexts: Record<string, string> = {
  site_busy: 'Für die Website lief bereits ein Crawl. Der Termin wurde übersprungen.',
  creator_permission:
    'Die Person, die den Zeitplan angelegt hat, darf auf dieser Website keine Crawls mehr starten. Der Zeitplan ist pausiert.',
  crawl_limit: 'Das Tageslimit für Crawls dieser Website ist erreicht.',
  crawler_offline: 'Der Crawler war zwei Stunden lang nicht erreichbar.',
  budget_counter_exceeded: 'Ein Crawl-Budget der Website oder des Kontos ist ausgeschöpft.',
  site_unavailable: 'Die Website kann nicht gecrawlt werden.',
  site_quota_exceeded: 'Das Monatskontingent dieser Website ist erreicht.',
  account_quota_exceeded: 'Das Monatskontingent des Kontos ist erreicht.',
}
function reasonText(reason: string | null) {
  return (reason && reasonTexts[reason]) ?? `Grund: ${reason ?? 'unbekannt'}.`
}

// Paid tools need a binding maximum per run and per month. Recipients must be members
// who can read the website. The database repeats both checks.
const unpaidTools: ReadonlySet<AutomationToolKind> = new Set(['audit', 'reports'])
async function checkScheduleInput(
  tx: Tx,
  scope: Scope,
  toolKind: AutomationToolKind,
  caps: { capPerRunCents: number | null; capPerMonthCents: number | null },
  rules: NotificationRuleInput[] | undefined,
) {
  if (!unpaidTools.has(toolKind) && (caps.capPerRunCents === null || caps.capPerMonthCents === null))
    throw new Fault('invalid_request')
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

// The rates for one workspace. Installation profiles derive a card per workspace.
export type RateLookup = (s?: { site: string; org?: string; customer?: string }) => RateCard | undefined

export function automationService(db: Database, getRates?: RateLookup) {
  const now = () => Date.now()
  const monthBounds = (ms = now()) => monthWindowMs(ms, 'Europe/Berlin')

  async function authorizedScopesForOrg(tx: Tx, organizationId?: OrganizationId): Promise<Scope[]> {
    const all = await listScopes(tx)
    if (!organizationId) return all
    const matching = all.filter((s) => s.org === organizationId)
    if (matching.length === 0) throw new Fault('not_found')
    return matching
  }

  function plannedAuditCounts(
    unified: UnifiedScheduleRow[],
    nowMs: number,
    monthStart: number,
    monthEnd: number,
    excludeScheduleId?: ScheduleId,
  ) {
    return plannedRuns(
      unified.flatMap((row) =>
        row.toolKind === 'audit' && row.state === 'active'
          ? [{ id: row.id, rhythm: row.automationSchedule?.rhythm ?? null, nextRunAt: row.nextRunAt }]
          : [],
      ),
      nowMs,
      monthStart,
      monthEnd,
      excludeScheduleId,
    )
  }

  // Planned audit runs of active plans in the month window. The cloud account limit
  // counts the plans of all websites of the organization (automation.auditOrgPlans).
  function plannedRuns(
    plans: readonly automation.AuditPlan[],
    nowMs: number,
    monthStart: number,
    monthEnd: number,
    excludeScheduleId?: ScheduleId,
  ) {
    let planned = 0
    for (const row of plans) {
      if (excludeScheduleId && row.id === excludeScheduleId) continue
      if (row.rhythm) {
        planned += occurrencesInRange(row.rhythm, Math.max(nowMs, monthStart), monthEnd, 31).length
      } else if (row.nextRunAt && row.nextRunAt >= nowMs && row.nextRunAt <= monthEnd) {
        planned += 1
      }
    }
    return planned
  }

  async function listWorkspaceSchedules(
    actor: Principal,
    workspaceId: WorkspaceId,
  ): Promise<ScheduleListResponse> {
    return workspaceQuery(db, actor, workspaceId, ScheduleListResponse, async (tx, scope) => {
      const n = now()
      const { startMs, endMs } = monthBounds(n)
      const [items, snap, plans] = await Promise.all([
        automation.listUnifiedSchedules(tx, scope, startMs, endMs),
        automation.auditQuotaSnapshot(tx, scope, startMs, endMs),
        automation.auditOrgPlans(tx, scope, startMs, endMs),
      ])
      const sitePlannedThisMonth = plannedAuditCounts(items, n, startMs, endMs)
      return {
        items,
        siteQuota: {
          siteUsedThisMonth: snap.siteUsedThisMonth,
          sitePlannedThisMonth,
          siteLimit: snap.siteLimit,
          accountUsedThisMonth: snap.accountUsedThisMonth,
          accountPlannedThisMonth: plannedRuns(plans, n, startMs, endMs),
          accountLimit: snap.accountLimit,
        },
      }
    })
  }

  async function listOrganizationSchedules(
    actor: Principal,
    organizationId?: OrganizationId,
  ): Promise<ScheduleListResponse> {
    return db.read(actor, async (tx) => {
      const scopes = await authorizedScopesForOrg(tx, organizationId)
      const n = now()
      const { startMs, endMs } = monthBounds(n)
      const allItems: UnifiedScheduleRow[] = []
      // The website limit applies per website, so the busiest website is shown.
      // The account limit covers the organization, so its plans add up.
      let siteUsed = 0
      let sitePlanned = 0
      let accountUsed = 0
      let siteLimit = 5
      let accountLimit = 30
      let accountPlanned = 0

      for (const s of scopes) {
        await bind(tx, s, 'read')
        const [items, snap] = await Promise.all([
          automation.listUnifiedSchedules(tx, s, startMs, endMs),
          automation.auditQuotaSnapshot(tx, s, startMs, endMs),
        ])
        allItems.push(...items)
        const planned = plannedAuditCounts(items, n, startMs, endMs)
        if (snap.siteUsedThisMonth + planned >= siteUsed + sitePlanned) {
          siteUsed = snap.siteUsedThisMonth
          sitePlanned = planned
        }
        accountUsed = Math.max(accountUsed, snap.accountUsedThisMonth)
        siteLimit = snap.siteLimit
        accountLimit = snap.accountLimit
        if (s === scopes[0])
          accountPlanned = plannedRuns(
            await automation.auditOrgPlans(tx, s, startMs, endMs),
            n,
            startMs,
            endMs,
          )
      }
      return {
        items: allItems,
        siteQuota: {
          siteUsedThisMonth: siteUsed,
          sitePlannedThisMonth: sitePlanned,
          siteLimit,
          accountUsedThisMonth: accountUsed,
          accountPlannedThisMonth: accountPlanned,
          accountLimit,
        },
      }
    })
  }

  async function getSchedule(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
  ): Promise<AutomationSchedule> {
    return workspaceQuery(db, actor, workspaceId, AutomationSchedule, async (tx, scope) => {
      const { startMs, endMs } = monthBounds()
      const found = await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)
      if (!found) throw new Fault('not_found')
      return found
    })
  }

  async function costPreview(
    actor: Principal,
    workspaceId: WorkspaceId,
    req: CostPreviewRequest,
  ): Promise<CostPreviewResponse> {
    return workspaceQuery(db, actor, workspaceId, CostPreviewResponse, async (tx, scope) => {
      const n = now()
      const { startMs, endMs } = monthWindowMs(n, req.rhythm.timezone)
      const nextDates = upcomingRuns(req.rhythm, n, 4)
      const runsInMonth = occurrencesInRange(req.rhythm, Math.max(n, startMs), endMs, 35).length

      if (req.toolKind === 'audit') {
        const [snap, unified, plans] = await Promise.all([
          automation.auditQuotaSnapshot(tx, scope, startMs, endMs),
          automation.listUnifiedSchedules(tx, scope, startMs, endMs),
          automation.auditOrgPlans(tx, scope, startMs, endMs),
        ])
        const existingPlanned = plannedAuditCounts(unified, n, startMs, endMs, req.excludeScheduleId)
        const sitePlannedThisMonth = existingPlanned + runsInMonth
        const accountPlannedThisMonth =
          plannedRuns(plans, n, startMs, endMs, req.excludeScheduleId) + runsInMonth
        return {
          mode: 'quota' as const,
          pricePerRunCents: 0 as const,
          payerName: snap.payerName,
          siteUsedThisMonth: snap.siteUsedThisMonth,
          sitePlannedThisMonth,
          siteLimit: snap.siteLimit,
          accountUsedThisMonth: snap.accountUsedThisMonth,
          accountPlannedThisMonth,
          accountLimit: snap.accountLimit,
          thisScheduleRunsInMonth: runsInMonth,
          priceValidUntil: n + 30 * 86_400_000,
          nextDates,
          exceedsSiteQuota: snap.siteUsedThisMonth + runsInMonth > snap.siteLimit,
          exceedsAccountQuota: snap.accountUsedThisMonth + runsInMonth > snap.accountLimit,
        }
      }

      const rates = getRates?.(scope)
      const [est, balance, unified, snap] = await Promise.all([
        estimateScopeCost(tx, scope, req.toolKind, req.scope, rates, n),
        readBalance(tx, scope.org),
        automation.listUnifiedSchedules(tx, scope, startMs, endMs),
        automation.auditQuotaSnapshot(tx, scope, startMs, endMs),
      ])

      const thisScheduleMonthCents = est.estimatedRunCents * runsInMonth
      let otherSpent = 0
      let otherPlanned = 0
      for (const row of unified) {
        if (req.excludeScheduleId && row.id === req.excludeScheduleId) continue
        otherSpent += row.monthSpentCents
        if (row.state === 'active' && row.automationSchedule) {
          const cnt = occurrencesInRange(
            row.automationSchedule.rhythm,
            Math.max(n, startMs),
            endMs,
            35,
          ).length
          otherPlanned += cnt * row.estimatedRunCents
        }
      }

      const monthSpentCents = otherSpent as Cents
      const monthPlannedCents = (otherPlanned + thisScheduleMonthCents) as Cents
      const availableCents = balance.availableCents ?? (0 as Cents)
      const capPerRun = req.capPerRunCents ?? null
      const capPerMonth = req.capPerMonthCents ?? null

      return {
        mode: 'cents' as const,
        pricePerRunCents: est.estimatedRunCents as Cents,
        itemCount: est.itemCount,
        cachedCount: est.cachedCount,
        capPerRunCents: capPerRun,
        capPerMonthCents: capPerMonth,
        payerName: snap.payerName,
        availableCents,
        monthSpentCents,
        monthPlannedCents,
        thisScheduleMonthCents,
        runsInMonth,
        priceValidUntil: est.priceValidUntil,
        rateVersion: est.rateVersion,
        nextDates,
        exceedsRunCap: capPerRun !== null && est.estimatedRunCents > capPerRun,
        exceedsMonthCap: capPerMonth !== null && thisScheduleMonthCents > capPerMonth,
        exceedsBalance: availableCents < est.estimatedRunCents,
      }
    })
  }

  async function createSchedule(
    actor: Principal,
    workspaceId: WorkspaceId,
    input: CreateScheduleInput,
  ): Promise<AutomationSchedule> {
    return runWorkspaceCommand(input.toolKind, db, actor, workspaceId, async (tx, scope) => {
      const n = now()
      const { startMs, endMs } = monthWindowMs(n, input.rhythm.timezone)
      const state = input.state ?? 'active'
      const nextRunAt = state === 'active' ? computeNextRunAt(input.rhythm, n, true) : null
      await checkScheduleInput(
        tx,
        scope,
        input.toolKind,
        {
          capPerRunCents: input.capPerRunCents ?? null,
          capPerMonthCents: input.capPerMonthCents ?? null,
        },
        input.rules,
      )
      if (input.scope.kind !== input.toolKind) throw new Fault('invalid_request')
      await checkReportSchedule(tx, scope, input.scope, input.rhythm, null, startMs, endMs)
      const est = await estimateScopeCost(tx, scope, input.toolKind, input.scope, getRates?.(scope), n)
      const rules = defaultRulesForCreator(input.rules, scope.actor)
      return automation.createSchedule(
        tx,
        scope,
        input,
        nextRunAt,
        est.estimatedRunCents,
        rules,
        startMs,
        endMs,
      )
    })
  }

  // Commands that can raise spending lock the tool's module like a manual start.
  // The tool of a schedule never changes, so it is read first.
  async function scheduleCommand<T>(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    exec: (tx: Tx, scope: Scope, queue: Database['queue']) => Promise<T>,
  ) {
    const tool = await db.read(actor, async (tx) => {
      const scope = await resolveScope(tx, workspaceId, 'read')
      const { startMs, endMs } = monthBounds()
      return (await automation.getSchedule(tx, scope, scheduleId, startMs, endMs))?.toolKind
    })
    if (!tool) throw new Fault('not_found')
    return runWorkspaceCommand(tool, db, actor, workspaceId, exec)
  }

  async function updateSchedule(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    input: UpdateScheduleInput,
  ): Promise<AutomationSchedule> {
    return scheduleCommand(actor, workspaceId, scheduleId, async (tx, scope) => {
      const n = now()
      const { startMs, endMs } = monthBounds(n)
      const existing = await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)
      if (!existing) throw new Fault('not_found')
      if (input.scope && input.scope.kind !== existing.toolKind) throw new Fault('invalid_request')
      await checkScheduleInput(
        tx,
        scope,
        existing.toolKind,
        {
          capPerRunCents:
            input.capPerRunCents !== undefined ? input.capPerRunCents : existing.capPerRunCents,
          capPerMonthCents:
            input.capPerMonthCents !== undefined ? input.capPerMonthCents : existing.capPerMonthCents,
        },
        input.rules,
      )

      const nextRhythm = input.rhythm ?? existing.rhythm
      const nextState = input.state ?? existing.state
      const nextScope = input.scope ?? existing.scope
      await checkReportSchedule(tx, scope, nextScope, nextRhythm, scheduleId, startMs, endMs)
      const nextRunAt =
        nextState === 'active' ? computeNextRunAt(nextRhythm, n, true) : existing.nextRunAt
      const est = input.scope
        ? (await estimateScopeCost(tx, scope, existing.toolKind, nextScope, getRates?.(scope), n))
            .estimatedRunCents
        : existing.estimatedRunCents

      const updated = await automation.updateSchedule(
        tx,
        scope,
        scheduleId,
        input,
        nextRunAt,
        est,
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
      const { startMs, endMs } = monthBounds()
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
    return scheduleCommand(actor, workspaceId, scheduleId, async (tx, scope) => {
      const n = now()
      const { startMs, endMs } = monthBounds(n)
      const existing = await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)
      if (!existing) throw new Fault('not_found')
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

  async function buildTrackingPlanIfNeeded(
    tx: Tx,
    scope: Pick<Scope, 'site' | 'org'>,
    schedule: Pick<AutomationSchedule, 'toolKind' | 'scope'>,
    nowMs: number,
  ) {
    if (schedule.toolKind !== 'tracking' || schedule.scope.kind !== 'tracking') return null
    const rates = getRates?.(scope)
    if (!rates || rates.validUntil <= nowMs) return null
    const keywords = await automation.loadTrackingKeywordsForSchedule(
      tx,
      scope.site,
      schedule.scope.filter,
      schedule.scope.tag,
      schedule.scope.keywordIds,
    )
    if (keywords.length === 0) return null
    const oid = OrderId.parse(randomUUID())
    return preparePlan(
      scope,
      oid,
      rates,
      {
        kind: 'tracking',
        depth: schedule.scope.depth,
        fresh: schedule.scope.fresh ?? false,
        targets: keywords.map((k) => ({ id: k.id, version: k.version })),
      },
      keywords,
      new Map(),
      nowMs,
    )
  }

  async function executeSlotTransaction(
    tx: Tx,
    queue: Database['queue'],
    schedule: {
      id: ScheduleId
      workspaceId: WorkspaceId
      organizationId: OrganizationId
      toolKind: AutomationToolKind
      name: string
      scope: ScheduleScope
      rhythm: ScheduleRhythm
      nextRunAt: number | null
      estimatedRunCents: number
    },
    slotAt: number,
    nowMs: number,
    advanceNextRun: boolean,
  ) {
    const { startMs, endMs } = monthWindowMs(slotAt, schedule.rhythm.timezone)
    const trackingPlan = await buildTrackingPlanIfNeeded(
      tx,
      { site: schedule.workspaceId, org: schedule.organizationId },
      schedule,
      nowMs,
    )
    const estCents = trackingPlan ? trackingPlan.quote.maximumCents : schedule.estimatedRunCents

    const claim = await automation.claimAndAdmitSlot(
      tx,
      queue,
      schedule.id,
      slotAt,
      startMs,
      endMs,
      estCents,
      trackingPlan,
    )
    if (!claim) throw new Fault('not_found')

    const nextRunAt = advanceNextRun
      ? computeNextRunAt(schedule.rhythm, slotAt + 1, false)
      : schedule.nextRunAt
    if (claim.decision !== 'duplicate' && claim.decision !== 'paused' && claim.decision !== 'deferred') {
      const lastRes: Record<string, unknown> = {
        runId: claim.runId,
        status: runStatus(claim.decision),
        ...(claim.decision === 'admit_audit' || claim.decision === 'admit_site_crawl'
          ? { operationId: claim.operationId }
          : {}),
        ...(claim.decision === 'admit_tracking' ? { keywordOrderId: claim.delivery.id } : {}),
        ...('reason' in claim ? { reason: claim.reason } : {}),
      }
      await automation.advanceSchedule(tx, schedule.id, nextRunAt, nowMs, lastRes)
    }

    if (claim.decision === 'blocked_quota') {
      await emitForDecision(
        tx,
        queue,
        schedule.id,
        'threshold_reached',
        `${schedule.name}: Kontingent erreicht`,
        `Geplante Ausführung wurde wegen Monatskontingent blockiert (${claim.reason}).`,
        { runId: claim.runId, reason: claim.reason },
        nowMs,
        schedule.rhythm.timezone,
      )
    } else if (claim.decision === 'blocked_budget') {
      await emitForDecision(
        tx,
        queue,
        schedule.id,
        'budget_low',
        `${schedule.name}: Kostenlimit oder Guthaben erreicht`,
        `Geplante Ausführung wurde wegen Kostenlimit blockiert (${claim.reason}).`,
        { runId: claim.runId, reason: claim.reason },
        nowMs,
        schedule.rhythm.timezone,
      )
    } else if (claim.decision === 'failed') {
      await emitForDecision(
        tx,
        queue,
        schedule.id,
        'failed',
        `${schedule.name}: ${claim.reason === 'creator_permission' ? 'Zeitplan pausiert' : 'Ausführung fehlgeschlagen'}`,
        `Geplante Ausführung konnte nicht gestartet werden. ${reasonText(claim.reason)}`,
        { runId: claim.runId, reason: claim.reason },
        nowMs,
        schedule.rhythm.timezone,
        claim.reason === 'creator_permission',
      )
    } else if (claim.decision === 'completed') {
      await emitForDecision(
        tx,
        queue,
        schedule.id,
        'finished',
        `${schedule.name}: Abgeschlossen`,
        `Automatisierte Ausführung abgeschlossen.`,
        { runId: claim.runId, costCents: claim.costCents },
        nowMs,
        schedule.rhythm.timezone,
      )
    }

    return claim
  }

  async function runNow(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
  ): Promise<AutomationRunRecord> {
    const n = now()
    const { startMs, endMs } = monthBounds(n)
    const { claim, existing } = await scheduleCommand(
      actor,
      workspaceId,
      scheduleId,
      async (tx, scope, queue) => {
        const found = await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)
        if (!found) throw new Fault('not_found')
        const decision = await executeSlotTransaction(tx, queue, found, n, n, false)
        if (decision.decision === 'duplicate' || decision.decision === 'paused')
          throw new Fault('conflict')
        if (decision.decision === 'deferred') throw new Fault('unavailable')
        // The member who pressed the button, recorded after the unchanged claim.
        await automation.recordRequester(tx, decision.runId)
        return { claim: decision, existing: found }
      },
    )
    const updated = await workspaceQuery(
      db,
      actor,
      workspaceId,
      AutomationSchedule.nullable(),
      async (tx, scope) => (await automation.getSchedule(tx, scope, scheduleId, startMs, endMs)) ?? null,
    )
    const runRow = updated?.recentRuns.find((r) => r.id === claim.runId)
    if (runRow) return runRow
    return {
      id: claim.runId,
      scheduleId: existing.id,
      slotAt: n,
      workspaceId: existing.workspaceId,
      status: runStatus(claim.decision),
      operationId:
        claim.decision === 'admit_audit' || claim.decision === 'admit_site_crawl'
          ? claim.operationId
          : null,
      keywordOrderId: claim.decision === 'admit_tracking' ? claim.delivery.id : null,
      costCents: existing.estimatedRunCents,
      reason: 'reason' in claim ? claim.reason : null,
      summary: null,
      createdAt: n,
      finishedAt: null,
    }
  }

  async function bulkWorkspaceAction(
    actor: Principal,
    workspaceId: WorkspaceId,
    cmd: BulkScheduleCommand,
  ): Promise<BulkActionResult> {
    await workspaceCommand(db, actor, workspaceId, () => Promise.resolve())
    const started: AutomationRunRecord[] = []
    const failed: BulkActionResult['failed'] = []
    let affected = 0
    for (const id of cmd.ids) {
      try {
        if (cmd.action === 'pause') {
          await pauseSchedule(actor, workspaceId, id)
          affected++
        } else if (cmd.action === 'resume') {
          await resumeSchedule(actor, workspaceId, id)
          affected++
        } else if (cmd.action === 'delete') {
          await deleteSchedule(actor, workspaceId, id)
          affected++
        } else {
          const run = await runNow(actor, workspaceId, id)
          started.push(run)
          affected++
        }
      } catch (err) {
        failed.push({ id, reason: err instanceof Fault ? err.code : 'error' })
      }
    }
    return { affected, started, failed }
  }

  async function bulkOrganizationAction(
    actor: Principal,
    organizationId: OrganizationId | undefined,
    cmd: BulkScheduleCommand,
  ): Promise<BulkActionResult> {
    const scopes = await db.read(actor, (tx) => authorizedScopesForOrg(tx, organizationId))
    if (scopes.length > 0 && scopes.every((s) => !s.writable)) throw new Fault('forbidden')
    const all = await listOrganizationSchedules(actor, organizationId)
    const byId = new Map(all.items.map((item) => [item.id, item]))
    const started: AutomationRunRecord[] = []
    const failed: BulkActionResult['failed'] = []
    let affected = 0

    for (const id of cmd.ids) {
      const target = byId.get(id)
      if (!target || target.isLegacy) {
        failed.push({ id, reason: 'not_found' })
        continue
      }
      try {
        if (cmd.action === 'pause') {
          await pauseSchedule(actor, target.workspaceId, id)
          affected++
        } else if (cmd.action === 'resume') {
          await resumeSchedule(actor, target.workspaceId, id)
          affected++
        } else if (cmd.action === 'delete') {
          await deleteSchedule(actor, target.workspaceId, id)
          affected++
        } else {
          const run = await runNow(actor, target.workspaceId, id)
          started.push(run)
          affected++
        }
      } catch (err) {
        failed.push({ id, reason: err instanceof Fault ? err.code : 'error' })
      }
    }
    return { affected, started, failed }
  }

  async function getCalendar(
    actor: Principal,
    options: {
      workspaceId?: WorkspaceId
      organizationId?: OrganizationId
      startDate?: string
      siteFilter?: string
      toolFilter?: string
    },
  ): Promise<CalendarResponse> {
    const n = now()
    const tz = 'Europe/Berlin'
    const p = zonedParts(n, tz)
    const defaultStart = toIsoDate(p.year, p.month, p.day)
    const startDate = options.startDate ?? defaultStart
    const { startMs, endMs } = monthWindowMs(n, tz)
    const winStart = Math.min(startMs, n - 14 * 86_400_000)
    const winEnd = Math.max(endMs, n + 35 * 86_400_000)

    if (options.workspaceId) {
      return workspaceQuery(db, actor, options.workspaceId, CalendarResponse, async (tx, scope) => {
        const [schedules, runs] = await Promise.all([
          automation.listUnifiedSchedules(tx, scope, startMs, endMs),
          automation.listRunsInWindow(tx, scope, winStart, winEnd),
        ])
        return buildCalendarData({
          schedules,
          runs,
          startDate,
          nowMs: n,
          ...(options.siteFilter !== undefined ? { siteFilter: options.siteFilter } : {}),
          ...(options.toolFilter !== undefined ? { toolFilter: options.toolFilter } : {}),
        })
      })
    }

    return db.read(actor, async (tx) => {
      const scopes = await authorizedScopesForOrg(tx, options.organizationId)
      const schedules: UnifiedScheduleRow[] = []
      const runs: AutomationRunRecord[] = []
      for (const s of scopes) {
        await bind(tx, s, 'read')
        const [sItems, rItems] = await Promise.all([
          automation.listUnifiedSchedules(tx, s, startMs, endMs),
          automation.listRunsInWindow(tx, s, winStart, winEnd),
        ])
        schedules.push(...sItems)
        runs.push(...rItems)
      }
      return buildCalendarData({
        schedules,
        runs,
        startDate,
        nowMs: n,
        ...(options.siteFilter !== undefined ? { siteFilter: options.siteFilter } : {}),
        ...(options.toolFilter !== undefined ? { toolFilter: options.toolFilter } : {}),
      })
    })
  }

  async function listRules(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
  ): Promise<NotificationRule[]> {
    const sched = await getSchedule(actor, workspaceId, scheduleId)
    return sched.rules
  }

  async function saveRules(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    rules: NotificationRuleInput[],
  ): Promise<NotificationRule[]> {
    return workspaceCommand(db, actor, workspaceId, async (tx, scope) => {
      await checkScheduleInput(
        tx,
        scope,
        'audit',
        { capPerRunCents: null, capPerMonthCents: null },
        rules,
      )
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
      const scopes = await authorizedScopesForOrg(tx, organizationId)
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
    policy,
    savePolicy,
    listWorkspaceSchedules,
    listOrganizationSchedules,
    getSchedule,
    costPreview,
    createSchedule,
    updateSchedule,
    pauseSchedule,
    resumeSchedule,
    deleteSchedule,
    runNow,
    bulkWorkspaceAction,
    bulkOrganizationAction,
    getCalendar,
    listRules,
    saveRules,
    listNotifications,
    listOrganizationNotifications,
    markNotificationsRead,
    listMembers,
    jobBackref,
    jobLinks,
    executeSlotTransaction,
  }
}

function thresholdBreached(
  summary: Record<string, unknown> | null,
  threshold: { metric: string; value: number } | null,
): boolean {
  if (!threshold || !summary) return false
  if (threshold.metric === 'errors_min') {
    const findings = typeof summary.findingCount === 'number' ? summary.findingCount : 0
    return findings >= threshold.value
  }
  return false
}

export async function runAutomationPlannerTick(
  db: Database,
  getRates?: RateLookup,
  clock: () => number = Date.now,
) {
  const n = clock()
  const due = await automation.dueSchedules(db, n, 20)
  for (const item of due) {
    try {
      await plannerSlot(db, item, n, getRates)
    } catch (error) {
      // One schedule that cannot start must not block the others. The slot is closed
      // as failed and the schedule moves to its next date.
      const next = computeNextRunAt(item.rhythm, item.nextRunAt + 1, false)
      const closed = await automation.failSlot(db, item.id, item.nextRunAt, next, 'start_error')
      if (!closed) throw error
    }
  }
  return due.length
}

async function plannerSlot(
  db: Database,
  item: automation.DueSchedule,
  n: number,
  getRates?: RateLookup,
) {
  {
    await db.process(async (tx) => {
      const queue = db.queue
      const { startMs, endMs } = monthWindowMs(item.nextRunAt, item.rhythm.timezone)
      let trackingPlan = null
      if (item.toolKind === 'tracking' && item.scope.kind === 'tracking') {
        const rates = getRates?.({ site: item.workspaceId })
        if (rates && rates.validUntil > n) {
          const keywords = await automation.loadTrackingKeywordsForSchedule(
            tx,
            item.workspaceId,
            item.scope.filter,
            item.scope.tag,
            item.scope.keywordIds,
          )
          if (keywords.length > 0) {
            trackingPlan = preparePlan(
              { site: item.workspaceId, org: item.organizationId },
              OrderId.parse(randomUUID()),
              rates,
              {
                kind: 'tracking',
                depth: item.scope.depth,
                fresh: item.scope.fresh ?? false,
                targets: keywords.map((k) => ({ id: k.id, version: k.version })),
              },
              keywords,
              new Map(),
              n,
            )
          }
        }
      }
      const est = trackingPlan ? trackingPlan.quote.maximumCents : item.estimatedRunCents
      const claim = await automation.claimAndAdmitSlot(
        tx,
        queue,
        item.id,
        item.nextRunAt,
        startMs,
        endMs,
        est,
        trackingPlan,
      )
      if (!claim) return

      const nextRunAt = computeNextRunAt(item.rhythm, item.nextRunAt + 1, false)
      // A deferred date stays due and is tried again on the next tick.
      if (
        claim.decision !== 'duplicate' &&
        claim.decision !== 'paused' &&
        claim.decision !== 'deferred'
      ) {
        await automation.advanceSchedule(tx, item.id, nextRunAt, n, {
          runId: claim.runId,
          status: runStatus(claim.decision),
          ...('reason' in claim ? { reason: claim.reason } : {}),
        })
      }

      if (claim.decision === 'blocked_quota') {
        await emitForDecision(
          tx,
          queue,
          item.id,
          'threshold_reached',
          `${item.name}: Kontingent erreicht`,
          `Geplante Ausführung wurde wegen Monatskontingent blockiert (${claim.reason}).`,
          { runId: claim.runId, reason: claim.reason },
          n,
          item.rhythm.timezone,
        )
      } else if (claim.decision === 'blocked_budget') {
        await emitForDecision(
          tx,
          queue,
          item.id,
          'budget_low',
          `${item.name}: Kostenlimit oder Guthaben erreicht`,
          `Geplante Ausführung wurde wegen Kostenlimit blockiert (${claim.reason}).`,
          { runId: claim.runId, reason: claim.reason },
          n,
          item.rhythm.timezone,
        )
      } else if (claim.decision === 'failed') {
        await emitForDecision(
          tx,
          queue,
          item.id,
          'failed',
          `${item.name}: ${claim.reason === 'creator_permission' ? 'Zeitplan pausiert' : 'Ausführung fehlgeschlagen'}`,
          `Geplante Ausführung konnte nicht gestartet werden. ${reasonText(claim.reason)}`,
          { runId: claim.runId, reason: claim.reason },
          n,
          item.rhythm.timezone,
          claim.reason === 'creator_permission',
        )
      }
    })
  }
}

export async function enqueueDueAutomationDeliveries(db: Database, clock: () => number = Date.now) {
  const n = clock()
  const due = await automation.dueSchedules(db, n, 25)
  let queued = 0
  for (const item of due) {
    const id = await automation.enqueueSlotJob(db, {
      v: 1,
      scheduleId: item.id,
      slotAt: item.nextRunAt,
      toolKind: item.toolKind,
      estimatedRunCents: item.estimatedRunCents,
    })
    if (id) queued++
  }
  return queued
}

export async function processAutomationDelivery(
  db: Database,
  delivery: automation.AutomationDelivery,
  getRates?: RateLookup,
  clock: () => number = Date.now,
) {
  // Executes idempotently under the DB unique (schedule_id, slot_at) barrier.
  await runAutomationPlannerTick(db, getRates, () => Math.max(clock(), delivery.slotAt))
}

export async function reconcileAutomationCompletions(db: Database, clock: () => number = Date.now) {
  const n = clock()
  const { startMs, endMs } = monthWindowMs(n, 'Europe/Berlin')
  const completed = await automation.completeRuns(db, n, startMs, endMs)
  if (completed.length > 0) {
    await db.process(async (tx) => {
      const queue = db.queue
      for (const item of completed) {
        const event: NotificationEvent = item.status === 'completed' ? 'finished' : 'failed'
        const title =
          item.status === 'completed'
            ? `${item.scheduleName}: Lauf abgeschlossen`
            : `${item.scheduleName}: Lauf fehlgeschlagen`
        const msg =
          item.status === 'completed'
            ? `Automatisierter Lauf beendet (${item.costCents ?? 0} Cent).`
            : `Automatisierter Lauf fehlgeschlagen (${item.reason ?? 'unbekannt'}).`
        await emitForDecision(tx, queue, item.scheduleId, event, title, msg, item.summary, n)

        const thresholdRule = item.rules.find(
          (r) =>
            r.enabled && r.event === 'threshold_reached' && thresholdBreached(item.summary, r.threshold),
        )
        if (thresholdRule) {
          await emitForDecision(
            tx,
            queue,
            item.scheduleId,
            'threshold_reached',
            `${item.scheduleName}: Schwellenwert erreicht`,
            `Ein definierter Schwellenwert wurde überschritten.`,
            item.summary,
            n,
          )
        }

        const budgetLow =
          (item.capPerMonthCents !== null &&
            item.capPerMonthCents > 0 &&
            item.monthSpentCents >= Math.floor(item.capPerMonthCents * 0.8)) ||
          (item.availableCents !== null && item.availableCents < 500)
        if (budgetLow) {
          const budgetRule = item.rules.find((r) => r.enabled && r.event === 'budget_low')
          if (budgetRule) {
            await emitForDecision(
              tx,
              queue,
              item.scheduleId,
              'budget_low',
              `${item.scheduleName}: Budget niedrig`,
              `Monatsbudget oder Kontoguthaben liegt unter der Warnschwelle.`,
              { monthSpentCents: item.monthSpentCents, availableCents: item.availableCents },
              n,
            )
          }
        }
      }
    })
  }

  // Flush due 08:00 / weekly email digests
  const pending = await automation.pendingDigests(db, n)
  if (pending.length > 0) {
    const grouped = new Map<string, typeof pending>()
    for (const p of pending) {
      const bucket = `${p.recipientUserId}:${p.organizationId}`
      const list = grouped.get(bucket) ?? []
      list.push(p)
      grouped.set(bucket, list)
    }
    await db.process(async (tx) => {
      const queue = db.queue
      const sentIds: string[] = []
      for (const [, entries] of grouped) {
        const first = entries[0]!
        const lines = entries.map((e) => `- [${e.domain}] ${e.scheduleName}: ${e.title} (${e.message})`)
        await automation.enqueueAutomationMail(tx, queue, {
          // One digest per recipient, organization and first entry, so a second
          // organization in the same hour is not dropped as a duplicate.
          key: `auto-digest:${first.recipientUserId}:${first.organizationId}:${first.id}`,
          to: first.recipientEmail,
          subject: `[CrawlFoundry] Automatisierungs-Zusammenfassung (${entries.length})`,
          text: `Zusammenfassung Ihrer geplanten Läufe:\n\n${lines.join('\n')}`,
        })
        // Without mail settings nothing can be sent. The entries close so they are not retried forever.
        sentIds.push(...entries.map((e) => e.id))
      }
      await automation.markDigestSent(tx, sentIds)
    })
  }

  return completed.length
}
