import type { hc } from 'hono/client'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Cancellation } from '@crawlfoundry/contracts/cancellation'
import {
  BatchOrders,
  BatchQuote,
  KeywordOrders,
  KeywordQuote,
  type BatchQuoteRequest,
  type ConfirmBatch,
  type QuoteRequest,
} from '@crawlfoundry/contracts/keyword-orders'
import type { KeywordApi } from '@crawlfoundry/server/keywords'
import { read } from './api-response.ts'

type Terms = ReturnType<typeof hc<KeywordApi>>['api']['v1']['workspaces'][':workspaceId']['keywords']

// Prices and purchases of keyword data. Confirming a single order stays in api.ts.
export function keywordOrderClient(terms: Terms, param: { workspaceId: WorkspaceId }) {
  return {
    keywordOrders: (signal: AbortSignal) =>
      read(terms.orders.$get({ param }, { init: { signal } }), KeywordOrders),
    // Stops a keyword or ranking order before its request went to the supplier.
    cancelKeywordOrder: (orderId: string) =>
      read(terms.orders[':orderId'].cancel.$post({ param: { ...param, orderId } }), Cancellation),
    keywordQuote: (json: QuoteRequest) => read(terms.quotes.$post({ param, json }), KeywordQuote),
    keywordQuoteBatch: (json: BatchQuoteRequest) =>
      read(terms.quotes.batch.$post({ param, json }), BatchQuote),
    confirmKeywordBatch: (json: ConfirmBatch, key: string) =>
      read(
        terms.orders.batch.$post({ param, json }, { headers: { 'Idempotency-Key': key } }),
        BatchOrders,
      ),
  }
}
