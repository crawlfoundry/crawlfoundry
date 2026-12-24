import type { ServiceMode } from '@crawlfoundry/contracts/provider-settings'
import {
  isAppProvider,
  type VisibilityOffer,
  type VisibilityProvider,
  type VisibilityTerms,
} from '@crawlfoundry/contracts/visibility'
import { scale, units } from './amount.ts'
import { markupPercent, type PurchaseChannel } from './wallet-purchase.ts'

export function salesChannel(mode: ServiceMode | undefined): PurchaseChannel {
  return mode === 'cloud' ? 'cloud' : mode === 'connect-cloud' ? 'connect' : 'selfhost'
}

// The account that receives a request. Accounts have their own limit for requests at the same time.
export function supplierOf(offer: Pick<VisibilityOffer, 'provider' | 'via'>) {
  if (offer.via) return offer.via
  return offer.provider === 'google_ai_overview' ||
    offer.provider === 'google_ai_mode' ||
    isAppProvider(offer.provider)
    ? 'dataforseo'
    : offer.provider
}
// What the balance buys. Answers from the apps are a product of their own with the same supplier.
const saleOf = (offer: VisibilityOffer) =>
  isAppProvider(offer.provider) ? 'visibility_app' : supplierOf(offer)

const payerOf = (offer: VisibilityOffer) => (offer.payer === 'operator' ? 'operator' : 'wallet')

// Same rounding as jobs.record_visibility_answer: up to one millionth of a euro per answer.
function micros(usd: string | null, eurPerUsd: string | null, percent: number) {
  if (!usd || !eurPerUsd) return 0
  const exact = units(usd) * units(eurPerUsd) * BigInt(100 + percent)
  const step = (scale * scale * 100n) / 1_000_000n
  return Number((exact + step - 1n) / step)
}

// A closed supplier sells nothing for the balance. An own account of the operator is not affected.
export const soldBy = (offer: VisibilityOffer) =>
  offer.paid && payerOf(offer) === 'wallet' ? saleOf(offer) : null
export const onSale = (offers: readonly VisibilityOffer[], closed: readonly string[]) =>
  offers.filter((o) => !closed.includes(soldBy(o) ?? ''))

// One schedule or run has one payer. An own account of the operator goes first.
export function sellable(offers: readonly VisibilityOffer[], closed: readonly string[] = []) {
  const paid = offers.filter((o) => o.paid)
  const payer = paid.length && paid.every((o) => payerOf(o) === 'wallet') ? 'wallet' : 'operator'
  return {
    payer,
    offers: offers.filter(
      (o) => !o.paid || (payerOf(o) === payer && (payer === 'operator' || !closed.includes(saleOf(o)))),
    ),
  } as const
}

export function answerPrice(offer: VisibilityOffer, channel: PurchaseChannel) {
  const percent = payerOf(offer) === 'wallet' ? markupPercent[channel] : 0
  return {
    estimatedMicros: micros(offer.estimatedUsd, offer.eurPerUsd, percent),
    maximumMicros: micros(offer.maximumUsd, offer.eurPerUsd, percent),
  }
}

// Null when a chosen provider has no price at the moment.
export function visibilityTerms(
  available: readonly VisibilityOffer[],
  providers: readonly VisibilityProvider[],
  priceVersion: number,
  channel: PurchaseChannel,
): VisibilityTerms | null {
  const { payer, offers } = sellable(available)
  const lines: VisibilityTerms['lines'] = []
  for (const provider of providers) {
    const offer = offers.find((o) => o.provider === provider)
    if (!offer) return null
    lines.push({ provider, model: offer.model, ...answerPrice(offer, channel) })
  }
  const markup = payer === 'wallet' ? (100 + markupPercent[channel]) / 100 : 1
  return { payer, priceVersion, markup, lines }
}
