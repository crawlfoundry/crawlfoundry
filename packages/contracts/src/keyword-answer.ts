import { z } from 'zod'
import { WorkspaceId } from './access.ts'

// The frame of every short answer about research and saved keywords. Times are
// Unix milliseconds. A value nobody measured is null and never 0.
export const count = z.int().nonnegative()
export const instant = z.int().positive()

// Why a value is null, the same words as in every answer to agents.
export const GapReason = z.enum([
  'not_measured',
  'not_connected',
  'not_shared',
  'no_right',
  'expired',
  'not_delivered',
])
export type GapReason = z.infer<typeof GapReason>
export const Gap = z.strictObject({ fields: z.array(z.string().max(80)).min(1), reason: GapReason })
export type Gap = z.infer<typeof Gap>
export const AnswerSource = z.enum(['entered', 'purchased', 'search_console', 'calculated', 'mixed'])

export const answer = {
  workspaceId: WorkspaceId,
  // When the newest value was measured. Null without one.
  asOf: instant.nullable(),
  source: AnswerSource,
  // How many of the entries carry the main value.
  coverage: z.strictObject({ known: count, total: count }),
  missing: z.array(Gap).max(20),
}

export const answerLimit = 500
export const Paging = {
  limit: z.int().min(1).max(answerLimit).default(50),
  offset: z.int().min(0).max(1000000).default(0),
}
// next: the offset that continues the same question, null at the end.
export const pageOf = <T extends z.ZodType>(row: T) => ({
  total: count,
  next: z.int().positive().nullable(),
  rows: z.array(row).max(answerLimit),
})
export const nextOffset = (offset: number, shown: number, total: number) =>
  shown > 0 && offset + shown < total ? offset + shown : null
export function pageRows<T>(rows: readonly T[], { limit, offset }: { limit: number; offset: number }) {
  const shown = rows.slice(offset, offset + limit)
  return { total: rows.length, next: nextOffset(offset, shown.length, rows.length), rows: shown }
}
// '-volume' sorts from the largest value down.
export function sortBy<const F extends string>(...by: F[]) {
  const names = by.flatMap((name): (F | `-${F}`)[] => [name, `-${name}`])
  return z.enum(names as [F | `-${F}`, ...(F | `-${F}`)[]])
}
export function sorted<F extends string>(sort: F | `-${F}`): { by: F; desc: boolean } {
  const desc = sort.startsWith('-')
  return { by: (desc ? sort.slice(1) : sort) as F, desc }
}
