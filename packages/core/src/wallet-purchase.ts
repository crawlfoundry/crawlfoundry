import { Cents } from '@crawlfoundry/contracts/access'
import { units } from './amount.ts'
import { Fault } from './fault.ts'
import { ceilingCents, purchaseCost, quotePrice, usdCostCents, type PurchaseInput } from './pricing.ts'

// One rule for every kind of data that is paid from the balance: the customer
// pays the actual purchase with the markup of the channel, rounded up once per
// order, never more than the confirmed maximum. The operator carries the rest.
export type PurchaseChannel = 'selfhost' | 'cloud' | 'connect'
export type WalletChannel = Exclude<PurchaseChannel, 'selfhost'>
export type PurchaseBlock = 'closed' | 'agreement' | 'expired' | 'revoked' | 'installation'
export type PurchaseFunds = {
  availableCents: number
  giftCents: number
  paidCents: number
  giftTodayCents: number
}
export type PurchaseOffer = {
  payer: 'operator' | 'wallet' | 'connect'
  channel: PurchaseChannel
  priceVersion: number
  externalUsd: string
  eurPerUsd: string
  markupPercent: 0 | 40 | 50
  maximumCents: Cents
  externalMaximumCents: Cents
  funding: { giftCents: number; paidCents: number } | null
  availableCents: number | null
  affordable: boolean
  blocked: PurchaseBlock | null
  expiresAt: number
}

export const markupPercent = { selfhost: 0, cloud: 50, connect: 40 } as const
// An offer stays valid for five minutes, or until the price or contract ends.
const offerMs = 300_000

// Our own purchase price in US dollars as the price of the channel.
export function channelCents(channel: WalletChannel, usd: string, eurPerUsd: string): Cents {
  if (!units(usd)) return Cents.parse(0)
  return quotePrice({
    channel,
    priceVersion: 1,
    currency: 'USD',
    eurPerUnit: eurPerUsd,
    lines: [{ id: 'supplier', quantity: 1, unitPrice: usd }],
  }).maximumCents
}

export function purchaseOffer(input: {
  channel: PurchaseChannel
  payer: PurchaseOffer['payer']
  priceVersion: number
  eurPerUsd: string
  lines: PurchaseInput['lines']
  funds: PurchaseFunds | null
  blocked: PurchaseBlock | null
  validUntil: number
  now?: number
}): PurchaseOffer {
  const { channel, payer, priceVersion, eurPerUsd, lines, funds, blocked, validUntil } = input
  const now = input.now ?? Date.now()
  // Only a self-hosted installation pays a supplier itself.
  if ((payer === 'operator') !== (channel === 'selfhost') || validUntil <= now)
    throw new Fault('unavailable')
  const cost = purchaseCost({ currency: 'USD', eurPerUnit: eurPerUsd, lines })
  const maximumCents = Cents.parse(
    channel === 'selfhost' ? 0 : channelCents(channel, cost.total, eurPerUsd),
  )
  const giftCents = funds ? Math.min(maximumCents, funds.giftTodayCents) : 0
  return {
    payer,
    channel,
    priceVersion,
    externalUsd: cost.total,
    eurPerUsd,
    markupPercent: markupPercent[channel],
    maximumCents,
    externalMaximumCents: ceilingCents(cost.totalEur),
    funding: funds && { giftCents, paidCents: maximumCents - giftCents },
    availableCents: funds?.availableCents ?? null,
    affordable: payer === 'operator' || (!!funds && funds.availableCents >= maximumCents),
    blocked: payer === 'operator' ? null : blocked,
    expiresAt: Math.min(now + offerMs, validUntil),
  }
}

export function purchaseCharge(
  offer: Pick<PurchaseOffer, 'channel' | 'eurPerUsd' | 'maximumCents'>,
  actualUsd: string,
) {
  const supplierCents = usdCostCents(actualUsd, offer.eurPerUsd)
  const full = offer.channel === 'selfhost' ? 0 : channelCents(offer.channel, actualUsd, offer.eurPerUsd)
  const chargedCents = Math.min(full, offer.maximumCents)
  return {
    chargedCents,
    releasedCents: offer.maximumCents - chargedCents,
    supplierCents,
    overrunCents: full - chargedCents,
  }
}
