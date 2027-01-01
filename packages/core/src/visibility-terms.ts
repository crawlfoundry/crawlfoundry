import type { Payer } from '@crawlfoundry/contracts/agent/purchases'
import type { ServiceMode } from '@crawlfoundry/contracts/provider-settings'
import {
  isAppProvider,
  type VisibilityOffer,
  type VisibilityProvider,
  VisibilityTerms,
} from '@crawlfoundry/contracts/visibility'
import { decimal, scale, units } from './amount.ts'
import { Fault } from './fault.ts'
import { markupPercent, type PurchaseChannel } from './wallet-purchase.ts'

export function missingAssistant(available: VisibilityProvider[], path = 'providers') {
  return new Fault('not_configured', {
    fields: [
      { path, issue: 'not_configured', ...(available.length && { allowed: available.slice(0, 20) }) },
    ],
  })
}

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

export function fitsAnswerPrice(usd: string, rate: string, channel: PurchaseChannel = 'selfhost') {
  const limit = VisibilityTerms.shape.lines.element.shape.maximumMicros
  return limit.safeParse(micros(usd, rate, markupPercent[channel])).success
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

// Who gets the money, as programs name it. An own account is billed by its supplier.
export const paidThrough = (offer: VisibilityOffer): Payer =>
  offer.via === 'connect' ? 'connect' : payerOf(offer) === 'operator' ? 'supplier' : 'wallet'
const euros = (micros: number) => decimal(BigInt(micros), 1_000_000n)
// Prices of one answer. An invoice in US dollars is named in US dollars.
export function unitPrices(offer: VisibilityOffer, channel: PurchaseChannel) {
  const { estimatedUsd, maximumUsd } = offer
  if (paidThrough(offer) === 'supplier') return { usual: estimatedUsd ?? '0', most: maximumUsd ?? '0' }
  const { estimatedMicros, maximumMicros } = answerPrice(offer, channel)
  return { usual: euros(estimatedMicros), most: euros(maximumMicros) }
}

// Null when a chosen provider has no price at the moment.
export function visibilityTerms(
  available: readonly VisibilityOffer[],
  providers: readonly VisibilityProvider[],
  priceVersion: number,
  channel: PurchaseChannel,
  profileOf: (offer: VisibilityOffer) => string = (offer) => offer.profile,
): VisibilityTerms | null {
  const { payer, offers } = sellable(available)
  const lines: VisibilityTerms['lines'] = []
  for (const provider of providers) {
    const offer = offers.find((o) => o.provider === provider)
    if (!offer) return null
    lines.push({
      provider,
      model: offer.model,
      ...(['openai', 'anthropic', 'gemini', 'openrouter', 'perplexity'].includes(provider) && {
        profile: profileOf(offer),
      }),
      ...answerPrice(offer, channel),
    })
  }
  const markup = payer === 'wallet' ? (100 + markupPercent[channel]) / 100 : 1
  return { payer, priceVersion, markup, lines }
}

// Which assistant cannot be asked, and why.
export const refused = (issue: string, provider?: VisibilityProvider) =>
  new Fault('invalid_request', {
    fields: [{ path: provider ? 'providers.' + provider : 'providers', issue }],
  })
export const fromGoogle = (provider: VisibilityProvider) => provider.startsWith('google_')
// Whose data the answers are, as in billing.order_needs. Models are asked under their own terms.
export const needsOf = (providers: readonly VisibilityProvider[], account: string | null) =>
  (
    [
      ['visibility', fromGoogle],
      ['visibility_app', isAppProvider],
    ] as const
  ).flatMap(([product, sends]) =>
    providers.some(sends) ? [{ supplier: 'dataforseo', product, account: account ?? '' }] : [],
  )
