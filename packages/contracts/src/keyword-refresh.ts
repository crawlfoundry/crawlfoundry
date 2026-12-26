import { z } from 'zod'
import { Cents } from './access.ts'
import { count } from './keyword-answer.ts'
import { batchOrders, BatchQuote } from './keyword-orders.ts'
import { BulkFilter } from './keywords.ts'

// Renewing outdated keyword figures. The selection is a filter of the keyword table, so
// also a list ({ list: 'Name' }), a topic or a tag.

// Bought figures are reused for 30 days. Nothing younger is ever ordered again.
export const refreshDays = 30
export const refreshKeywords = batchOrders * 100
export const RefreshRequest = z.strictObject({
  filter: BulkFilter.default({}),
  olderThanDays: z.int().min(refreshDays).max(365).default(refreshDays),
  // Also keywords that never got figures.
  missing: z.boolean().default(true),
  // The most keywords and the most money of one run. What does not fit waits for the next.
  keywords: z.int().min(1).max(refreshKeywords).default(refreshKeywords),
  maximumCents: Cents.positive().optional(),
})
export type RefreshRequest = z.input<typeof RefreshRequest>
export const RefreshPreview = z.strictObject({
  // Keywords of the selection, those without current figures and the ones that cannot be
  // ordered because their figures belong to a place.
  total: count,
  due: count,
  unsuited: count,
  // Due keywords that wait for the next run, and what held them back.
  waiting: count,
  limit: z.enum(['keywords', 'maximum']).nullable(),
  // Oldest figures first. Null when nothing is due or not even one keyword fits the maximum.
  batch: BatchQuote.nullable(),
})
export type RefreshPreview = z.infer<typeof RefreshPreview>
