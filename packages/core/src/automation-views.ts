import type { Cents, OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  type AutomationRunRecord,
  AutomationSchedule,
  CalendarResponse,
  type CostPreviewRequest,
  CostPreviewResponse,
  type ScheduleId,
  ScheduleListResponse,
  type UnifiedScheduleRow,
} from '@crawlfoundry/contracts/automation'
import {
  automation,
  bind,
  listScopes,
  purchaseCover,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, workspaceQuery } from './access.ts'
import {
  buildCalendarData,
  calendarRange,
  monthWindowMs,
  plannedSlots,
  remainingMonthCost,
  toIsoDate,
  upcomingRuns,
  zonedParts,
} from './automation-schedule.ts'
import type { MarketLookup } from './automation-links.ts'
import { estimateScopeCost, type RateLookup } from './automation-runs.ts'
import type { VisibilityLookup } from './automation-visibility.ts'
import type { VisibilityService } from './visibility-runs.ts'

export async function organizationScopes(tx: Tx, organizationId?: OrganizationId): Promise<Scope[]> {
  const all = await listScopes(tx)
  if (!organizationId) return all
  const matching = all.filter((s) => s.org === organizationId)
  if (matching.length === 0) throw new Fault('not_found')
  return matching
}

function siteAuditPlans(rows: UnifiedScheduleRow[]): automation.AuditPlan[] {
  return rows.flatMap((row) =>
    row.toolKind === 'audit' && row.state === 'active'
      ? [{ id: row.id, rhythm: row.automationSchedule?.rhythm ?? null, nextRunAt: row.nextRunAt }]
      : [],
  )
}

// The account limit covers the active plans of all its websites.
function plannedRuns(
  plans: readonly automation.AuditPlan[],
  nowMs: number,
  endMs: number,
  excludeScheduleId?: ScheduleId,
) {
  let planned = 0
  for (const row of plans) {
    if (row.id !== excludeScheduleId) planned += plannedSlots(row.rhythm, row.nextRunAt, nowMs, endMs)
  }
  return planned
}

function monthCosts(
  unified: UnifiedScheduleRow[],
  excludeScheduleId: ScheduleId | undefined,
  nowMs: number,
  endMs: number,
  runsInMonth: number,
  price: number,
) {
  const thisScheduleMonthCents = price * runsInMonth
  let spent = 0
  let scheduleSpent = 0
  let otherPlanned = 0
  for (const row of unified) {
    spent += row.monthSpentCents
    if (row.id === excludeScheduleId) {
      // Editing replaces only the future dates. Existing commitments still count.
      scheduleSpent = row.monthSpentCents
      continue
    }
    otherPlanned += remainingMonthCost(row, nowMs, endMs)
  }

  const monthSpentCents = spent as Cents
  const monthPlannedCents = (otherPlanned + thisScheduleMonthCents) as Cents
  return { monthSpentCents, monthPlannedCents, scheduleSpent, thisScheduleMonthCents }
}

