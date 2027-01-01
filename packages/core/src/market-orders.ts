import { isDeepStrictEqual } from 'node:util'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { directStartCents } from '@crawlfoundry/contracts/backlinks'
import { directPurchaseCents } from '@crawlfoundry/contracts/competitors'
import { ownerOf } from '@crawlfoundry/contracts/documents'
import {
  QuoteMarket,
  type MarketPlan,
  type MarketSelection,
} from '@crawlfoundry/contracts/market-library'
import { ConfirmMarket, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { marketNames } from '@crawlfoundry/contracts/market-domain'
import { reportRowLimit } from '@crawlfoundry/contracts/market-reports'
import { marketKey } from '@crawlfoundry/contracts/domain-profile'
import type { Blocked } from '@crawlfoundry/contracts/cancellation'
import {
  agentPurchases,
  admissions,
  domainProfile,
  modules,
  marketOrders as orders,
  settings,
  spendLimits,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault, requireBuyer, resolveScope, workspaceCommand } from './access.ts'
import { checkQuietPurchase } from './account.ts'
import { requireMarketService } from './market-service.ts'
import { moduleCommand } from './modules.ts'
import {
  canVary,
  freshTerms,
  receiptKeys,
  unavailable,
  validateMarketPlan,
  type StoredMonths,
} from './market-plan.ts'
import { supplierFor, type MarketSupplier, type SupplierSource } from './providers/market-supplier.ts'
import { limitCode } from './spending.ts'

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
// A data provider is set up for this website and kind of purchase.
export function supplierReady(s: Scope, kind: MarketSelection['kind'], supplier?: SupplierSource) {
  const c = supplierFor(supplier, s)
  return (
    !!c &&
    c.organizationId === s.org &&
    c.customerId === s.customer &&
    c.workspaceId === s.site &&
    c.validUntil > Date.now() &&
    !!c[kind]
  )
}
// Why the person cannot buy here. Without a data provider only the operator of
// the installation can help: it may set it up in place, everyone else asks it.
export async function blockedState(
  tx: Tx,
  s: Scope,
  canBuy: boolean,
  ready: boolean,
): Promise<Blocked | null> {
  if (!ready) {
    const { operator } = await settings.providerContact(tx, s)
    return {
      reason: 'provider',
      canSetUp: operator,
      contact: operator ? null : await settings.blockedContact(tx, s, 'provider'),
    }
  }
  if (canBuy) return null
  return { reason: 'rights', canSetUp: false, contact: await settings.blockedContact(tx, s, 'rights') }
}
export async function purchasing(
  tx: Tx,
  s: Scope,
  selection: MarketSelection,
  supplier?: SupplierSource,
) {
  if (!(await settings.preferences(tx, s)).canBuy) return {}
  const c = current(s, selection, supplier)
  const order = await orders.latest(tx, s, receiptKeys(selection, c), selection.kind)
  if (order?.documentDate && (order.documentDate < selection.from || order.documentDate > selection.to))
    order.documentId = null
  const rate = c?.[selection.kind]
  const direct = c?.dataforseo && !c.wallet && !(await agentPurchases.throughConnect(tx))
  return {
    ...(c && {
      purchase: {
        host: new URL(c.origin).hostname,
        simulated: c.simulated,
        ...(direct && { direct: true as const }),
        ...(c.dataforseo && { unavailable: unavailable(selection, c) }),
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
// Compare the entire normalized plan, including the exact USD ceiling, FX rate,
// supplier account, simulation mode and daily limit. This never grants consent.
function previewId(s: Scope, plan: MarketPlan) {
  return digest(JSON.stringify([s.site, s.org, s.customer, s.binding, s.stamp, plan]))
}

// The terms a quote would freeze now, without creating an offer. Undefined when nothing can be
// bought.
export function currentTerms(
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
    return {
      plan: freshTerms({ ...request, rows }, config, day, stored),
      direct: !!config.dataforseo && !config.wallet,
    }
  } catch {
    return undefined
  }
}
// The binding maximum and rows of one module as such a quote states them.
export function previewMarket(...input: Parameters<typeof currentTerms>) {
  const terms = currentTerms(...input)
  if (!terms) return undefined
  const { plan, direct } = terms
  return {
    rows: plan.rows,
    maximumCents: plan.maximumCents,
    direct,
    previewId: previewId(input[0], plan),
  }
}
export function marketOffer(s: Scope, plan: MarketPlan, offer: MarketQuote, preview?: string) {
  if (!offer.maximumCents) return offer
  // Only attest the plan if the database returned that exact paid offer.
  if (
    offer.kind !== plan.selection.kind ||
    offer.domain !== plan.selection.domain ||
    !isDeepStrictEqual(offer.report, plan.report) ||
    offer.host !== plan.host ||
    offer.simulated !== plan.simulated ||
    offer.priceVersion !== plan.priceVersion ||
    offer.maximumCents !== plan.maximumCents ||
    offer.rows !== plan.rows ||
    (offer.pricing && !isDeepStrictEqual(offer.pricing, plan.pricing))
  )
    throw new Fault('conflict')
  return MarketQuote.parse({
    ...offer,
    ...(!plan.simulated && {
      payer: plan.wallet?.channel === 'connect' ? 'connect' : plan.wallet ? 'wallet' : 'supplier',
    }),
    // Paid from the balance, the buyer sees the price and never our purchase.
    ...(plan.pricing && !plan.wallet && { pricing: plan.pricing }),
    ...(preview && { matchesPreview: preview === previewId(s, plan) }),
  })
}
// Data or an open purchase saved under the www name of the same target costs nothing again.
async function earlierOffer(tx: Tx, s: Scope, request: QuoteMarket, config: MarketSupplier) {
  const { selection } = request
  const domain = marketNames(selection.domain)[1]
  if (!domain) return undefined
  const plan = freshTerms({ ...request, selection: { ...selection, domain } }, config)
  const offer = await orders.reuse(tx, s, plan)
  return offer && { ...offer, domain: selection.domain }
}
export function quoteMarket(...input: Parameters<typeof quoteMarketList>) {
  return quoteMarketList(...input).then(({ quote }) => quote)
}

// Only the bundle calculation needs the unredacted coverage of each list.
export function quoteMarketList(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: QuoteMarket,
  supplier?: SupplierSource,
) {
  const request = QuoteMarket.parse(input)
  return moduleCommand(ownerOf[request.selection.kind], db, actor, site, async (tx, s) => {
    if (!(await settings.preferences(tx, s)).canBuy) throw new Fault('forbidden')
    const config = current(s, request.selection, supplier)
    if (!config) throw new Fault('not_configured')
    // Purchasable here, but not for this domain, area or period.
    if (unavailable(request.selection, config)) throw new Fault('unavailable')
    await requireMarketService(db, tx)
    const stored = await storedMonths(tx, s, request, supplier)
    const plan = freshTerms(request, config, undefined, stored)
    const saved = await earlierOffer(tx, s, request, config)
    if (saved) return { quote: saved, coverageCents: saved.availableCents }
    const offer = await orders.offer(tx, s, plan)
    if (offer === 'quotes_open') throw new Fault('quotes_open')
    // Its sale is switched off or no agreement covers it.
    if (offer === 'closed') throw new Fault('not_configured')
    if (!offer) throw new Fault(await limitCode(tx, plan.maximumCents))
    const quote = marketOffer(s, plan, offer, request.previewId)
    const { limit, blocked } = await spendLimits.purchase(
      tx,
      s,
      quote.maximumCents,
      ownerOf[request.selection.kind],
    )
    // Keep the numeric coverage field for older callers without disclosing a private remainder.
    const availableCents =
      limit?.remainingCents === null
        ? quote.availableCents >= quote.maximumCents
          ? quote.maximumCents
          : 0
        : quote.availableCents
    return {
      quote: MarketQuote.parse({ ...quote, availableCents, limit, blocked: blocked ? 'limit' : null }),
      coverageCents: quote.availableCents,
    }
  })
}
export async function buyMarket(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ConfirmMarket,
  supplier?: SupplierSource,
  quietCents?: number,
  kind?: MarketSelection['kind'],
) {
  requireBuyer(actor)
  const consent = ConfirmMarket.parse(input)
  // The entry it is listed under is no part of what was approved.
  const approved = { ...consent }
  delete approved.bundle
  const hash = digest(JSON.stringify([site, 'market.order', approved]))
  let refusal: Awaited<ReturnType<typeof limitCode>> = 'limit_reached'
  const order = await workspaceCommand(db, actor, site, async (tx, s, queue) => {
    const prior = await orders.request(tx, s, consent.id, hash)
    if (!prior || (kind && prior.plan.selection.kind !== kind)) throw new Fault('conflict')
    if (prior.denied) return null
    if (!prior.replay) await requireMarketService(db, tx)
    const { plan } = prior
    if (!prior.replay && quietCents !== undefined)
      await checkQuietPurchase(
        tx,
        quietCents,
        plan.maximumCents,
        Math.min(directStartCents, directPurchaseCents),
      )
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
      const externalUsd = plan.wallet ? undefined : plan.pricing?.externalUsd
      // Paid through Connect, the person approved euros and never saw the dollars.
      const inEuros = consent.externalUsd === undefined && (await agentPurchases.throughConnect(tx))
      if (
        !config ||
        unavailable(plan.selection, config) ||
        !validateMarketPlan(plan, config) ||
        (!inEuros && externalUsd !== consent.externalUsd)
      )
        throw new Fault('conflict')
      const state = await orders.accept(tx, s, {
        ...consent,
        ...(externalUsd !== undefined && { externalUsd }),
      })
      if (state === 'conflict') throw new Fault('conflict')
      if (state === 'denied') {
        refusal = await limitCode(tx, plan.maximumCents)
        return null
      }
      await orders.enqueue(tx, queue, s, consent.id)
    }
    const value = await orders.latest(tx, s, [plan.key], plan.selection.kind, consent.id)
    if (!value) throw new Fault('forbidden')
    return value
  })
  if (!order) throw new Fault(refusal)
  return order
}
