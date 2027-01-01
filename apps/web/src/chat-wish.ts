import type { ChatPayload } from '@crawlfoundry/contracts/chat'
import { KeywordDataQuoteRequest } from '@crawlfoundry/contracts/data-suppliers'
import { QuoteRequest } from '@crawlfoundry/contracts/keyword-orders'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import { MeasureRequest } from '@crawlfoundry/contracts/rankings'

// What an answer suggests to buy, as the window of that purchase takes it. The model wrote it, so
// a selection the window would not take is none.
export type Wish = { count: number | undefined } & (
  | { kind: 'ranks'; selection: MeasureRequest['selection']; depth: MeasureRequest['depth'] }
  | { kind: 'results'; ids: KeywordId[] }
  | { kind: 'figures'; request: KeywordDataQuoteRequest }
)
export function proposed({
  product,
  selection,
}: Extract<ChatPayload, { kind: 'offer' }>): Wish | undefined {
  if (product === 'measure') {
    const { data } = MeasureRequest.safeParse(selection)
    if (!data) return undefined
    const count = 'ids' in data.selection ? data.selection.ids.length : undefined
    return { kind: 'ranks', count, selection: data.selection, depth: data.depth }
  }
  if (product === 'data') {
    const { data } = KeywordDataQuoteRequest.safeParse(selection)
    if (!data) return undefined
    const count = data.selection.kind === 'ids' ? data.selection.ids.length : undefined
    return { kind: 'figures', count, request: data }
  }
  const { data } = QuoteRequest.safeParse(selection)
  if (product !== 'keywords' || !data) return undefined
  const ids = data.targets.map(({ id }) => id)
  const count = ids.length
  if (data.kind === 'serp') return { kind: 'results', count, ids }
  if (data.kind === 'tracking')
    return { kind: 'ranks', count, selection: { ids }, depth: data.depth ?? 100 }
  const request = { selection: { kind: 'ids' as const, ids }, source: 'leading' as const }
  return { kind: 'figures', count, request: { ...request, fillGaps: false, fresh: data.fresh } }
}
