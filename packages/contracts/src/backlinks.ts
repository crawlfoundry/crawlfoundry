import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Day } from './analytics.ts'
import { Description, Market, PublicPage } from './keywords.ts'
import { periodSteps } from './monitoring.ts'
import { WebsiteDomain } from './settings.ts'
import { LinkAttribute, LinkPosition, LinkType } from './documents.ts'
import { LinkReportType } from './market-reports.ts'

// The backlink situation of one domain (docs/backlinks.md): read from the saved,
// dated link observations of the workspace. Nothing here starts a purchase.

const count = z.int().nonnegative()
const score = z.int().min(0).max(100)
const span = z.literal(periodSteps)

export const BacklinkQuery = z.strictObject({
  domain: WebsiteDomain,
  span,
  // An earlier day to read the situation as of. Absent means today.
  at: Day.optional(),
})
export type BacklinkQuery = z.infer<typeof BacklinkQuery>

// The modules a page reads. Single links are their own purchase kind.
export const BacklinkModule = z.enum([...LinkReportType.options, 'links'])
export type BacklinkModule = z.infer<typeof BacklinkModule>

export const LinkState = z.enum(['active', 'new', 'lost'])
export type LinkState = z.infer<typeof LinkState>
export const AnchorKind = z.enum(['brand', 'topic', 'url', 'generic', 'empty'])
export type AnchorKind = z.infer<typeof AnchorKind>
export const ScorePart = z.enum(['strength', 'quality', 'diversity', 'momentum'])
export type ScorePart = z.infer<typeof ScorePart>
export const ScoreAction = z.enum([
  'earnFirstLinks',
  'fixBrokenTargets',
  'reviewSpam',
  'stopLosses',
  'diversifyAnchors',
  'buildAuthority',
  'keepMomentum',
])
export type ScoreAction = z.infer<typeof ScoreAction>

const Totals = z.strictObject({
  date: Day,
  domains: count.nullable(),
  links: count,
  authority: score.nullable(),
  nofollow: count.nullable(),
  broken: count.nullable(),
  brokenPages: count.nullable(),
  spam: score.nullable(),
  ips: count.nullable(),
  subnets: count.nullable(),
})
const Changes = z.strictObject({
  newDomains: count.nullable(),
  lostDomains: count.nullable(),
  newLinks: count,
  lostLinks: count,
})
// One point of the course: totals of a day or month end, gained and lost in it.
const Point = z.strictObject({
  date: Day,
  domains: count.nullable(),
  links: count.nullable(),
  authority: score.nullable(),
  newDomains: count.nullable(),
  lostDomains: count.nullable(),
  newLinks: count.nullable(),
  lostLinks: count.nullable(),
})
export type BacklinkPoint = z.infer<typeof Point>
const Share = z.strictObject({ name: Description, count })

