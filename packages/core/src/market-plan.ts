import { isDeepStrictEqual } from 'node:util'
import {
  MarketPlan,
  referringFilters,
  marketObstacle,
  type MarketSelection,
  type QuoteMarket,
} from '@crawlfoundry/contracts/market-library'
import { marketNames } from '@crawlfoundry/contracts/market-domain'
import {
  defaultHistoryMonths,
  reportFits,
  reportRowLimit,
  type MarketReport,
} from '@crawlfoundry/contracts/market-reports'
import { fetchable, targetKey } from '@crawlfoundry/contracts/market-target'
import { hasTarget } from '@crawlfoundry/contracts/target-report'
import { isLinkLogin } from './connect-relay/account.ts'
import { Fault } from './fault.ts'
import { digest } from './digest.ts'
import { marketPrice } from './providers/dataforseo-config.ts'
import { markupPercent } from './wallet-purchase.ts'
import { targetRequest } from './providers/dataforseo-target.ts'
import { supplierScope, type MarketSupplier } from './providers/market-supplier.ts'

type Part = Pick<MarketPlan, 'position' | 'lost' | 'linkScope'>
// Changing pages, report periods or views cannot bypass an outstanding purchase.
// Each module, including each compared rival, has its own outstanding purchase.
function purchaseKey(
  { kind, domain, market }: MarketSelection,
  global: boolean,
  report?: MarketReport,
  part: Part = {},
) {
  const scope = kind === 'marketLinks' && global ? 'global' : market
  // Every page of a list is a purchase of its own.
  const next = part.position ? [part.position] : []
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
            ...(report.target ? [targetKey(report.target)] : []),
            ...next,
          ]
        : [
            kind,
            domain,
            scope,
            ...(part.lost ? ['lost'] : []),
            ...(part.linkScope ? [part.linkScope] : []),
            ...next,
          ],
    ),
  )
}

// Keep the active offer tied to its source. With no offer, search both authorized
// histories for backlinks, without treating any regional data as worldwide.
export function receiptKeys(selection: MarketSelection, supplier?: MarketSupplier) {
  // A purchase started before www. was left out keeps the key of that name.
  return marketNames(selection.domain).flatMap((domain) => {
    const target = { ...selection, domain }
    const keys = [purchaseKey(target, !!supplier?.dataforseo)]
    if (!supplier && selection.kind === 'marketLinks') keys.push(purchaseKey(target, true))
    return keys
  })
}
export function unavailable(
  selection: MarketSelection,
  c: MarketSupplier,
  day = new Date().toISOString().slice(0, 10),
) {
  if (!c.dataforseo) return undefined
  if (selection.from > day || selection.to < day) return 'period' as const
  return marketObstacle(selection)
}

// Modules are limited to a direct account and the bound simulation.
export function canVary(c: MarketSupplier) {
  return !!c.dataforseo || c.simulated
}

// Default quantity of an order below the operator cap. Organic ranked keywords
// feed the domain overview and competition, so they default to 500 keywords.
// Six year-over-year pairs need eighteen months. Daily series cover the longest period and the
// one before it. Whole backlink lists default to 1000 rows.
export function standardRows(kind: MarketSelection['kind'], report?: MarketReport) {
  const type = report?.type
  if (
    kind === 'marketLinks' &&
    (!type || ['referrers', 'anchors', 'linkPages', 'linkGap'].includes(type))
  )
    return 1000
  if (!type) return kind === 'domainSnapshot' ? 500 : 100
  if (type === 'history' || type === 'linkHistory') return defaultHistoryMonths[type]
  if (type === 'linkDays' || type === 'linkChanges') return 960
  if (type === 'rivals' && report.domains) return report.domains.length
  if (type === 'targetKeywords') return 500
  return 100
}

// First and last month (YYYY-MM) a monthly history of the profile already holds.
export type StoredMonths = { first: string; last: string }
const monthIndex = (month: string) => {
  const [year, number] = month.split('-').map(Number) as [number, number]
  return year * 12 + number - 1
}
// A monthly history whose stored months reach back to the start of the wanted
// window only buys the months after its newest one, at least the newest month
// so a refresh renews it. Otherwise the whole window is bought.
export function historyRows(rows: number, day: string, stored?: StoredMonths) {
  if (!stored) return rows
  const last = monthIndex(day.slice(0, 7)) - 1
  if (monthIndex(stored.first) > last - rows + 1) return rows
  return Math.max(1, Math.min(rows, last - monthIndex(stored.last)))
}

// Only link lists continue. Every other delivery is complete in one answer.
const continues = ({ kind }: MarketSelection, report?: MarketReport) =>
  kind === 'marketLinks' && (!report || ['referrers', 'anchors', 'linkPages'].includes(report.type))

function linkRequest(scope?: string): Pick<MarketPlan, 'filters' | 'mode'> {
  if (!scope) return {}
  return scope === 'one_per_domain' ? { mode: scope } : { filters: referringFilters(scope) }
}

