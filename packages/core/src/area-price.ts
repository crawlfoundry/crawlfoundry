import type { AreaConfig, AreaDepth } from '@crawlfoundry/contracts/documents'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { decimal, units } from './amount.ts'
import { quotePrice } from './pricing.ts'
import { products } from './providers/dataforseo-products.ts'

// A Maps query has one price, whatever its number of listings. It is the same
// number as jobs.area_unit_usd in the database (tests/db/area-maps.test.ts).
export const mapsUnitUsd = products.maps.baseUsd
export const areaConfigPrice = (card: RateCard, config: AreaConfig) =>
  config.surface === 'maps' ? mapsUnitUsd : areaUnitPrice(card, config.depth)

// Standard queue charges per crawled page. Preserve existing 100-result contracts.
export function areaUnitPrice(card: RateCard, depth: AreaDepth) {
  return depth === 100 ? card.serp100 : decimal(units(card.serp10) * BigInt(depth / 10))
}

export function areaPrice(card: RateCard, config: AreaConfig, quantity: number) {
  return quotePrice({
    priceVersion: card.priceVersion,
    channel: card.channel,
    currency: 'USD',
    eurPerUnit: card.eurPerUsd,
    lines: [{ id: 'result', quantity, unitPrice: areaConfigPrice(card, config) }],
  })
}
