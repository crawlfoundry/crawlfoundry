import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Day, Window } from './analytics.ts'
import { BacklinkView, LinkFlag, LinkNote, LinkState, searchImportRows } from './backlinks.ts'
import { CompareGap, inOrder } from './domain-insights.ts'
import { count, NumberRange, pageOf, Paging } from './market-insights.ts'
import { MarketDomain } from './market-domain.ts'
import { dashboardSpans, periodSteps } from './monitoring.ts'
import { WebsiteDomain } from './settings.ts'

// The backlink views as short answers (docs/backlinks.md), the marks people set on linking
// domains and the saved Search Console link reports.

const score = z.int().min(0).max(100)

// ---------------------------------------------------------------- overview
export const LinkOverviewQuery = z.strictObject({
  // The website itself when left out.
  domain: MarketDomain.optional(),
  span: z.literal(periodSteps).default(90),
  at: Day.optional(),
})
export type LinkOverviewQuery = z.input<typeof LinkOverviewQuery>
// The overview of the backlinks page without its map of single domains, its list of linked
// addresses and its course. The strongest and the newest domains stand for the map.
const Shown = z.strictObject({
  broken: count.nullable().optional(),
  domain: WebsiteDomain,
  authority: score.nullable(),
  links: count,
  first: Day.nullable(),
  state: LinkState,
})
export const LinkOverview = BacklinkView.omit({
  map: true,
  linked: true,
  course: true,
  months: true,
  states: true,
  rivals: true,
}).extend({
  strongest: z.array(Shown).max(10),
  recent: z.array(Shown).max(10),
  lost: z.array(Shown).max(10),
})
export type LinkOverview = z.infer<typeof LinkOverview>

// ---------------------------------------------------------------- marks
export const markLimit = 5000
export const LinkMarkChange = z
  .strictObject({
    domains: z.array(WebsiteDomain).min(1).max(500),
    // Null takes the mark away. A field that is left out stays as it is.
    flag: LinkFlag.nullable().optional(),
    note: LinkNote.nullable().optional(),
  })
  .refine(({ flag, note }) => flag !== undefined || note !== undefined)
export type LinkMarkChange = z.input<typeof LinkMarkChange>
export const LinkMark = z.strictObject({
  domain: WebsiteDomain,
  flag: LinkFlag.nullable(),
  note: LinkNote.nullable(),
  changedAt: z.int().positive(),
})
export type LinkMark = z.infer<typeof LinkMark>
export const LinkMarksChanged = z.strictObject({ workspaceId: WorkspaceId, changed: count })
export const LinkMarkQuery = z.strictObject({ flag: LinkFlag.optional(), ...Paging })
export type LinkMarkQuery = z.input<typeof LinkMarkQuery>
export const LinkMarks = z.strictObject({ workspaceId: WorkspaceId, ...pageOf(LinkMark) })

// ---------------------------------------------------------------- changes between two days
export const LinkChangeQuery = z
  .strictObject({
    domain: MarketDomain.optional(),
    of: z.enum(['domains', 'links']).default('domains'),
    // Neither of them: the last two lists that can be compared.
    from: Day.optional(),
    to: Day.optional(),
    state: z.enum(['new', 'lost']).optional(),
    authority: NumberRange.optional(),
    // Only these linking domains.
    domains: z.array(WebsiteDomain).min(1).max(100).optional(),
    ...Paging,
  })
  .refine(inOrder, { path: ['from'] })
export const LostTaskQuery = z
  .strictObject({
    domains: z.array(WebsiteDomain).min(1).max(20),
    from: Day.optional(),
    to: Day.optional(),
  })
  .refine(inOrder, { path: ['from'] })
export type LinkChangeQuery = z.input<typeof LinkChangeQuery>
const Stand = z.strictObject({ day: Day, rows: count, whole: z.boolean() })
export const LinkChanges = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  of: z.enum(['domains', 'links']),
  // The newest saved list on or before each day.
  earlier: Stand.nullable(),
  later: Stand.nullable(),
  // Null: both lists are complete, so gained and lost entries are proven.
  unknown: CompareGap.nullable(),
  counts: z.strictObject({ new: count, lost: count }).nullable(),
  ...pageOf(
    z.strictObject({
      state: z.enum(['new', 'lost']),
      domain: WebsiteDomain,
      // The linking page, its target and the clickable text. Of a domain: one of its saved links.
      from: z.string().max(2100).nullable(),
      to: z.string().max(2100).nullable(),
      anchor: z.string().max(300).nullable(),
      follow: z.boolean().nullable(),
      links: count.nullable(),
      authority: score.nullable(),
      first: Day.nullable(),
    }),
  ),
})

// ---------------------------------------------------------------- pages without links
export const UnlinkedPageQuery = z.strictObject({
  span: z.literal(dashboardSpans).default(30),
  search: z.string().trim().min(1).max(200).optional(),
  minClicks: count.default(1),
  sort: z.enum(['page', 'clicks', 'impressions']).default('clicks'),
  direction: z.enum(['asc', 'desc']).optional(),
  ...Paging,
})
export type UnlinkedPageQuery = z.input<typeof UnlinkedPageQuery>
export const UnlinkedPages = z.strictObject({
  workspaceId: WorkspaceId,
  // The days the search figures cover and the day of the link list.
  period: Window.nullable(),
  linkDay: Day.nullable(),
  // The link list is an excerpt, so a page may still have a link.
  partial: z.boolean(),
  // searchRight: the program may not read the Search Console.
  missing: z.array(z.enum(['searchConsole', 'searchPeriod', 'searchRight', 'links'])).max(3),
  ...pageOf(z.strictObject({ page: z.string().max(2100), clicks: count, impressions: count })),
})

// ---------------------------------------------------------------- Search Console imports
export const LinkImports = z.strictObject({
  workspaceId: WorkspaceId,
  canManage: z.boolean(),
  imports: z
    .array(
      z.strictObject({
        day: Day,
        domains: count,
        links: count.max(searchImportRows),
        pages: count.max(searchImportRows),
        importedAt: z.int().positive(),
      }),
    )
    .max(400),
})
export const LinkImportRemoval = z.strictObject({ day: Day })
export type LinkImportRemoval = z.infer<typeof LinkImportRemoval>
export const LinkImportRemoved = z.strictObject({ workspaceId: WorkspaceId, day: Day })
