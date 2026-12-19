import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { ownerOf } from '@crawlfoundry/contracts/documents'
import { QuoteMarket, type MarketSelection } from '@crawlfoundry/contracts/market-library'
import { ConfirmMarket, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { reportRowLimit } from '@crawlfoundry/contracts/market-reports'
import { marketKey } from '@crawlfoundry/contracts/domain-profile'
import {
  admissions,
  domainProfile,
  modules,
  marketOrders as orders,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault, workspaceCommand, resolveScope } from './access.ts'
import { moduleCommand } from './modules.ts'
import {
  canVary,
  receiptKeys,
  terms,
  unavailable,
  validateMarketPlan,
  type StoredMonths,
} from './market-plan.ts'
import { supplierFor, type SupplierSource } from './providers/market-supplier.ts'

function current(s: Scope, selection: MarketSelection, source?: SupplierSource) {
  const c = supplierFor(source, s)
  return c &&
    c.organizationId === s.org &&
    c.customerId === s.customer &&
    c.workspaceId === s.site &&
    c.validUntil > Date.now() &&
    c[selection.kind]
    ? c
    : undefined
}
export async function purchasing(
  tx: Tx,
  s: Scope,
  selection: MarketSelection,
  supplier?: SupplierSource,
) {
  if (!(await settings.preferences(tx, s)).canManage) return {}
  const c = current(s, selection, supplier)
  const order = await orders.latest(tx, s, receiptKeys(selection, c), selection.kind)
  if (order?.documentDate && (order.documentDate < selection.from || order.documentDate > selection.to))
    order.documentId = null
  const rate = c?.[selection.kind]
  return {
    ...(c && {
      purchase: {
        host: new URL(c.origin).hostname,
        simulated: c.simulated,
        ...(c.dataforseo && { direct: true as const, unavailable: unavailable(selection, c) }),
        ...(rate && canVary(c) && { maxRows: rate.rows }),
      },
    }),
    ...(order && { order }),
  }
}
// The months a monthly history of the customer's profile already holds. A quote
// then only buys the months after them (historyRows).
export async function storedMonths(
  tx: Tx,
  s: Scope,
  input: Pick<QuoteMarket, 'selection' | 'report'>,
  supplier?: SupplierSource,
): Promise<StoredMonths | undefined> {
  const type = input.report?.type
  if (type !== 'history' && type !== 'linkHistory') return undefined
  const config = current(s, input.selection, supplier)
  if (!config || !canVary(config)) return undefined
  const market = type === 'linkHistory' ? 'global' : marketKey(input.selection.market)
  return domainProfile.months(tx, s, input.selection.domain, type, market, config.simulated)
}
// The binding maximum and rows of one module as a fresh quote would state them,
// without creating an offer. Undefined when nothing can be bought.
export function previewMarket(
  s: Scope,
  input: QuoteMarket,
  supplier?: SupplierSource,
  stored?: StoredMonths,
) {
  const request = QuoteMarket.parse(input)
  const config = current(s, request.selection, supplier)
  const rate = config?.[request.selection.kind]
  if (!config || !rate || unavailable(request.selection, config)) return undefined
  // Wanted rows stay within the offer. A fixed offer always sells its own row count.
  const day = new Date().toISOString().slice(0, 10)
  const limit = request.report ? reportRowLimit(request.report.type, rate.rows, day) : rate.rows
  const rows = request.rows === undefined || !canVary(config) ? undefined : Math.min(request.rows, limit)
  try {
    const plan = terms({ ...request, rows }, config, day, stored)
    return { rows: plan.rows, maximumCents: plan.maximumCents, direct: !!config.dataforseo }
  } catch {
    return undefined
  }
}
export function quoteMarket(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: QuoteMarket,
  supplier?: SupplierSource,
) {
  const request = QuoteMarket.parse(input)
  return moduleCommand(ownerOf[request.selection.kind], db, actor, site, async (tx, s) => {
    if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
    const config = current(s, request.selection, supplier)
    if (!config || unavailable(request.selection, config)) throw new Fault('unavailable')
    const stored = await storedMonths(tx, s, request, supplier)
    const plan = terms(request, config, undefined, stored)
    const offer = await orders.offer(tx, s, plan)
    if (offer === 'quotes_open') throw new Fault('quotes_open')
    if (!offer) throw new Fault('limit_reached')
    return plan.pricing && offer.maximumCents
      ? MarketQuote.parse({ ...offer, pricing: plan.pricing })
      : offer
  })
}
export async function buyMarket(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ConfirmMarket,
  supplier?: SupplierSource,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const consent = ConfirmMarket.parse(input)
  const hash = digest(JSON.stringify([site, 'market.order', consent]))
  const order = await workspaceCommand(db, actor, site, async (tx, s, queue) => {
    const prior = await orders.request(tx, s, consent.id, hash)
    if (!prior) throw new Fault('conflict')
    if (prior.denied) return null
    const { plan } = prior
    if (!prior.replay) await admissions.lockResources(tx, s, Date.now)
    await modules.lock(tx, s, ownerOf[plan.selection.kind])
    const scope = await resolveScope(tx, site, 'start')
    if (
      scope.stamp !== s.stamp ||
      scope.org !== s.org ||
      scope.customer !== s.customer ||
      scope.binding !== s.binding
    )
      throw new Fault('forbidden')
    if (!prior.replay) {
      const config = current(s, plan.selection, supplier)
      if (
        !config ||
        unavailable(plan.selection, config) ||
        !validateMarketPlan(plan, config) ||
        plan.pricing?.externalUsd !== consent.externalUsd
      )
        throw new Fault('conflict')
      const state = await orders.accept(tx, s, consent)
      if (state === 'conflict') throw new Fault('conflict')
      if (state === 'denied') return null
      await orders.enqueue(tx, queue, s, consent.id)
    }
    const value = await orders.latest(tx, s, [plan.key], plan.selection.kind, consent.id)
    if (!value) throw new Fault('forbidden')
    return value
  })
  if (!order) throw new Fault('limit_reached')
  return order
}
