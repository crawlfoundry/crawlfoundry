import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  type AutomationRunRecord,
  AutomationSchedule,
  CalendarResponse,
  type ScheduleId,
  ScheduleListResponse,
  type ScheduleScope,
  type UnifiedScheduleRow,
} from '@crawlfoundry/contracts/automation'
import {
  automation,
  bind,
  listScopes,
  sessionScope,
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
  toIsoDate,
  zonedParts,
} from './automation-schedule.ts'
import type { MarketLookup } from './automation-links.ts'
import type { RateLookup } from './automation-runs.ts'
import type { VisibilityLookup } from './automation-visibility.ts'
import type { VisibilityService } from './visibility-runs.ts'

export async function organizationScopes(tx: Tx, organizationId?: OrganizationId): Promise<Scope[]> {
  const all = await listScopes(tx)
  if (!organizationId) return all
  const matching = all.filter((s) => s.org === organizationId)
  if (matching.length === 0) throw new Fault('not_found')
  return matching
}

export function siteAuditPlans(rows: UnifiedScheduleRow[]): automation.AuditPlan[] {
  return rows.flatMap((row) =>
    row.toolKind === 'audit' && row.state === 'active'
      ? [{ id: row.id, rhythm: row.automationSchedule?.rhythm ?? null, nextRunAt: row.nextRunAt }]
      : [],
  )
}

// The account limit covers the active plans of all its websites.
export function plannedRuns(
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

// The installation pays its supplier directly, so nothing leaves the wallet.
export async function paidOutside(
  tx: Tx,
  scope: Scope,
  config: ScheduleScope,
  look: {
    getRates?: RateLookup | undefined
    getMarket?: MarketLookup | undefined
    getVisibility?: VisibilityLookup | undefined
  },
) {
  if (config.kind === 'tracking' || config.kind === 'metrics')
    return look.getRates?.(scope)?.channel === 'selfhost'
  if (config.kind === 'links') {
    // What Crawl Foundry Cloud sells comes from the same supplier and is paid from the balance.
    const market = look.getMarket?.(scope)
    return market?.simulated === false && !market.wallet
  }
  if (config.kind !== 'visibility') return false
  return (await look.getVisibility?.(tx, scope, config.providers))?.terms.payer !== 'wallet'
}

export function missingKeywords(): Pick<UnifiedScheduleRow, 'expectedRunCents' | 'missing'> {
  return {
    expectedRunCents: null,
    missing: [
      {
        fields: ['expectedRunCents'],
        reason: 'not_found',
        next: 'All keywords of this schedule were deleted. Choose new ones with schedules_save or delete the schedule.',
      },
    ],
  }
}

export function automationViews(db: Database, visibilityPrices?: VisibilityService['schedulePrices']) {
  const schedulesFor = (tx: Tx, scope: Scope, startMs: number, endMs: number) =>
    automation.listUnifiedSchedules(tx, scope, startMs, endMs, visibilityPrices?.())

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
      for (const row of rows) {
        const config = row.automationSchedule?.scope
        if (config?.kind === 'tracking') {
          const keywords = await automation.loadTrackingKeywordsForSchedule(tx, scope.site, config)
          if (!keywords.length) Object.assign(row, missingKeywords())
        }
        items.push(row)
      }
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
    const owned = options.siteFilter === 'mine'
    if (owned && options.workspaceId) throw new Fault('invalid_request')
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
        ...(!owned && options.siteFilter !== undefined ? { siteFilter: options.siteFilter } : {}),
        ...(options.toolFilter !== undefined ? { toolFilter: options.toolFilter } : {}),
      })
    }
    if (options.workspaceId)
      return workspaceQuery(db, actor, options.workspaceId, CalendarResponse, (tx, scope) =>
        load(tx, [scope]),
      )
    return db.read(actor, async (tx) => {
      const scopes = await organizationScopes(tx, options.organizationId)
      if (!owned) return load(tx, scopes)
      const { directory } = await sessionScope(tx, 'revisions')
      const owners = new Set(
        directory.organizations.filter((o) => o.role === 'owner').map((o) => o.organizationId),
      )
      return load(
        tx,
        scopes.filter((s) => owners.has(s.org)),
      )
    })
  }

  return { listWorkspaceSchedules, listOrganizationSchedules, getSchedule, getCalendar }
}
