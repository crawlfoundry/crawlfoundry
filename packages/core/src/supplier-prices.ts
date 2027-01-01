import type { AreaQuote } from '@crawlfoundry/contracts/documents'
import type { DiscoveryQuote } from '@crawlfoundry/contracts/keyword-discovery'
import type { BatchQuote, KeywordQuote, QuoteLine } from '@crawlfoundry/contracts/keyword-orders'
import type { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import type { MeasurePrice, MeasureQuotes } from '@crawlfoundry/contracts/rankings'
import type { Exploration, VisibilityOffer, VisibilityState } from '@crawlfoundry/contracts/visibility'
import { agentPurchases, type Database, type Principal } from '@crawlfoundry/database'
import { eurOfUsd } from './amount.ts'
import { Fault } from './fault.ts'

// What a supplier charges concerns nobody but the operator who buys with their own account
// (billing.supplier_shown). An installation that buys through Connect still computes the list
// price in dollars, because an order there has to name it. People get the euros of the balance.
export async function withoutSupplier<T>(
  db: Database,
  actor: Principal,
  value: T,
  hide: (value: T) => T,
): Promise<T> {
  return (await db.read(actor, agentPurchases.throughConnect)) ? hide(value) : value
}

export const balanceLines = <T extends QuoteLine>(lines: T[], eurPerUsd: string): T[] =>
  lines.map((line) => ({ ...line, unit: eurOfUsd(line.unit, eurPerUsd), externalUsd: null }))

// The price list of the installation sells to itself for nothing and holds the euros separately.
export function balanceQuote(quote: KeywordQuote): KeywordQuote {
  if (quote.channel !== 'selfhost' || quote.simulated) return quote
  const { availability, breakdown, lines, recheck, ...rest } = quote
  const shown = { ...rest, channel: 'connect' as const, externalUsd: null }
  if (quote.items.every(({ unit }) => unit === null)) return shown
  if (!availability?.budget) throw new Fault('unavailable')
  const { budget, ...cover } = availability
  const euros = (usd: string) => eurOfUsd(usd, budget.eurPerUsd)
  return {
    ...shown,
    maximumCents: budget.maximumCents,
    availability: cover,
    ...(lines && { lines: balanceLines(lines, budget.eurPerUsd) }),
    ...(recheck && {
      recheck: { ...recheck, maximumCents: recheck.exposureCents, externalUsd: null },
    }),
    ...(breakdown && {
      breakdown: {
        request: euros(breakdown.request),
        lookup: euros(breakdown.lookup),
        ...(breakdown.protection !== undefined && { protection: euros(breakdown.protection) }),
      },
    }),
  }
}
const totalCents = (quotes: KeywordQuote[]) =>
  quotes.reduce((sum, { maximumCents }) => sum + maximumCents, 0)

export function balanceBatch(batch: BatchQuote): BatchQuote {
  if (batch.channel !== 'selfhost') return batch
  const quotes = batch.quotes.map(balanceQuote)
  const maximumCents = totalCents(quotes) as BatchQuote['maximumCents']
  return { ...batch, channel: 'connect', maximumCents, externalUsd: null, quotes }
}
export function balanceMeasure(offer: MeasureQuotes): MeasureQuotes {
  const quotes = offer.quotes.map(balanceQuote)
  return { ...offer, maximumCents: totalCents(quotes), operatorCost: null, quotes }
}
export function balanceMeasurePrice(price: MeasurePrice): MeasurePrice {
  if (price.channel !== 'selfhost' || price.simulated) return price
  return {
    ...price,
    channel: 'connect',
    maximumCents: price.operatorCost?.cents ?? price.maximumCents,
    operatorCost: null,
    ...(price.steps && {
      steps: price.steps.map(({ depth, maximumCents, operatorCents }) => ({
        depth,
        maximumCents: operatorCents ?? maximumCents,
        operatorCents: null,
      })),
    }),
    ...(price.offer?.eurPerUsd && {
      offer: {
        ...price.offer,
        lines: balanceLines(price.offer.lines, price.offer.eurPerUsd),
        eurPerUsd: null,
      },
    }),
  }
}

type DiscoveryPrices = Pick<DiscoveryQuote, 'lines' | 'externalUsd' | 'eurPerUsd'>

// These name the euros already.
export function balanceMarket(quote: MarketQuote): MarketQuote {
  const shown = { ...quote }
  if (quote.maximumCents && !quote.simulated && quote.payer !== 'wallet') shown.payer = 'connect'
  delete shown.pricing
  return shown
}
export const balanceDiscovery = <T extends DiscoveryPrices>(quote: T): T => ({
  ...quote,
  ...('payer' in quote &&
    quote.payer === 'operator' &&
    'kind' in quote &&
    quote.kind !== 'fanout' && {
      payer: 'connect',
    }),
  ...(quote.externalUsd !== null && { lines: [], externalUsd: null, eurPerUsd: null }),
})
export const balanceArea = (quote: AreaQuote): AreaQuote => ({
  ...quote,
  channel: quote.channel === 'selfhost' && !quote.simulated ? 'connect' : quote.channel,
  ...{ externalUsd: null, totalExternalUsd: null, breakdown: null },
})

// Answers of assistants can have several payers in one purchase, so each line decides.
const ownAccount = (line: Pick<VisibilityOffer, 'payer' | 'via'>) =>
  line.payer === 'operator' && line.via !== 'connect'
const noUsd = { estimatedUsd: null, maximumUsd: null, eurPerUsd: null, unitFeeUsd: null }
const shownOffer = (offer: VisibilityOffer) =>
  offer.paid && !ownAccount(offer) ? { ...offer, ...noUsd } : offer

function shownQuote<T extends NonNullable<VisibilityState['quote']>>(quote: T): T {
  const lines = quote.lines.map(shownOffer)
  if (quote.lines.every((line) => !line.paid || ownAccount(line))) return quote
  return { ...quote, lines, totalEstimatedUsd: null, totalMaximumUsd: null, eurPerUsd: null }
}
function shownExploration(row: Exploration): Exploration {
  const balance = row.maximumCents > 0
  const results = row.results.map((result) =>
    balance || result.via === 'connect' ? { ...result, actualUsd: null } : result,
  )
  const hidden = balance || row.results.some(({ via }) => via === 'connect')
  return { ...row, results, ...(hidden && { actualUsd: null, eurPerUsd: null }) }
}
export function shownVisibility(state: VisibilityState): VisibilityState {
  return {
    ...state,
    offer: state.offer && shownOffer(state.offer),
    offers: state.offers.map(shownOffer),
    ...(state.quote && { quote: shownQuote(state.quote) }),
    ...(state.explorationQuote && { explorationQuote: shownQuote(state.explorationQuote) }),
    ...(state.exploration && { exploration: shownExploration(state.exploration) }),
    ...(state.explorations && { explorations: state.explorations.map(shownExploration) }),
  }
}