export const BacklinkView = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  own: z.boolean(),
  market: Market,
  period: z.strictObject({ from: Day, to: Day }),
  previous: z.strictObject({ from: Day, to: Day }),
  // The newest saved day of each module up to the day read.
  modules: z.partialRecord(BacklinkModule, Day),
  // Earlier days with saved observations and their modules.
  states: z.array(z.strictObject({ date: Day, modules: z.array(BacklinkModule) })).max(60),
  totals: Totals.nullable(),
  before: Totals.nullable(),
  changes: z.strictObject({ current: Changes, previous: Changes.nullable() }).nullable(),
  course: z
    .strictObject({
      unit: z.enum(['day', 'month']),
      points: z.array(Point).max(500),
      previous: z.array(Point).max(500),
    })
    .nullable(),
  score: z
    .strictObject({
      total: score,
      parts: z.strictObject({
        strength: score.nullable(),
        quality: score.nullable(),
        diversity: score.nullable(),
        momentum: score.nullable(),
      }),
      action: ScoreAction,
      change: z.int().min(-100).max(100).nullable(),
    })
    .nullable(),
  // Every referring domain by first sighting and authority, newest snapshot first.
  map: z
    .array(
      z.strictObject({
        domain: WebsiteDomain,
        authority: score.nullable(),
        first: Day.nullable(),
        links: count,
        state: LinkState,
        spam: z.boolean(),
      }),
    )
    .max(1500),
  steps: z.array(
    z.strictObject({
      id: z.enum(['lost', 'broken', 'spam', 'unlinked']),
      count,
      detail: count,
    }),
  ),
  anchors: z
    .strictObject({
      total: count,
      distinct: count,
      groups: z.array(z.strictObject({ kind: AnchorKind, links: count })),
      top: z.strictObject({ anchor: z.string().max(300), links: count, kind: AnchorKind }).nullable(),
      // The most frequent anchors with text, most links first.
      leaders: z
        .array(z.strictObject({ anchor: z.string().max(300), links: count, kind: AnchorKind }))
        .max(5),
      // 0 to 100: how strongly one topic anchor dominates.
      risk: score,
    })
    .nullable(),
  features: z
    .strictObject({
      attributes: z.array(Share),
      types: z.array(Share),
      locations: z.array(Share),
      links: count,
    })
    .nullable(),
  signals: z.strictObject({
    spam: score.nullable(),
    spamDomains: count.nullable(),
    spamLinks: count.nullable(),
    follow: count.nullable(),
    links: count.nullable(),
    brokenLinks: count.nullable(),
    brokenPages: count.nullable(),
    redirects: count.nullable(),
    ips: count.nullable(),
    subnets: count.nullable(),
    domains: count.nullable(),
  }),
  authority: z
    .strictObject({ buckets: z.array(count).length(10), median: score, domains: count })
    .nullable(),
  origin: z
    .strictObject({
      tlds: z.array(Share),
      countries: z.array(Share),
      platforms: z.array(Share),
      links: count,
    })
    .nullable(),
  pages: z.array(
    z.strictObject({
      url: PublicPage,
      links: count,
      domains: count.nullable(),
      status: z.int().min(100).max(599).nullable(),
    }),
  ),
  // Linked addresses of the domain (host and path), to find pages without links.
  linked: z.array(z.string().max(2100)).max(3000),
  rivals: z.array(
    z.strictObject({
      domain: WebsiteDomain,
      own: z.boolean(),
      date: Day.nullable(),
      points: z.array(z.strictObject({ date: Day, domains: count.nullable() })).max(40),
    }),
  ),
})
export type BacklinkView = z.infer<typeof BacklinkView>

export const BacklinkTableName = z.enum(['domains', 'links', 'anchors', 'pages'])
export type BacklinkTableName = z.infer<typeof BacklinkTableName>
export const backlinkFilters = {
  domains: ['all', 'new', 'lost', 'strong', 'spam'],
  links: ['all', 'new', 'lost', 'follow', 'broken'],
  anchors: ['all', 'brand', 'topic', 'url', 'generic', 'empty'],
  pages: ['all', 'broken', 'redirect'],
} as const
export const backlinkSorts = {
  domains: ['domain', 'authority', 'links', 'first', 'spam'],
  links: ['from', 'anchor', 'to', 'authority', 'first', 'status'],
  anchors: ['anchor', 'links', 'domains', 'first'],
  pages: ['url', 'links', 'domains', 'status'],
} as const
export const BacklinkTableQuery = BacklinkQuery.safeExtend({
  table: BacklinkTableName,
  filter: z.string().max(20).default('all'),
  sort: z.string().max(20).optional(),
  descending: z.boolean().default(true),
  text: z.string().trim().max(200).default(''),
  page: z.int().min(1).max(10000).default(1),
  size: z.union([z.literal(10), z.literal(25), z.literal(50), z.literal(100)]).default(25),
}).refine(
  (q) =>
    (backlinkFilters[q.table] as readonly string[]).includes(q.filter) &&
    (q.sort === undefined || (backlinkSorts[q.table] as readonly string[]).includes(q.sort)),
)
export type BacklinkTableQuery = z.input<typeof BacklinkTableQuery>

