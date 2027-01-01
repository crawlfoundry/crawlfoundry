import { DomainDataQuote, KeywordDataQuote, LinkDataQuote } from '@crawlfoundry/contracts/data-suppliers'
import { EvaluationQuote } from '@crawlfoundry/contracts/evaluations'
import {
  DiscoveryPreview,
  DiscoveryPrice,
  DiscoveryQuote,
} from '@crawlfoundry/contracts/keyword-discovery'
import { BatchQuote, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { RefreshPreview } from '@crawlfoundry/contracts/keyword-refresh'
import { LocalVolumeQuote } from '@crawlfoundry/contracts/local-volume'
import { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { MeasurePrice, MeasureQuotes } from '@crawlfoundry/contracts/rankings'
import { ResultQuote } from '@crawlfoundry/contracts/result-pages'
import { VisibilityState } from '@crawlfoundry/contracts/visibility'

// Project only validated browser replies. Older tabs reject unknown fields, even null.
function withoutLimit(value: object, blocked = false) {
  const copy = { ...value }
  Reflect.deleteProperty(copy, 'limit')
  if (blocked) Reflect.deleteProperty(copy, 'blocked')
  return copy
}
function batch(value: object) {
  const quotes: unknown = Reflect.get(value, 'quotes')
  return {
    ...withoutLimit(value, true),
    ...(Array.isArray(quotes) && { quotes: quotes.map((quote: object) => withoutLimit(quote)) }),
  }
}
function nested(value: object, key: string, project: (part: object) => object) {
  const part: unknown = Reflect.get(value, key)
  return part && typeof part === 'object' ? { ...value, [key]: project(part) } : value
}
const original = new Map<unknown, (value: object) => object>([
  [KeywordQuote, withoutLimit],
  [BatchQuote, batch],
  [MeasureQuotes, batch],
  [RefreshPreview, (value) => nested(value, 'batch', batch)],
  [KeywordDataQuote, (value) => nested(withoutLimit(value), 'first', batch)],
  [DomainDataQuote, withoutLimit],
  [DiscoveryPrice, withoutLimit],
  [DiscoveryQuote, withoutLimit],
  [DiscoveryPreview, withoutLimit],
  [
    LinkDataQuote,
    (value) => {
      const copy = { ...value }
      Reflect.deleteProperty(copy, 'purchase')
      return copy
    },
  ],
  [MarketQuote, (value) => withoutLimit(value, true)],
  [
    VisibilityState,
    (value) => {
      const quote = (part: object) => withoutLimit(part, true)
      return nested(nested(value, 'quote', quote), 'explorationQuote', quote)
    },
  ],
  ...[ResultQuote, EvaluationQuote, MeasurePrice, LocalVolumeQuote].map(
    (schema) => [schema, (value: object) => nested(value, 'offer', withoutLimit)] as const,
  ),
])

export function browserBudgetResponse(schema: unknown, value: object, version?: string) {
  return version === '1' ? value : (original.get(schema)?.(value) ?? value)
}
