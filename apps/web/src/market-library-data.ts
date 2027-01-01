import { sameMarket } from '@crawlfoundry/contracts/documents'
import type { MarketOffers, MarketSelection } from '@crawlfoundry/contracts/market-library'
import { MarketOrder, type MarketQuote } from '@crawlfoundry/contracts/market-orders'
import type { OrderPage } from '@crawlfoundry/contracts/orders'
import { inScope } from './market-data.ts'
import { sameReport } from './market-report-data.ts'

export function validOffers(offers: MarketOffers, selection: MarketSelection, workspaceId: string) {
  const { items } = offers
  const domain = selection.kind === 'domainSnapshot'
  return (
    offers.workspaceId === workspaceId &&
    new Set(items.map((item) => item.token)).size === items.length &&
    items.every(
      (item) =>
        item.info.delivery === 'library' &&
        (item.info.depth !== undefined) === domain &&
        (item.info.total === undefined ||
          (item.info.partial ? item.info.total >= item.count : item.info.total === item.count)) &&
        inScope(item.info, selection, selection.from, selection.to),
    )
  )
}

export function marketReceipt(
  page: OrderPage,
  workspaceId: string,
  selection: MarketSelection,
  quote: MarketQuote,
) {
  const [row] = page.rows
  if (!row && page.total === 0) return null
  if (
    !row ||
    page.total !== 1 ||
    page.rows.length !== 1 ||
    row.workspaceId !== workspaceId ||
    row.operationId !== quote.id ||
    row.kind !== quote.kind ||
    row.detail.domain !== selection.domain ||
    !sameMarket(row.detail.market, selection.market) ||
    row.detail.from !== selection.from ||
    row.detail.to !== selection.to ||
    row.detail.priceVersion !== quote.priceVersion ||
    row.detail.maximumCents !== quote.maximumCents ||
    row.detail.externalUsd !== quote.pricing?.externalUsd ||
    row.detail.simulated !== quote.simulated ||
    (quote.payer !== undefined && row.detail.payer !== quote.payer) ||
    // A module receipt must name the same module as the confirmed quote.
    !sameReport(row.detail.report, quote.report)
  )
    return undefined
  const { domain, simulated, maximumCents, chargedCents, documentId, report } = row.detail
  return MarketOrder.parse({
    id: quote.id,
    kind: row.kind,
    domain,
    simulated,
    maximumCents,
    chargedCents,
    payer: row.detail.payer,
    budget: row.detail.budget,
    externalUsd: row.detail.externalUsd,
    actualUsd: row.detail.actualUsd,
    documentId,
    acceptedAt: row.createdAt,
    state: row.status === 'completed' ? 'complete' : row.status,
    ...(report && { report }),
  })
}
