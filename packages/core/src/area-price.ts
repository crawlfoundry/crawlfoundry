import type { AreaDepth } from '@crawlfoundry/contracts/documents'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { decimal, units } from './amount.ts'
import { quotePrice } from './pricing.ts'

// Standard queue charges per crawled page. Preserve existing 100-result contracts.
export function areaUnitPrice(card: RateCard, depth: AreaDepth) {
  return depth === 100 ? card.serp100 : decimal(units(card.serp10) * BigInt(depth / 10))
}

export function areaPrice(card: RateCard, depth: AreaDepth, quantity: number) {
  return quotePrice({
    priceVersion: card.priceVersion,
    channel: card.channel,
    currency: 'USD',
    eurPerUnit: card.eurPerUsd,
    lines: [{ id: 'result', quantity, unitPrice: areaUnitPrice(card, depth) }],
  })
}
