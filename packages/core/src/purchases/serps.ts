import { ResultHistoryOrder, ResultPagesOrder } from '@crawlfoundry/contracts/agent/serp-lookups'
import { lookupWish } from '../serp-lookup-orders.ts'
import { dataSource } from './data.ts'

// Current result pages of any phrase.
export const resultPages = dataSource({
  kind: 'research.serps',
  order: 'serps',
  input: ResultPagesOrder,
  wish: (wish) => lookupWish({ kind: 'serps', ...wish }),
})
// The result pages of the last twelve months, about one a month.
export const resultHistory = dataSource({
  kind: 'research.serp_history',
  order: 'serp_history',
  input: ResultHistoryOrder,
  wish: (wish) => lookupWish({ kind: 'serp_history', ...wish }),
})
