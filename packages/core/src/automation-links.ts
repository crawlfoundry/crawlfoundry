import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { reportRowLimit } from '@crawlfoundry/contracts/market-reports'
import { MarketSelection, type MarketPlan } from '@crawlfoundry/contracts/market-library'
import type { ScheduleRhythm } from '@crawlfoundry/contracts/automation'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { automation, settings, type Scope, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { canVary, terms, unavailable } from './market-plan.ts'
import type { MarketSupplier, SupplierScope } from './providers/market-supplier.ts'

// The link supplier of one website for scheduled checks (providerHub.lookupMarket).
export type MarketLookup = (s: SupplierScope) => MarketSupplier | undefined
type Target = { domain: string; market: Market['market']; language: Market['language'] }

const report = { type: 'referrers' } as const

// One check buys the longest list of referring domains the installation allows. Only a
// complete list can prove a loss, and unused rows are not charged.
export function linkTerms(
  s: SupplierScope,
  { domain, market, language }: Target,
  getMarket: MarketLookup | undefined,
  nowMs = Date.now(),
): MarketPlan | null {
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
  return rows < 1 ? null : terms({ selection, refresh: true, rows, report }, supplier, day)
}

export async function linkEstimate(tx: Tx, scope: Scope, getMarket: MarketLookup | undefined) {
  const { market, language } = await settings.preferences(tx, scope)
  return linkTerms(scope, { domain: scope.domain, market, language }, getMarket)
}

export async function linkPlans(
  tx: Tx,
  schedule: Pick<automation.DueSchedule, 'id' | 'workspaceId' | 'organizationId'>,
  nowMs: number,
  getMarket: MarketLookup | undefined,
) {
  const target = await automation.linkTarget(tx, schedule.id)
  if (!target) return null
  const scope = { site: schedule.workspaceId, org: schedule.organizationId, customer: target.customerId }
  const plan = linkTerms(scope, target, getMarket, nowMs)
  return plan && [plan]
}

// Weekly on one day or monthly on a day every month has, so each check has the same distance
// to its predecessor. A website needs one check, a second one would buy the same list.
export async function checkLinkSchedule(
  tx: Tx,
  scope: Scope,
  rhythm: ScheduleRhythm,
  except: string | null,
  monthStart: number,
  monthEnd: number,
) {
  const { frequency, weekdays, monthDay } = rhythm
  const even =
    (frequency === 'weekly' && (weekdays?.length ?? 1) === 1) ||
    (frequency === 'monthly' && (monthDay ?? 1) <= 28)
  if (!even) throw new Fault('invalid_request')
  const others = await automation.listSchedules(tx, scope, monthStart, monthEnd)
  if (others.some((other) => other.id !== except && other.toolKind === 'links'))
    throw new Fault('conflict')
}
