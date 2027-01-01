import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { reportRowLimit } from '@crawlfoundry/contracts/market-reports'
import { MarketSelection, type MarketPlan } from '@crawlfoundry/contracts/market-library'
import type { ScheduleRhythm } from '@crawlfoundry/contracts/automation'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { automation, settings, type Scope, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { checkEven } from './automation-schedule.ts'
import { canVary, freshTerms, unavailable } from './market-plan.ts'
import type { MarketSupplier, SupplierScope } from './providers/market-supplier.ts'

// The link supplier of one website for scheduled checks (providerHub.lookupMarket).
export type MarketLookup = (s: SupplierScope) => MarketSupplier | undefined
type Target = { domain: string; market: Market['market']; language: Market['language'] }

const report = { type: 'referrers' } as const

function lists(
  s: SupplierScope,
  { domain, market, language }: Target,
  getMarket: MarketLookup | undefined,
  lostLinks: boolean,
  nowMs = Date.now(),
): MarketPlan[] | null {
  const supplier = getMarket?.(s)
  if (
    !supplier?.marketLinks ||
    !canVary(supplier) ||
    supplier.validUntil <= nowMs ||
    supplier.workspaceId !== s.site ||
    supplier.organizationId !== s.org ||
    supplier.customerId !== s.customer
  )
    return null
  const day = new Date(nowMs).toISOString().slice(0, 10)
  // Parsed like an order from the page. The purchase key depends on the field order.
  const selection = MarketSelection.parse({
    kind: 'marketLinks',
    domain: marketDomain(domain),
    market: { market, language, device: 'desktop', engine: 'google', location: null },
    from: day,
    to: day,
    page: 1,
  })
  if (unavailable(selection, supplier, day)) return null
  const rows = reportRowLimit(report.type, supplier.marketLinks.rows, day)
  if (rows < 1) return null
  const request = { selection, refresh: true, rows }
  const plans: MarketPlan[] = [freshTerms({ ...request, report }, supplier, day)]
  if (lostLinks) plans.push(freshTerms({ ...request, lost: true }, supplier, day))
  return plans
}

export function linkTerms(
  s: SupplierScope,
  target: Target,
  getMarket: MarketLookup | undefined,
  nowMs = Date.now(),
) {
  return lists(s, target, getMarket, false, nowMs)?.[0] ?? null
}

export async function linkEstimate(
  tx: Tx,
  scope: Scope,
  getMarket: MarketLookup | undefined,
  lostLinks = false,
) {
  const { market, language } = await settings.preferences(tx, scope)
  return lists(scope, { domain: scope.domain, market, language }, getMarket, lostLinks)
}

export async function linkPlans(
  tx: Tx,
  schedule: Pick<automation.DueSchedule, 'id' | 'workspaceId' | 'organizationId' | 'scope'>,
  nowMs: number,
  getMarket: MarketLookup | undefined,
) {
  const target = await automation.linkTarget(tx, schedule.id)
  if (!target) return null
  const scope = { site: schedule.workspaceId, org: schedule.organizationId, customer: target.customerId }
  const lost = schedule.scope.kind === 'links' && !!schedule.scope.lostLinks
  return lists(scope, target, getMarket, lost, nowMs)
}

// A website needs one check, a second one would buy the same list.
export async function checkLinkSchedule(
  tx: Tx,
  scope: Scope,
  rhythm: ScheduleRhythm,
  except: string | null,
  monthStart: number,
  monthEnd: number,
) {
  checkEven(rhythm)
  const others = await automation.listSchedules(tx, scope, monthStart, monthEnd)
  if (others.some((other) => other.id !== except && other.toolKind === 'links'))
    throw new Fault('conflict', { reason: 'schedule_exists' })
}
