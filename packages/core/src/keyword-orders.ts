import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  type KeywordQuote,
  QuoteRequest,
  RateCard,
  OrderId,
  ConfirmOrder,
  KeywordOrders,
} from '@crawlfoundry/contracts/keyword-orders'
import {
  agentPurchases,
  admissions,
  connect,
  modules,
  keywords,
  keywordOrders as orders,
  settings,
  spendLimits,
  type Database,
  type Principal,
  type Tx,
  type Scope,
} from '@crawlfoundry/database'
import { digest, Fault, requireBuyer, resolveScope, workspaceCommand } from './access.ts'
import { checkQuietPurchase } from './account.ts'
import { cloudBinding, isCloudCard } from './cloud-metrics.ts'
import { connectKeywordAccess } from './connect.ts'
import { requireMarketService } from './market-service.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { breakdown, preparePlan, purchaseKey, rateScope, validatePlan } from './keyword-quote.ts'
import { limitCode } from './spending.ts'

// An installation profile derives a card for each workspace. All cards of
// one account share the reading profile, so keyword results stay visible.
export type KeywordPolicy = {
  profile: () => { scope: string; channel: RateCard['channel']; grant?: string } | undefined
  rates: (s: Pick<Scope, 'org' | 'site' | 'customer'>) => RateCard | undefined
}
function usable(db: Database, rates: RateCard | undefined) {
  if (db.serviceMode === 'cloud') return !!rates && cloudBinding(rates, db)
  if (rates?.connectTest)
    return !rates.direct && rates.channel === 'connect' && rates.simulated === (rates.priceVersion === 1)
  return (
    !!rates &&
    (rates.simulated
      ? !rates.direct
      : !!rates.direct && rates.channel === 'selfhost' && !rates.connectTest)
  )
}
// The preview is never proof of funds. Use the same payer as the SQL
// reservation while the workspace and its budget are locked.
function affordable(tx: Tx, s: Scope, card: RateCard, q: KeywordQuote, available: number) {
  if (card.connectTest) return connect.active(tx, s.org, card.accountId)
  if (isCloudCard(card)) return orders.cloudAffordable(tx, s, q.id, q.maximumCents)
  return available >= q.maximumCents
}

// The database handle with the tariff of this server. Reports read bought positions through it,
// so they see exactly what the rankings pages show.
const views = new WeakMap<Database, Database>()
export const keywordView = (base: Database) => views.get(base) ?? base

