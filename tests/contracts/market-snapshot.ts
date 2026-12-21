import type { DomainSnapshot, MarketLinks } from '@crawlfoundry/contracts/documents'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { MarketQuote } from '@crawlfoundry/contracts/market-orders'

export const info = {
  domain: 'shop.example',
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
  date: '2025-11-15',
  origin: 'snapshot',
  partial: false,
  source: 'Test',
  sourceVersion: '1',
} as const
export const snapshot = {
  ...info,
  kind: 'domainSnapshot',
  depth: 100,
  rows: [{ phrase: 'roses', organic: [{ position: 12, url: 'https://shop.example/garden/' }] }],
} satisfies DomainSnapshot
export const links = { ...info, kind: 'marketLinks', links: [], total: 0 } satisfies MarketLinks
export const selection = MarketSelection.parse({
  kind: snapshot.kind,
  market: info.market,
  domain: info.domain,
  from: '2025-11-01',
  to: '2025-11-30',
  page: 1,
})
export function snapshotSelection(from: string, to = from) {
  return MarketSelection.parse({ ...selection, from, to })
}

export const browse = 'documents/market-offers'
export const quotePath = 'documents/quote-market'
export const buy = 'documents/buy-market'
export function consent({ id, priceVersion, maximumCents }: MarketQuote) {
  return { id, priceVersion, maximumCents, confirmed: true }
}
