import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Day, Window } from './analytics.ts'
import { MarketDomain } from './market-domain.ts'
import { MarketKey } from './domain-profile.ts'
import { Intent, Market } from './keywords.ts'
import { WebsiteDomain } from './settings.ts'

// What the short answers of the domain, competitor and backlink views share. A value nobody
// measured is null and never 0.

export const count = z.int().nonnegative()
export const amount = z.number().nonnegative()
export const share = z.number().min(0).max(1)

// A market the caller leaves out is the one of the website.
export const DomainScope = { domain: MarketDomain, market: Market.optional() }
// Without days the last 90 days.
export const PeriodScope = { period: Window.optional() }

export const listLimit = 500
export const Paging = {
  limit: z.int().min(1).max(listLimit).default(50),
  cursor: z
    .string()
    .regex(/^[1-9]\d{0,5}$/)
    .optional(),
}
export const skipOf = (cursor: string | undefined) => (cursor ? Number(cursor) : 0)
export const pageOf = <T extends z.ZodType>(row: T) => ({
  total: count,
  rows: z.array(row).max(listLimit),
  nextCursor: z.string().nullable(),
})
export const nextCursor = (skip: number, shown: number, total: number) =>
  shown > 0 && skip + shown < total && skip + shown < 1000000 ? String(skip + shown) : null
export function cut<T>(
  rows: readonly T[],
  { limit, cursor }: { limit: number; cursor?: string | undefined },
) {
  const skip = skipOf(cursor)
  const shown = rows.slice(skip, skip + limit)
  return { total: rows.length, rows: shown, nextCursor: nextCursor(skip, shown.length, rows.length) }
}

// Unknown values come last in either direction.
export function sortBy<T>(
  rows: readonly T[],
  key: (row: T) => number | string | null | undefined,
  descending: boolean,
) {
  return rows
    .map((row) => ({ row, value: key(row) ?? null }))
    .sort((a, b) => {
      if (a.value === null || b.value === null)
        return Number(a.value === null) - Number(b.value === null)
      const delta =
        typeof a.value === 'number' && typeof b.value === 'number'
          ? a.value - b.value
          : String(a.value).localeCompare(String(b.value))
      return descending ? -delta : delta
    })
    .map(({ row }) => row)
}

export const NumberRange = z
  .strictObject({ min: z.number().optional(), max: z.number().optional() })
  .refine(({ min, max }) => min === undefined || max === undefined || min <= max)
export type NumberRange = z.infer<typeof NumberRange>

export const answered = {
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  market: MarketKey,
}
// The saved parts behind an answer with their day, and the parts nobody fetched yet.
export const InsightPart = z.enum(['figures', 'rankings', 'rivals', 'pages', 'links', 'daily', 'gaps'])
export type InsightPart = z.infer<typeof InsightPart>
export const coverage = {
  parts: z.array(z.strictObject({ part: InsightPart, day: Day })).max(InsightPart.options.length),
  missing: z.array(InsightPart).max(InsightPart.options.length),
}

// The saved lists a website fetched itself. An id goes into the trash as domains.snapshot or
// backlinks.snapshot.
export const SavedListQuery = z.strictObject({ domain: MarketDomain.optional(), ...Paging })
export type SavedListQuery = z.input<typeof SavedListQuery>
export const SavedLists = z.strictObject({
  workspaceId: WorkspaceId,
  // Whether the person may put them into the trash.
  canManage: z.boolean(),
  ...pageOf(
    z.strictObject({
      id: z.string().max(100),
      domain: WebsiteDomain,
      parts: z.array(z.string().max(40)).max(40),
      market: MarketKey,
      // The competitor of a comparison and the folder or page of a list for a part.
      rival: z.string().max(253).nullable(),
      target: z.string().max(2100).nullable(),
      day: Day,
      rows: count,
      fetchedAt: z.int().positive(),
    }),
  ),
})

const SavedList = SavedLists.shape.rows.element
// One of them with its rows as they were delivered.
export const SavedListRead = z.strictObject({ id: z.string().min(1).max(100), ...Paging })
export type SavedListRead = z.input<typeof SavedListRead>
export const SavedListRows = z.strictObject({
  workspaceId: WorkspaceId,
  list: SavedList,
  ...pageOf(
    z.strictObject({
      n: z.int().positive(),
      part: z.string().max(40),
      values: z.record(z.string(), z.unknown()),
    }),
  ),
})

export const intentShare = z.strictObject({ intent: Intent, keywords: count, share })