const DomainRow = z.strictObject({
  domain: WebsiteDomain,
  authority: score.nullable(),
  links: count,
  nofollow: count.nullable(),
  first: Day.nullable(),
  state: LinkState,
  spam: score.nullable(),
  broken: count.nullable(),
})
const LinkRow = z.strictObject({
  from: PublicPage,
  to: PublicPage,
  anchor: z.string().max(300).nullable(),
  follow: z.boolean().nullable(),
  attributes: z.array(LinkAttribute),
  type: LinkType.nullable(),
  position: LinkPosition.nullable(),
  authority: score.nullable(),
  domainAuthority: score.nullable(),
  first: Day.nullable(),
  seen: Day.nullable(),
  state: LinkState,
  status: z.int().min(100).max(599).nullable(),
  spam: score.nullable(),
  title: z.string().max(300).nullable(),
  before: z.string().max(200).nullable(),
  after: z.string().max(200).nullable(),
  outbound: count.nullable(),
  country: z.string().max(2).nullable(),
})
const AnchorRow = z.strictObject({
  anchor: z.string().max(300).nullable(),
  kind: AnchorKind,
  links: count,
  domains: count.nullable(),
  nofollow: count.nullable(),
  first: Day.nullable(),
})
const PageRow = z.strictObject({
  url: PublicPage,
  links: count,
  domains: count.nullable(),
  nofollow: count.nullable(),
  first: Day.nullable(),
  status: z.int().min(100).max(599).nullable(),
})
export type BacklinkDomainRow = z.infer<typeof DomainRow>
export type BacklinkLinkRow = z.infer<typeof LinkRow>
export type BacklinkAnchorRow = z.infer<typeof AnchorRow>
export type BacklinkPageRow = z.infer<typeof PageRow>

const tablePage = {
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  // Day of the saved observation the rows come from.
  date: Day.nullable(),
  page: z.int().min(1),
  size: z.int().min(1).max(100),
  total: count,
  // Rows per filter before the text search.
  counts: z.record(z.string(), count),
  // The supplier's full count when the saved rows are an excerpt.
  reported: count.nullable(),
}
export const BacklinkTable = z.discriminatedUnion('table', [
  z.strictObject({ table: z.literal('domains'), ...tablePage, rows: z.array(DomainRow).max(100) }),
  z.strictObject({ table: z.literal('links'), ...tablePage, rows: z.array(LinkRow).max(100) }),
  z.strictObject({ table: z.literal('anchors'), ...tablePage, rows: z.array(AnchorRow).max(100) }),
  z.strictObject({ table: z.literal('pages'), ...tablePage, rows: z.array(PageRow).max(100) }),
])
export type BacklinkTable = z.infer<typeof BacklinkTable>

// The purchases a page offers, grouped as the sources a person chooses.
export const BacklinkSource = z.enum(['profile', 'domains', 'links', 'anchors', 'rivals'])
export type BacklinkSource = z.infer<typeof BacklinkSource>
export const BacklinkPart = z.strictObject({
  domain: WebsiteDomain,
  module: BacklinkModule,
  rows: z.int().min(1).max(2000),
  maximumCents: z.int().nonnegative(),
})
export type BacklinkPart = z.infer<typeof BacklinkPart>
export const BacklinkPrices = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  market: Market,
  // Only people who manage the website can buy. Without an offer nothing can be bought.
  canBuy: z.boolean(),
  direct: z.boolean(),
  sources: z.array(
    z.strictObject({
      id: BacklinkSource,
      parts: z.array(BacklinkPart).max(12),
      maximumCents: z.int().nonnegative(),
      // The fewest rows of a list module, for the label.
      rows: z.int().min(0).max(2000).nullable(),
    }),
  ),
})
export type BacklinkPrices = z.infer<typeof BacklinkPrices>
// A purchase under this amount in cents starts at once. From it on a person confirms it first.
export const directStartCents = 10
