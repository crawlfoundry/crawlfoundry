import { personal, type AiPayer } from '@crawlfoundry/contracts/ai-payer'
import { agentPurchases, providerSettings, type Tx, type Scope } from '@crawlfoundry/database'
import { digest, Fault, resolveScope } from './access.ts'
import { maximumRequestUsd, priceProof } from './agent-model-catalog.ts'
import { modelRate } from './agent-model-catalog-service.ts'
import { decimal, scale, units } from './amount.ts'
import { comparisonSize as size, Paid, Personal, type ComparisonPlan } from './comparison-plan.ts'
import { quoteText, type TextQuote } from './connect-texts.ts'
import { RelayUnavailable } from './connect-relay/client.ts'
import { modelTexts, type TextHub } from './model-texts.ts'
import { estimateTokens } from './providers/agent-models.ts'
import { shortPrice, type PurchaseCall, type PurchaseDeps } from './purchases/source.ts'

type Context = PurchaseCall & {
  tx: Tx
  scope: Scope
  deps: PurchaseDeps
  program: boolean
}

export function accountBinding(hub: TextHub) {
  const account = hub.profile().ai.openrouter
  return account && digest(JSON.stringify(providerSettings.priceBinding(account)))
}
async function remote(ctx: Context, accepted?: ComparisonPlan | null) {
  const { db, deps, actor, site } = ctx
  if (!deps.textAccess) return null
  const proof = accepted && 'connect' in accepted && accepted.connect
  let quote: TextQuote | null | undefined
  try {
    quote = await quoteText(
      db,
      deps.textAccess,
      actor,
      site,
      size,
      undefined,
      undefined,
      proof
        ? {
            request: proof.request,
            connect: { confirmed: true, expiresAt: proof.expiresAt, proof: proof.proof },
          }
        : undefined,
    )
  } catch (error) {
    if (!(error instanceof RelayUnavailable)) throw error
  }
  // The joined quote query bound this transaction for reading.
  const scope = await resolveScope(ctx.tx, site, 'start')
  if (scope.org !== ctx.scope.org || scope.stamp !== ctx.scope.stamp) throw new Fault('forbidden')
  if (!quote?.groups) return null
  quote.groups.quantity = size.groups
  quote.usd = decimal(units(quote.usd) * BigInt(size.groups))
  return quote
}

function texts({ db, deps: { knowledgeHub: hub, textSend: send, textAccess: connect, plan } }: Context) {
  if (!hub) throw new Fault('not_configured')
  return modelTexts(db, { hub, send, plan, ...(connect && { connect }) }, size)
}

export async function comparisonPayer(ctx: Context) {
  return ctx.program || !ctx.deps.knowledgeHub ? null : texts(ctx).payer(ctx.tx, ctx.scope)
}

export async function priceText(ctx: Context, choice: AiPayer | null, previous?: ComparisonPlan | null) {
  const { deps, tx, scope, program } = ctx
  const hub = deps.knowledgeHub
  if (!hub || (choice && !choice.ready)) return null
  const rate = await modelRate(hub)
  const service = texts(ctx)
  const linked = choice
    ? choice.way === 'connect'
    : !hub.profile().ai.openrouter && (await agentPurchases.throughConnect(tx, 'answers'))
  const quote = linked ? await remote(ctx, previous) : undefined
  if (linked && !quote) return null
  const terms = program
    ? await service.offer(tx, scope, 'comparison', undefined, rate, quote)
    : await service.personalOffer(tx, scope, 'comparison', undefined, rate, quote)
  if (typeof terms === 'string') {
    if (terms === 'limit') throw new Fault('limit_reached')
    return null
  }
  const line = { item: 'comparison_text', quantity: size.groups, fee: null }
  if ('planId' in terms) {
    const { way, model, planStamp, planId, google } = terms
    return {
      payer: way,
      maximumCents: 0,
      supplierUsd: google?.maximum ?? null,
      availableCents: null,
      blocked: false,
      short: false,
      expiresAt: undefined,
      items: [{ ...line, cents: 0, unitPrice: google?.unitMaximum ?? '0' }],
      plan: Personal.parse({
        way,
        model,
        planStamp,
        planId,
        ...(google && { google }),
        maximumCents: 0,
      }),
      ...(google && { invoice: google }),
    }
  }
  const { picked, maximumCents, supplierCents, balance } = terms
  const way = quote ? 'connect' : service.channel === 'cloud' ? 'wallet' : 'own_key'
  const unitUsd = maximumRequestUsd(picked.price, estimateTokens(size.chars), size.tokens)
  const binding = quote?.picked.hash ?? accountBinding(hub)
  const plan = Paid.parse({
    way,
    price: picked.price,
    binding,
    unitUsd,
    maximumCents,
    supplierCents,
    rate: quote?.groups?.rate ?? rate,
    ...(quote && {
      connect: {
        grantId: quote.link.grantId,
        priceVersion: quote.link.priceVersion,
        usd: quote.usd,
        request: quote.preview.request,
        proof: quote.preview.proof,
        expiresAt: quote.preview.expiresAt,
      },
    }),
  })
  const direct = way === 'own_key'
  const count = BigInt(size.groups * 100)
  const unitPrice = direct ? unitUsd : decimal((BigInt(maximumCents) * scale + count - 1n) / count)
  return {
    payer: plan.way,
    maximumCents,
    plan,
    blocked: false,
    short: balance === 'short',
    expiresAt: quote?.preview.expiresAt,
    items: [{ ...line, unitPrice: shortPrice(unitPrice), cents: maximumCents }],
    availableCents: quote && !quote.hiddenBudget ? quote.preview.availableCents : null,
    supplierUsd: direct ? decimal(units(unitUsd) * BigInt(size.groups)) : null,
  }
}

export async function reserveText(ctx: Context, plan: ComparisonPlan, ref: string) {
  if ('planId' in plan) {
    if (ctx.program || !personal(plan.way)) throw new Fault('forbidden')
    // Each personal call requires its own live session and order at dispatch.
    return
  }
  const { tx, scope, actor, program } = ctx
  const quote = plan.connect ? await remote(ctx, plan) : undefined
  if (plan.connect && !quote) throw new Fault('conflict')
  const service = texts(ctx)
  const order = {
    ref,
    source: 'comparison' as const,
    agreedCents: plan.maximumCents,
    automatic: false,
    rate: plan.rate,
    quote,
  }
  const saved = program
    ? await service.reserve(tx, scope, order)
    : await service.orderText(tx, scope, actor, { way: plan.way }, order)
  if (
    !('picked' in saved) ||
    saved.status !== 'ok' ||
    saved.maximumCents !== plan.maximumCents ||
    saved.supplierCents !== plan.supplierCents ||
    saved.picked.price.model !== plan.price.model ||
    saved.picked.hash !== (quote?.picked.hash ?? priceProof(plan.price).hash)
  )
    throw new Fault('conflict')
}
