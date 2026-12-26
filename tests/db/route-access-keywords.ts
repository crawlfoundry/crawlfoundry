import { randomUUID } from 'node:crypto'
import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

// Prices and purchases of keyword data, one order or several at once.
export const keywordPurchases = (x: RouteObjects): Record<string, RouteRequest> => ({
  'POST site/keywords/quotes': {
    body: {
      kind: 'metrics',
      depth: null,
      targets: [{ id: x.keywordId, version: x.keywordVersion }],
      fresh: true,
    },
  },
  'POST site/keywords/quotes/batch': {
    body: {
      kind: 'metrics',
      depth: null,
      fresh: true,
      selection: { kind: 'ids', ids: [x.keywordId] },
    },
  },
  'POST site/keywords/orders/batch': {
    headers: { 'Idempotency-Key': randomUUID() },
    body: {
      orders: [{ ...x.keywordQuote, confirmed: true }],
      maximumCents: x.keywordQuote.maximumCents,
      externalUsd: x.keywordQuote.externalUsd,
      confirmed: true,
    },
  },
  'POST site/keywords/quotes/data': {
    body: {
      ...{ source: 'leading', fillGaps: true, fresh: true },
      selection: { kind: 'ids', ids: [x.keywordId] },
    },
  },
  'POST site/keywords/orders/data': {
    headers: { 'Idempotency-Key': randomUUID() },
    body: {
      first: {
        orders: [{ ...x.keywordQuote, confirmed: true }],
        maximumCents: x.keywordQuote.maximumCents,
        externalUsd: x.keywordQuote.externalUsd,
        confirmed: true,
      },
      second: null,
      maximumCents: x.keywordQuote.maximumCents,
      confirmed: true,
    },
  },
  'POST site/keywords/orders': {
    headers: { 'Idempotency-Key': randomUUID() },
    body: { ...x.keywordQuote, confirmed: true },
  },
})
