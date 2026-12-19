import { isDeepStrictEqual } from 'node:util'
import {
  MarketPlan,
  type MarketSelection,
  type QuoteMarket,
} from '@crawlfoundry/contracts/market-library'
import { reportFits, reportRowLimit, type MarketReport } from '@crawlfoundry/contracts/market-reports'
import { Fault } from './fault.ts'
import { digest } from './digest.ts'
import { marketPrice } from './providers/dataforseo-config.ts'
import { supplierScope, type MarketSupplier } from './providers/market-supplier.ts'

// Changing pages, report periods or views cannot bypass an outstanding purchase.
// Each module, including each compared rival, has its own outstanding purchase.
function purchaseKey({ kind, domain, market }: MarketSelection, global: boolean, report?: MarketReport) {
  const scope = kind === 'marketLinks' && global ? 'global' : market
  return digest(
    JSON.stringify(
      report
        ? [
            kind,
            domain,
            scope,
            report.type,
            report.rival ?? null,
            ...(report.domains ? [report.domains] : []),
          ]
        : [kind, domain, scope],
    ),
  )
}

// Keep the active offer tied to its source. With no offer, search both authorized
// histories for backlinks, without treating any regional data as worldwide.
export function receiptKeys(selection: MarketSelection, supplier?: MarketSupplier) {
  const keys = [purchaseKey(selection, !!supplier?.dataforseo)]
  if (!supplier && selection.kind === 'marketLinks') keys.push(purchaseKey(selection, true))
  return keys
}
export function unavailable(
  selection: MarketSelection,
  c: MarketSupplier,
  day = new Date().toISOString().slice(0, 10),
) {
  if (!c.dataforseo) return undefined
  if (selection.domain.startsWith('www.')) return 'domain' as const
  if (selection.from > day || selection.to < day) return 'period' as const
  if (selection.kind === 'domainSnapshot') {
    if (selection.market.location !== null) return 'area' as const
    if (selection.market.device !== 'desktop') return 'device' as const
  }
  return undefined
}

// Modules are limited to a direct account and the bound simulation.
export function canVary(c: MarketSupplier) {
  return !!c.dataforseo || c.simulated
}

// Default quantity of an order below the operator cap. Organic ranked keywords
// feed the domain overview and competition, so they default to 500 keywords.
// History covers twelve months. Daily series cover the longest period and the
// one before it. Other lists keep their earlier standard of 100 rows.
export function standardRows(kind: MarketSelection['kind'], report?: MarketReport) {
  const type = report?.type
  if (!type) return kind === 'domainSnapshot' ? 500 : 100
  if (type === 'history' || type === 'linkHistory') return 12
  if (type === 'linkDays' || type === 'linkChanges') return 960
  if (type === 'rivals' && report.domains) return report.domains.length
  return 100
}

type Terms = Pick<QuoteMarket, 'selection' | 'refresh' | 'rows' | 'report'>
export function terms(
  { selection, refresh, rows: requested, report }: Terms,
  c: MarketSupplier,
  day = new Date().toISOString().slice(0, 10),
) {
  const rate = c[selection.kind]
  if (!rate) throw new Fault('unavailable')
  if (!reportFits(selection.kind, report)) throw new Fault('invalid_request')
  if (report && !canVary(c)) throw new Fault('unavailable')
  const limit = report ? reportRowLimit(report.type, rate.rows, day) : rate.rows
  if (limit < 1) throw new Fault('unavailable')
  // A fixed gateway offer always orders its configured rows.
  const rows = requested ?? (canVary(c) ? Math.min(limit, standardRows(selection.kind, report)) : limit)
  if (rows > limit || (!canVary(c) && rows !== rate.rows)) throw new Fault('invalid_request')
  // The direct price follows the approved quantity. A simulation keeps its fixed ceiling.
  const price = c.dataforseo && marketPrice(selection.kind, rows, c.dataforseo.eurPerUsd, report?.type)
  return MarketPlan.parse({
    selection: { ...selection, page: 1 },
    refresh,
    host: new URL(c.origin).hostname,
    simulated: c.simulated,
    scope: supplierScope(c),
    key: purchaseKey(selection, !!c.dataforseo, report),
    grantId: c.grantId,
    rows,
    maximumCents: price ? price.maximumCents : rate.maximumCents,
    ...(price && { pricing: price.pricing }),
    ...(report && { report }),
    priceVersion: c.priceVersion,
    dailyBudgetCents: c.dailyBudgetCents,
    validUntil: c.validUntil,
  })
}
export function validateMarketPlan(plan: MarketPlan, config: MarketSupplier) {
  try {
    return !!config[plan.selection.kind] && isDeepStrictEqual(plan, terms(plan, config))
  } catch {
    return false
  }
}
