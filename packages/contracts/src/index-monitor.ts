import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { shortText } from './documents.ts'
import { PagePath } from './fetch.ts'
import { Inspect, Inspection } from './google.ts'
import { SourceFailure } from './sources.ts'

// The watch of a whole website in the Google index. Google allows 2,000 requests per
// property and day, so a full round over 50,000 pages takes about a month.
export const indexPageLimit = 50_000
export const indexCheckLimit = 25

const count = z.int().nonnegative()
const at = z.int().positive()

// The order is the stored number of a status, starting at 1 (data.index_page.state).
export const IndexStatus = z.enum([
  'indexed',
  'crawled',
  'discovered',
  'unknown',
  'canonical',
  'noindex',
  'robots',
  'missing',
  'soft404',
  'redirect',
  'fetch',
  'other',
])
export type IndexStatus = z.infer<typeof IndexStatus>

// A loss counts after two readings on different days. Until then it is pending.
export const IndexMove = z.enum(['dropped', 'gained', 'pending'])
export type IndexMove = z.infer<typeof IndexMove>

export const IndexStatusFilter = z.enum([...IndexStatus.options, 'excluded', 'unchecked'])
export type IndexStatusFilter = z.infer<typeof IndexStatusFilter>
export const IndexAge = z.enum(['recent', 'older', 'never'])
export type IndexAge = z.infer<typeof IndexAge>

export const IndexFilter = z.strictObject({
  status: IndexStatusFilter.optional(),
  move: IndexMove.optional(),
  age: IndexAge.optional(),
  text: z.string().trim().min(1).max(200).optional(),
})
export type IndexFilter = z.infer<typeof IndexFilter>

export const IndexSource = z.strictObject({ source: z.uuid() })
export type IndexSource = z.infer<typeof IndexSource>

const byStatus = z
  .array(z.strictObject({ status: IndexStatus, count: z.int().positive() }))
  .max(IndexStatus.options.length)
  .refine((rows) => new Set(rows.map((row) => row.status)).size === rows.length)

export const IndexWatch = z.strictObject({
  // Paused by a person, or because Google or the website no longer grants the property.
  pause: z.enum(['user', 'access', 'property', 'permission']).nullable(),
  pages: count.max(indexPageLimit),
  checked: count,
  // Addresses beyond the limit. They stay outside, the ones without clicks first.
  skipped: count,
  round: z.strictObject({
    first: z.boolean(),
    done: count,
    days: z.int().positive(),
    endsAt: at.nullable(),
  }),
  quota: z.strictObject({ used: count, limit: z.int().positive() }),
  statuses: byStatus,
  // Pages per kind of change, by their status now.
  moves: z.strictObject({ dropped: byStatus, gained: byStatus, pending: byStatus }),
  days: z.array(z.strictObject({ day: z.iso.date(), gained: count, dropped: count })).max(28),
})
export type IndexWatch = z.infer<typeof IndexWatch>

// Without a watch the answer says what it would cover.
export const IndexState = z.strictObject({
  workspaceId: WorkspaceId,
  source: z.uuid(),
  watch: IndexWatch.nullable(),
  offer: z
    .strictObject({
      found: count,
      pages: count.max(indexPageLimit),
      days: z.int().positive(),
      limit: z.int().positive(),
    })
    .nullable(),
})
export type IndexState = z.infer<typeof IndexState>

export const IndexSort = z.enum(['clicks', 'path', 'checked', 'since'])
export type IndexSort = z.infer<typeof IndexSort>
export const IndexPageQuery = IndexSource.extend({
  filter: IndexFilter,
  sort: IndexSort,
  descending: z.boolean(),
  page: z.int().min(1).max(5000),
  size: z.int().min(10).max(100),
})
export type IndexPageQuery = z.infer<typeof IndexPageQuery>

export const IndexPage = z.strictObject({
  id: z.int().positive(),
  path: PagePath,
  status: IndexStatus.nullable(),
  checkedAt: at.nullable(),
  crawledAt: at.nullable(),
  clicks: count,
  impressions: count,
  move: z.strictObject({ kind: IndexMove, was: IndexStatus, at }).nullable(),
})
export type IndexPage = z.infer<typeof IndexPage>
export const IndexPageList = z.strictObject({
  workspaceId: WorkspaceId,
  total: count,
  page: z.int().positive(),
  rows: z.array(IndexPage).max(100),
})
export type IndexPageList = z.infer<typeof IndexPageList>

// An export walks by page number, so a check in between neither repeats nor skips a page.
export const IndexExportQuery = IndexSource.extend({ filter: IndexFilter, after: count })
export type IndexExportQuery = z.infer<typeof IndexExportQuery>
export const IndexExport = z.strictObject({
  workspaceId: WorkspaceId,
  rows: z.array(IndexPage).max(1000),
  next: z.int().positive().nullable(),
})
export type IndexExport = z.infer<typeof IndexExport>

export const IndexPageRequest = IndexSource.extend({ page: z.int().positive() })
export type IndexPageRequest = z.infer<typeof IndexPageRequest>
export const IndexPageDetail = z.strictObject({
  workspaceId: WorkspaceId,
  row: IndexPage,
  // The address Google chose instead of this one.
  canonical: shortText(1100).nullable(),
  nextAt: at.nullable(),
  history: z.array(z.strictObject({ at, status: IndexStatus })).max(50),
})
export type IndexPageDetail = z.infer<typeof IndexPageDetail>

export const IndexCommand = IndexSource.extend({ action: z.enum(['start', 'pause', 'resume']) })
export type IndexCommand = z.infer<typeof IndexCommand>

// An immediate check reads through the same quota and updates the watched page.
export const IndexCheck = IndexSource.extend({
  paths: z
    .array(Inspect.shape.paths.element)
    .min(1)
    .max(indexCheckLimit)
    .refine((paths) => paths.length === new Set(paths).size),
})
export type IndexCheck = z.infer<typeof IndexCheck>
export const IndexCheckResult = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    at,
    items: z.array(z.strictObject({ status: IndexStatus, inspection: Inspection })).max(indexCheckLimit),
  }),
  z.strictObject({ ok: z.literal(false), issue: SourceFailure }),
])
export type IndexCheckResult = z.infer<typeof IndexCheckResult>