export function keywordOrderService(base: Database, policy?: RateCard | KeywordPolicy) {
  const dynamic = policy && 'profile' in policy ? policy : undefined
  const rates =
    policy && !('profile' in policy)
      ? isCloudCard(policy)
        ? policy
        : RateCard.parse(policy)
      : undefined
  // An expired tariff blocks purchases. Removing the profile also blocks
  // delivery of its stored results, without hiding accounting receipts.
  const enabled = usable(base, rates)
  const profiled = dynamic
    ? orders.withDynamicProfile(base, dynamic.profile)
    : rates && enabled
      ? orders.withProfile(
          base,
          rateScope(rates),
          rates.channel,
          rates.connectTest ? rates.accountId : undefined,
          policy && !('profile' in policy) ? connectKeywordAccess(policy) : undefined,
        )
      : base
  const db: Database = { ...profiled, keywordRates: current }
  views.set(base, db)
  function card(s: Scope) {
    return dynamic ? dynamic.rates(s) : rates
  }
  function current(s: Scope) {
    const rates = card(s)
    if (!rates || !usable(base, rates) || rates.validUntil <= Date.now()) return undefined
    const grant = rates.direct
    if (
      grant &&
      (grant.workspaceId !== s.site || grant.organizationId !== s.org || grant.customerId !== s.customer)
    )
      return undefined
    return rates
  }
  async function active(tx: Tx, s: Scope, rates: RateCard | undefined, kind?: QuoteRequest['kind']) {
    if (!rates) return false
    if (rates.connectTest)
      return (!kind || kind === 'metrics') && connect.active(tx, s.org, rates.accountId)
    if (isCloudCard(rates)) {
      // The agreement names the products. Without a kind any of them opens the page.
      const sold = (product: 'keywordMetrics' | 'organic') =>
        orders.cloudEnabled(tx, s, rates, rateScope(rates), product)
      if (kind) return sold(kind === 'metrics' ? 'keywordMetrics' : 'organic')
      return (await sold('keywordMetrics')) || (await sold('organic'))
    }
    return true
  }
  function list(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, KeywordOrders, async (tx, s) => {
      const canOrder = s.writable && (await settings.preferences(tx, s)).canBuy
      const rates = card(s)
      const enabled = await active(tx, s, current(s))
      return {
        workspaceId: site,
        enabled,
        rateValidUntil: canOrder && enabled ? current(s)?.validUntil : undefined,
        canOrder,
        simulated: rates?.simulated ?? false,
        orders: canOrder ? await orders.history(tx, s) : [],
      }
    })
  }

  function quote(actor: Principal, site: WorkspaceId, raw: QuoteRequest): Promise<KeywordQuote> {
    const request = QuoteRequest.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canBuy) throw new Fault('forbidden')
      const card = current(s)
      if (!card || !(await active(tx, s, card, request.kind))) {
        // An assigned connection only lacks the confirmation of its rights, which may follow.
        const assigned =
          card?.connectTest &&
          request.kind === 'metrics' &&
          (await connect.assigned(tx, s.org, card.accountId))
        throw new Fault(assigned ? 'unavailable' : 'not_configured')
      }
      await requireMarketService(db, tx)
      const ids = request.targets.map((t) => t.id)
      const rows = await keywords.selected(tx, s, ids)
      const keys = rows.map((row) => purchaseKey(s.site, request.kind, row))
      const { measured, pending } = await orders.measured(
        tx,
        s,
        ids,
        rateScope(card),
        card.channel,
        request,
        keys,
      )
      const plan = preparePlan(
        s,
        OrderId.parse(randomUUID()),
        card,
        request,
        rows,
        measured,
        Date.now(),
        pending,
        {
          protect: request.kind !== 'metrics',
          rechecks: request.depth
            ? await orders.vulnerable(tx, s.site, ids, rateScope(card), card.channel, request.depth)
            : 0,
        },
      )
      if (plan.exposureCents) {
        // A pending row belongs to another order. Its delivery can change
        // the row version before this independent purchase is confirmed.
        const quote = { ...plan.quote, items: plan.quote.items.filter((item) => !item.pending) }
        if (!(await orders.offer(tx, s, { ...plan, quote }))) throw new Fault('rate_limited')
        const availability = (await orders.availability(tx, s, [quote.id])).get(quote.id)
        if (!availability) throw new Fault('conflict')
        // The admission checks the higher of both, so the preview does too.
        const cents = Math.max(plan.quote.maximumCents, plan.exposureCents)
        const { limit } = await spendLimits.purchase(tx, s, cents, 'keywords')
        return { ...plan.quote, breakdown: breakdown(card, request), availability, limit }
      }
      return { ...plan.quote, limit: null }
    })
  }

  async function admit(
    actor: Principal,
    site: WorkspaceId,
    key: string,
    input: ConfirmOrder,
    quietCents?: number,
  ) {
    requireBuyer(actor)
    const consent = ConfirmOrder.parse(input)
    const idem = z.uuid().parse(key)
    const hash = digest(JSON.stringify([site, 'keyword.order', consent]))
    let refusal: Awaited<ReturnType<typeof limitCode>> = 'limit_reached'
    const outcome = await workspaceCommand(db, actor, site, async (tx, s, queue) => {
      const response = async () => {
        const [value] = await orders.history(tx, s, consent.id)
        if (!value) throw new Fault('forbidden')
        return value
      }
      const prior = await orders.lockRequest(tx, s, consent.id, idem, hash)
      if (!prior) throw new Fault('conflict')
      if (prior.state === 'denied') return null
      if (prior.state === 'replay') {
        await modules.lock(tx, s, 'keywords')
        return response()
      }
      await requireMarketService(db, tx)
      const { plan } = prior
      const q = plan.quote
      const card = current(s)
      // Paid through Connect, the person approved the euros it holds, see balanceQuote.
      const inEuros =
        q.externalUsd !== null &&
        consent.externalUsd === null &&
        (await agentPurchases.throughConnect(tx))
      const approved = inEuros
        ? { ...consent, maximumCents: q.maximumCents, externalUsd: q.externalUsd }
        : consent
      if (
        !card ||
        q.id !== consent.id ||
        q.organizationId !== s.org ||
        q.workspaceId !== s.site ||
        (inEuros ? plan.exposureCents : q.maximumCents) !== consent.maximumCents ||
        q.externalUsd !== approved.externalUsd ||
        q.priceVersion !== consent.priceVersion
      )
        throw new Fault('conflict')
      if (quietCents !== undefined)
        await checkQuietPurchase(
          tx,
          quietCents,
          q.externalUsd === null ? q.maximumCents : plan.exposureCents,
        )
      const state = await admissions.lockResources(tx, s, Date.now)
      await modules.lock(tx, s, 'keywords')
      const verified = await resolveScope(tx, site, 'start')
      if (
        verified.stamp !== s.stamp ||
        verified.org !== s.org ||
        verified.customer !== s.customer ||
        verified.binding !== s.binding
      )
        throw new Fault('forbidden')
      if (isCloudCard(card) && !(await active(tx, s, card, q.kind))) throw new Fault('forbidden')
      const ids = q.items.map((item) => item.id)
      const rows = await keywords.selected(tx, s, ids)
      const { measured } = await orders.measured(tx, s, ids, plan.scope, card.channel, q)
      validatePlan(plan, card, rows, measured, Date.now())
      const allowed =
        (await affordable(tx, s, card, q, state.available)) &&
        state.limits.every((l) => l.unit !== 'cents' || l.remaining >= q.maximumCents)
      const decision = await orders.decide(tx, s, queue, idem, approved, allowed)
      if (decision === 'conflict') throw new Fault('conflict')
      if (decision !== 'denied') return response()
      refusal = await limitCode(tx, Math.max(q.maximumCents, plan.exposureCents))
      return null
    })
    if (!outcome) throw new Fault(refusal)
    return outcome
  }
  return {
    list,
    quote,
    admit,
    db,
    // The usable tariff of a website, for free price previews.
    current,
  }
}
