import { isLinkModule } from '@crawlfoundry/contracts/domain-profile'
import type { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { hasTarget, isTargetLinkReport } from '@crawlfoundry/contracts/target-report'
import type {
  ConfirmMarket,
  MarketOrder,
  MarketQuote,
  OrderBundle,
} from '@crawlfoundry/contracts/market-orders'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import { RequestError } from './api-response.ts'
import { limitOf } from './budget-data.ts'
import type { OrderLine, Shared } from './domain-view-model.ts'
import { sameReport } from './market-report-data.ts'
import type { QuietPurchase } from './purchase-preference.ts'

export function domainRequest(
  { domain, market, today }: Pick<Shared, 'domain' | 'market' | 'today'>,
  line: OrderLine,
): QuoteMarket {
  const { module, rival } = line
  const links = hasTarget(module) ? isTargetLinkReport(module) : isLinkModule(module)
  return {
    selection: {
      kind: links ? 'marketLinks' : 'domainSnapshot',
      domain,
      market,
      from: today,
      to: today,
      page: 1,
    },
    refresh: 'target' in line ? !!line.renew : true,
    ...(module !== 'ranked' && {
      report: {
        type: module,
        ...(rival && { rival }),
        ...('target' in line && { target: line.target }),
      },
    }),
  }
}

export type Offer = { request: QuoteMarket; quote: MarketQuote }

function matches(request: QuoteMarket, value: MarketQuote | MarketOrder) {
  return (
    value.domain === request.selection.domain &&
    value.kind === request.selection.kind &&
    sameReport(value.report, request.report) &&
    !value.report?.domains
  )
}

export function checkedOffer(request: QuoteMarket, quote: MarketQuote): Offer {
  if (!matches(request, quote) || (quote.simulated && quote.pricing)) throw new RequestError('proxy')
  return { request, quote }
}

export function reviewOffers(offers: Offer[]) {
  const quotes = offers.map((o) => o.quote)
  const paid = quotes.filter((q) => q.maximumCents > 0)
  const first = paid[0]
  const maximumCents = paid.reduce((sum, q) => sum + q.maximumCents, 0)
  // A rest this person may not see. Each quote then only says whether it fits itself.
  const hidden = paid.some((q) => q.limit?.remainingCents === null)
  const rest = Math.min(...paid.map((q) => q.availableCents))
  const availableCents = paid.length && !hidden ? rest : null
  return {
    offers,
    signature: JSON.stringify(offers),
    maximumCents,
    availableCents,
    externalUsd: first?.pricing ? sumUsd(paid.map((q) => q.pricing?.externalUsd ?? '0')) : null,
    expiresAt: quotes.length ? Math.min(...quotes.map((q) => q.expiresAt)) : null,
    simulated: first?.simulated,
    payer: first?.payer ?? (first?.pricing ? 'supplier' : undefined),
    short: hidden
      ? paid.some((q) => q.availableCents < q.maximumCents)
      : paid.length > 0 && rest < maximumCents,
    hidden,
    limit: limitOf(paid),
    invalid:
      new Set(quotes.map((q) => q.id)).size !== quotes.length ||
      offers.some(({ request, quote }) => !matches(request, quote)) ||
      paid.some(
        (q) =>
          q.simulated !== first?.simulated ||
          q.payer !== first?.payer ||
          q.host !== first?.host ||
          q.priceVersion !== first?.priceVersion ||
          q.pricing?.eurPerUsd !== first?.pricing?.eurPerUsd,
      ),
  }
}

// One click is one entry in the order list, however many reports it orders.
export const newBundle = (kind: OrderBundle['kind']): OrderBundle => ({ id: crypto.randomUUID(), kind })

// Only send the exact quote IDs shown in the dialog. After a lost reply the
// order may already be accepted, so stop and let the person check the order.
export async function buyReviewed(
  review: ReturnType<typeof reviewOffers>,
  active: () => boolean,
  buy: (consent: ConfirmMarket, request: QuoteMarket) => Promise<MarketOrder>,
  bundle: OrderBundle,
) {
  if (review.invalid) return 'changed'
  if (review.short) return 'budget'
  const unchanged = () =>
    active() &&
    review.expiresAt !== null &&
    review.expiresAt > Date.now() &&
    review.signature === JSON.stringify(review.offers)
  if (!unchanged()) return 'changed'
  for (const { request, quote } of review.offers) {
    if (quote.documentId || quote.pending) continue
    const confirm: ConfirmMarket = {
      id: quote.id,
      priceVersion: quote.priceVersion,
      maximumCents: quote.maximumCents,
      confirmed: true,
      bundle,
      ...(quote.pricing && { externalUsd: quote.pricing.externalUsd }),
    }
    if (!unchanged()) return 'changed'
    try {
      const order = await buy(confirm, request)
      if (
        !matches(request, order) ||
        order.id !== confirm.id ||
        order.simulated !== quote.simulated ||
        (quote.payer !== undefined && order.payer !== quote.payer) ||
        order.maximumCents !== confirm.maximumCents ||
        order.externalUsd !== confirm.externalUsd ||
        order.state === 'unresolved'
      )
        return 'unclear'
      if (order.state === 'failed' || order.state === 'cancelled') return 'stopped'
    } catch (error) {
      if (error instanceof RequestError) {
        if (error.code === 'limit_reached') return 'budget'
        // The person's own allowance, not a budget of the organization.
        if (error.code === 'spending_limit') return 'spending'
        if (error.code === 'conflict') return 'changed'
        if (['unauthorized', 'forbidden', 'not_found'].includes(error.code)) throw error
      }
      return 'unclear'
    }
  }
  return 'done'
}

// Keep polling existing orders and accepted parts after a partial stop. A lost
// reply can follow an accepted order, so include the attempt without replaying it.
export async function buyTracked(
  review: ReturnType<typeof reviewOffers>,
  active: () => boolean,
  buy: (consent: ConfirmMarket, quietCents?: number) => Promise<MarketOrder>,
  kind: OrderBundle['kind'],
  quiet?: QuietPurchase,
) {
  const running = new Set(review.offers.filter((o) => o.quote.pending).map((o) => o.quote.id))
  let attempted: string | undefined
  const outcome = await buyReviewed(
    review,
    active,
    async (consent) => {
      attempted = consent.id
      if (quiet && !quiet.allowed()) throw new RequestError('conflict')
      const result = await buy(consent, quiet?.cents)
      if (result.state !== 'failed' && result.state !== 'cancelled') running.add(consent.id)
      return result
    },
    newBundle(kind),
  )
  if (outcome === 'unclear' && attempted) running.add(attempted)
  // Only a refused direct confirmation can be reviewed. A changed scope,
  // expired selection or lost receipt must never trigger another purchase.
  const declined = !!quiet && outcome === 'changed' && !!attempted && !running.has(attempted)
  return { outcome, running, declined } as const
}
