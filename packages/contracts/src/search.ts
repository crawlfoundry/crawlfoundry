import { z } from 'zod'
import { OrganizationId, PackageId, UrlId, WorkspaceId } from './access.ts'
import { searchTerm } from './agent/common.ts'
import { DocumentId } from './document-id.ts'
import { KeywordId, Phrase } from './keyword-filters.ts'

export const SearchQuery = z.strictObject({
  text: z
    .string()
    .regex(/^[^\p{Cc}\p{Cf}]*$/u)
    .pipe(searchTerm(200, 2).regex(/^.{2,100}$/su)),
})
export type SearchQuery = z.infer<typeof SearchQuery>
export const ProgramSearch = SearchQuery.extend({
  perKind: z.int().min(1).max(4).optional().describe('Up to four matches per kind.'),
})
export const SearchKind = z.enum(['keyword', 'page', 'task', 'report'])
export type SearchKind = z.infer<typeof SearchKind>
// All matches in pages. Without a kind every group answers with that page.
export const searchPageSize = 8
export const SearchPage = SearchQuery.extend({
  kind: SearchKind.optional(),
  page: z.int().min(1).max(10_000).default(1),
})
export type SearchPage = z.input<typeof SearchPage>
export const SearchTarget = z.strictObject({ kind: SearchKind, id: z.uuid().toLowerCase() })
export type SearchTarget = z.infer<typeof SearchTarget>
export const ForgetSearch = z.union([SearchTarget, z.strictObject({ all: z.literal(true) })])
export type ForgetSearch = z.infer<typeof ForgetSearch>

const keyword = z.strictObject({
  kind: z.literal('keyword'),
  id: KeywordId,
  name: Phrase,
  position: z.int().min(1).max(100).nullable(),
})
const page = z.strictObject({
  kind: z.literal('page'),
  id: UrlId,
  name: z.string().min(1),
  title: z.string().max(320).nullable(),
})
const task = z.strictObject({
  kind: z.literal('task'),
  id: PackageId,
  number: z.int().positive(),
  name: z.string().min(1),
  state: z.enum([
    'open',
    'declined',
    'waiting',
    'done',
    'expired',
    'fixed',
    'still_present',
    'not_checked',
    'not_comparable',
    'improved',
    'unchanged',
    'worse',
  ]),
})
const report = z.strictObject({
  kind: z.literal('report'),
  id: DocumentId,
  name: z.string().min(1).max(400),
  state: z.enum(['draft', 'ready']),
})
export const SearchHit = z.discriminatedUnion('kind', [keyword, page, task, report])
export type SearchHit = z.infer<typeof SearchHit>
const common = { workspaceId: WorkspaceId, incomplete: z.array(SearchKind).max(4) }
export const SearchResults = z.strictObject({
  ...common,
  keyword: z.array(keyword).max(4).optional(),
  page: z.array(page).max(4).optional(),
  task: z.array(task).max(4).optional(),
  report: z.array(report).max(4).optional(),
})
export type SearchResults = z.infer<typeof SearchResults>
const paged = <Hit extends z.ZodType>(hit: Hit) =>
  z.strictObject({ total: z.int().nonnegative(), items: z.array(hit).max(searchPageSize) }).optional()
export const SearchPages = z.strictObject({
  ...common,
  keyword: paged(keyword),
  page: paged(page),
  task: paged(task),
  report: paged(report),
})
export type SearchPages = z.infer<typeof SearchPages>
export const RecentSearches = z.strictObject({
  ...common,
  items: z.array(z.strictObject({ hit: SearchHit, openedAt: z.int().positive() })).max(20),
})
export type RecentSearches = z.infer<typeof RecentSearches>
export const SearchExtract = z.strictObject({
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  items: z.array(SearchTarget.extend({ openedAt: z.int().positive() })).max(20),
})
export const SearchChanged = z.strictObject({ workspaceId: WorkspaceId })