type Terms = Pick<QuoteMarket, 'selection' | 'refresh' | 'rows' | 'report'> &
  Part &
  Pick<MarketPlan, 'order' | 'filters' | 'mode'>
type Passed = Pick<MarketPlan, 'order' | 'filters' | 'mode'>
const passed = ({ order, filters, mode }: Passed) => ({
  ...(order && { order }),
  ...(filters && { filters }),
  ...(mode && { mode }),
})
// Linked installations use the relay account without a local wallet.
export const lossesUnavailable = (c: MarketSupplier | undefined) =>
  c?.wallet?.channel === 'connect' || (!!c?.dataforseo && isLinkLogin(c.dataforseo.login))

function validateOptions(
  { selection, report, position, lost, linkScope }: Pick<Terms, 'selection' | 'report'> & Part,
  c: MarketSupplier,
) {
  if (report?.type === 'lostKeywords' && lossesUnavailable(c))
    throw new Fault('not_configured', { fields: [{ path: 'report.type', issue: 'lost_keywords' }] })
  if (!reportFits(selection.kind, report)) throw new Fault('invalid_request')
  if ((report || position || lost || linkScope) && !canVary(c)) throw new Fault('unavailable')
  if (lost && (selection.kind !== 'marketLinks' || report)) throw new Fault('invalid_request')
  if (position && (!continues(selection, report) || (position.token && report)))
    throw new Fault('invalid_request')
}

export function terms(
  { selection, refresh, rows: requested, report, position, lost, linkScope, ...rest }: Terms,
  c: MarketSupplier,
  day = new Date().toISOString().slice(0, 10),
  stored?: StoredMonths,
) {
  const rate = c[selection.kind]
  if (!rate) throw new Fault('unavailable')
  validateOptions({ selection, report, position, lost, linkScope }, c)
  const limit = report ? reportRowLimit(report.type, rate.rows, day) : rate.rows
  if (limit < 1) throw new Fault('unavailable')
  // A fixed gateway offer always orders its configured rows.
  const wanted =
    requested ?? (canVary(c) ? Math.min(limit, standardRows(selection.kind, report)) : limit)
  const monthly = report?.type === 'history' || report?.type === 'linkHistory'
  const rows = monthly && canVary(c) ? historyRows(wanted, day, stored) : wanted
  if (rows > limit || (!canVary(c) && rows !== rate.rows)) throw new Fault('invalid_request')
  // The direct price follows the approved quantity. A simulation keeps its fixed ceiling.
  const channel = c.wallet?.channel
  const price =
    c.dataforseo && marketPrice(selection.kind, rows, c.dataforseo.eurPerUsd, report?.type, channel)
  return MarketPlan.parse({
    selection: { ...selection, page: 1 },
    refresh,
    host: new URL(c.origin).hostname,
    simulated: c.simulated,
    scope: supplierScope(c),
    key: purchaseKey(selection, !!c.dataforseo, report, { position, lost, linkScope }),
    grantId: c.grantId,
    rows,
    maximumCents: price ? price.maximumCents : rate.maximumCents,
    ...(price && { pricing: price.pricing }),
    ...(report && { report }),
    ...(channel && { wallet: { channel, markupPercent: markupPercent[channel] } }),
    ...(position && { position }),
    ...(lost && { lost }),
    ...(linkScope && { linkScope }),
    ...linkRequest(linkScope),
    // Only passed on, so an order that waits keeps the request it was approved with.
    ...passed(rest),
    priceVersion: c.priceVersion,
    dailyBudgetCents: c.dailyBudgetCents,
    validUntil: c.validUntil,
  })
}
// What a new order freezes beyond the wishes of the buyer.
export function frozen({ selection, report }: Terms, c: MarketSupplier) {
  if (!c.dataforseo) return {}
  // The list of a whole domain asks for the keywords with the most traffic, like its parts.
  if (!report && selection.kind === 'domainSnapshot') return { order: 'traffic' as const }
  if (!report && selection.kind === 'marketLinks') return { order: 'strength' as const }
  if (!report?.target || !hasTarget(report.type)) return {}
  if (!fetchable(report.target)) throw new Fault('invalid_request')
  return targetRequest(report.type, selection.domain, report.target)
}
// Lists of a part of a domain that are on sale. The supplier has not confirmed their filters
// yet, so each kind joins with its first test fetch.
export const openTargets: ReadonlySet<string> = new Set()
// The terms of every new request: preview, offer and schedule. Orders that exist are
// checked with their own plan (validateMarketPlan).
export function freshTerms(request: Terms, c: MarketSupplier, day?: string, stored?: StoredMonths) {
  const type = request.report?.type
  if (type && hasTarget(type) && !openTargets.has(type)) throw new Fault('unavailable')
  return terms({ ...request, ...frozen(request, c) }, c, day, stored)
}
export function validateMarketPlan(plan: MarketPlan, config: MarketSupplier) {
  try {
    return !!config[plan.selection.kind] && isDeepStrictEqual(plan, terms(plan, config))
  } catch {
    return false
  }
}