export function automationViews(
  db: Database,
  getRates?: RateLookup,
  visibilityPrices?: VisibilityService['schedulePrices'],
  getMarket?: MarketLookup,
  getVisibility?: VisibilityLookup,
) {
  const schedulesFor = (tx: Tx, scope: Scope, startMs: number, endMs: number) =>
    automation.listUnifiedSchedules(tx, scope, startMs, endMs, visibilityPrices?.())

  async function visibilityPaidByWallet(
    tx: Tx,
    scope: Scope,
    config: Extract<CostPreviewRequest['scope'], { kind: 'visibility' }>,
  ) {
    return (await getVisibility?.(tx, scope, config.providers))?.terms.payer === 'wallet'
  }

  async function list(tx: Tx, scopes: Scope[], workspace = false): Promise<ScheduleListResponse> {
    const n = Date.now()
    const { startMs, endMs } = monthWindowMs(n)
    const items: UnifiedScheduleRow[] = []
    const siteQuota = {
      siteUsedThisMonth: 0,
      sitePlannedThisMonth: 0,
      siteLimit: 5,
      accountUsedThisMonth: 0,
      accountPlannedThisMonth: 0,
      accountLimit: 30,
    }
    for (const scope of scopes) {
      if (!workspace) await bind(tx, scope, 'read')
      const rows = await schedulesFor(tx, scope, startMs, endMs)
      items.push(...rows)
      const snap = await automation.auditQuotaSnapshot(tx, scope, startMs, endMs)
      const planned = plannedRuns(siteAuditPlans(rows), n, endMs)
      // Show the busiest website. The account snapshot and plans already cover the organization.
      if (
        snap.siteUsedThisMonth + planned >=
        siteQuota.siteUsedThisMonth + siteQuota.sitePlannedThisMonth
      ) {
        siteQuota.siteUsedThisMonth = snap.siteUsedThisMonth
        siteQuota.sitePlannedThisMonth = planned
        siteQuota.siteLimit = snap.siteLimit
      }
      if (scope === scopes[0]) {
        const plans = await automation.auditOrgPlans(tx, scope, startMs, endMs)
        siteQuota.accountPlannedThisMonth = plannedRuns(plans, n, endMs)
        siteQuota.accountLimit = snap.accountLimit
      }
      siteQuota.accountUsedThisMonth = Math.max(
        siteQuota.accountUsedThisMonth,
        snap.accountUsedThisMonth,
      )
    }
    return { items, siteQuota }
  }

  function listWorkspaceSchedules(actor: Principal, workspaceId: WorkspaceId) {
    return workspaceQuery(db, actor, workspaceId, ScheduleListResponse, (tx, scope) =>
      list(tx, [scope], true),
    )
  }

  function listOrganizationSchedules(actor: Principal, organizationId?: OrganizationId) {
    return db.read(actor, async (tx) => list(tx, await organizationScopes(tx, organizationId)))
  }

  async function getSchedule(
    actor: Principal,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
  ): Promise<AutomationSchedule> {
    return workspaceQuery(db, actor, workspaceId, AutomationSchedule, async (tx, scope) => {
      const { startMs, endMs } = monthWindowMs(Date.now())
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
      const n = Date.now()
      const { startMs, endMs } = monthWindowMs(n, req.rhythm.timezone)
      const nextDates = upcomingRuns(req.rhythm, n, 4)
      const runsInMonth = plannedSlots(req.rhythm, null, n, endMs)

      const unified = await schedulesFor(tx, scope, startMs, endMs)
      const snap = await automation.auditQuotaSnapshot(tx, scope, startMs, endMs)
      if (req.toolKind === 'audit') {
        const plans = await automation.auditOrgPlans(tx, scope, startMs, endMs)
        const existingPlanned = plannedRuns(siteAuditPlans(unified), n, endMs, req.excludeScheduleId)
        const sitePlannedThisMonth = existingPlanned + runsInMonth
        const accountPlannedThisMonth = plannedRuns(plans, n, endMs, req.excludeScheduleId) + runsInMonth
        return {
          mode: 'quota' as const,
          pricePerRunCents: 0 as const,
          ...snap,
          sitePlannedThisMonth,
          accountPlannedThisMonth,
          thisScheduleRunsInMonth: runsInMonth,
          priceValidUntil: n + 30 * 86_400_000,
          nextDates,
          exceedsSiteQuota: snap.siteUsedThisMonth + sitePlannedThisMonth > snap.siteLimit,
          exceedsAccountQuota: snap.accountUsedThisMonth + accountPlannedThisMonth > snap.accountLimit,
        }
      }

      const rates = getRates?.(scope)
      const est = await estimateScopeCost(
        tx,
        scope,
        req.toolKind,
        req.scope,
        rates,
        getMarket,
        getVisibility,
      )
      const cover = await purchaseCover(tx, scope, est.estimatedRunCents)

      const { monthSpentCents, monthPlannedCents, scheduleSpent, thisScheduleMonthCents } = monthCosts(
        unified,
        req.excludeScheduleId,
        n,
        endMs,
        runsInMonth,
        est.estimatedRunCents,
      )
      const capPerRun = req.capPerRunCents ?? null
      const capPerMonth = req.capPerMonthCents ?? null

      return {
        mode: 'cents' as const,
        pricePerRunCents: est.estimatedRunCents as Cents,
        itemCount: est.itemCount,
        cachedCount: est.cachedCount,
        ...(est.lines && { lines: est.lines }),
        capPerRunCents: capPerRun,
        capPerMonthCents: capPerMonth,
        payerName: snap.payerName,
        // Only the billing sees the balance, everyone else whether it is enough.
        availableCents: cover.opened ? cover.availableCents : 0,
        monthSpentCents,
        monthPlannedCents,
        thisScheduleMonthCents,
        runsInMonth,
        priceValidUntil: est.priceValidUntil,
        rateVersion: est.rateVersion,
        nextDates,
        exceedsRunCap: capPerRun !== null && est.estimatedRunCents > capPerRun,
        exceedsMonthCap: capPerMonth !== null && scheduleSpent + thisScheduleMonthCents > capPerMonth,
        // A direct supplier account is paid outside the wallet.
        exceedsBalance:
          !(req.toolKind === 'tracking' && rates?.channel === 'selfhost') &&
          !(req.toolKind === 'links' && getMarket?.(scope)?.simulated === false) &&
          !(req.scope.kind === 'visibility' && !(await visibilityPaidByWallet(tx, scope, req.scope))) &&
          cover.coveredCents < est.estimatedRunCents,
      }
    })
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
    const n = Date.now()
    const tz = 'Europe/Berlin'
    const p = zonedParts(n, tz)
    const defaultStart = toIsoDate(p.year, p.month, p.day)
    const startDate = options.startDate ?? defaultStart
    const { startMs, endMs } = monthWindowMs(n, tz)
    const { fromUtcMs, toUtcMs } = calendarRange(startDate)
    async function load(tx: Tx, scopes: Scope[]) {
      const schedules: UnifiedScheduleRow[] = []
      const runs: AutomationRunRecord[] = []
      for (const scope of scopes) {
        if (!options.workspaceId) await bind(tx, scope, 'read')
        schedules.push(...(await schedulesFor(tx, scope, startMs, endMs)))
        // History includes its upper bound. The calendar window is half open.
        runs.push(...(await automation.listRunsInWindow(tx, scope, fromUtcMs, toUtcMs - 1)))
      }
      return buildCalendarData({
        schedules,
        runs,
        startDate,
        nowMs: n,
        ...(options.siteFilter !== undefined ? { siteFilter: options.siteFilter } : {}),
        ...(options.toolFilter !== undefined ? { toolFilter: options.toolFilter } : {}),
      })
    }
    if (options.workspaceId)
      return workspaceQuery(db, actor, options.workspaceId, CalendarResponse, (tx, scope) =>
        load(tx, [scope]),
      )
    return db.read(actor, async (tx) => load(tx, await organizationScopes(tx, options.organizationId)))
  }

  return { listWorkspaceSchedules, listOrganizationSchedules, getSchedule, costPreview, getCalendar }
}
