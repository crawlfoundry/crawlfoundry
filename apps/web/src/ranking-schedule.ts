import { sameMarket } from '@crawlfoundry/contracts/documents'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import type { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'

// A ranking schedule measures one market of tracked national keywords, priced together.
export function scheduleIssue(rows: KeywordRow[], quote: KeywordQuote) {
  const first = rows[0]
  if (
    !first ||
    quote.kind !== 'tracking' ||
    !quote.fresh ||
    !quote.depth ||
    quote.items.length !== rows.length ||
    !rows.every(
      (row) =>
        row.tracked && quote.items.some((item) => item.id === row.id && item.version === row.version),
    )
  )
    return 'rcSelection'
  if (rows.some((row) => row.location !== null || !sameMarket(first, row))) return 'rcMarket'
  if (quote.items.some((item) => item.pending || item.id !== item.unit)) return 'rcPending'
  return null
}
