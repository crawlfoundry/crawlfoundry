import { z } from 'zod'
import { DataSupplier } from './supplier-names.ts'
import { WorkspaceId } from './access.ts'
import { Day } from './analytics.ts'
import { Description, Market, PublicPage } from './keywords.ts'
import { periodSteps, type SearchResult } from './monitoring.ts'
import { WebsiteDomain } from './settings.ts'
import { MarketDomain, secondLevel } from './market-domain.ts'
import { MarketTarget } from './market-target.ts'
import { TargetLinkReportType } from './target-report.ts'
import { LinkAttribute, LinkPosition, LinkType } from './documents.ts'
import { MarketPreviewId } from './market-orders.ts'
import { LinkReportType } from './market-reports.ts'
import { reasonEnum } from './errors.ts'

// The backlink situation of one domain (docs/backlinks.md): read from the saved,
// dated link observations of the workspace. Nothing here starts a purchase.

const count = z.int().nonnegative()
const score = z.int().min(0).max(100)
const span = z.literal(periodSteps)

export const BacklinkQuery = z.strictObject({
  domain: MarketDomain,
  span,
  // Use the saved search report or match an explicit list of host and path keys.
  clicked: z.union([z.literal('stored'), z.array(z.string().max(2100)).max(5000)]).optional(),
  // An earlier day to read the situation as of. Absent means today.
  at: Day.optional(),
})
export type BacklinkQuery = z.infer<typeof BacklinkQuery>

// Match backlink targets to search results by host and path, ignoring www and trailing slashes.
export function pageKey(url: string) {
  const parsed = URL.parse(url)
  if (!parsed) return undefined
  const path = parsed.pathname === '/' ? '/' : parsed.pathname.replace(/\/+$/u, '') || '/'
  return parsed.hostname.toLowerCase().replace(/^www\./u, '') + path
}

// Keep the same row for each address when matching targets and displaying clicks.
export type SearchPage = { url: string; clicks: number; position: number | null }
export function searchPageMap(pages: readonly SearchResult[]) {
  const map = new Map<string, SearchPage>()
  for (const { name, clicks, position } of pages) {
    const key = pageKey(name)
    if (key) map.set(key, { url: name, clicks, position })
  }
  return map
}

// Why a purchased part failed (jobs.market_order.failure). Never a supplier answer.
// Before dispatch: balance (prepaid supplier balance below the maximum), rates
// (supplier rate card differs from the catalogue), tariff (area not enabled by the
// operator), account (login refused or account suspended), busy (account check
// throttled or unanswered, try again). unfunded marks older orders without reason.
// expired: its turn did not come within a day. revoked: access, module or session
// ended first. undelivered: the supplier answered, but the report was not stored.
// declined: Crawl Foundry did not accept the purchase, nothing was reserved there.
// SQL check: jobs.market_order market_failure.
export const marketFailureFamily = {
  unfunded: 'user',
  rejected: 'user',
  unreadable: 'internal',
  oversized: 'internal',
  late: 'transient',
  tariff: 'operator',
  balance: 'operator',
  rates: 'operator',
  account: 'operator',
  busy: 'transient',
  expired: 'transient',
  revoked: 'user',
  undelivered: 'internal',
  declined: 'transient',
} as const
export const MarketFailure = reasonEnum(marketFailureFamily)
export type MarketFailure = z.infer<typeof MarketFailure>

// The modules a page reads. Single links are their own purchase kind.
export const BacklinkModule = z.enum([...LinkReportType.options, 'links'])
export type BacklinkModule = z.infer<typeof BacklinkModule>

// The three sources of the merged list: the paid link database (L), the Search
// Console link export (S) and the visitor sources (B). Customer labels only.
export const BacklinkOrigin = z.enum(['links', 'search', 'visits'])
export type BacklinkOrigin = z.infer<typeof BacklinkOrigin>

export const LinkState = z.enum(['active', 'new', 'lost'])
export type LinkState = z.infer<typeof LinkState>
// What a person decided about a linking domain (link-insights.ts, market_insights.sql).
export const LinkFlag = z.enum(['important', 'ignored'])
export type LinkFlag = z.infer<typeof LinkFlag>
export const LinkNote = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((text) => !/\p{Cc}/u.test(text.replaceAll('\n', '')))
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
  nofollowDomains: count.nullable().optional(),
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
const Course = z.strictObject({
  unit: z.enum(['day', 'month']),
  points: z.array(Point).max(500),
  previous: z.array(Point).max(500),
})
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
  // First own fetch of the backlinks page for the domain by any website of the
  // customer (UTC ms). Null shows the entry state: saved modules then came from
  // other areas and only make the first fetch cheaper.
  opened: z.int().positive().nullable(),
  // Parts whose newest order failed after the last saved day, with a short reason.
  failed: z
    .array(
      z.strictObject({
        domain: WebsiteDomain,
        module: BacklinkModule,
        reason: MarketFailure.nullable(),
        supplier: DataSupplier.optional(),
        at: z.int().nonnegative(),
      }),
    )
    .max(60),
  // Earlier days with saved observations and their modules.
  states: z.array(z.strictObject({ date: Day, modules: z.array(BacklinkModule) })).max(60),
  totals: Totals.nullable(),
  before: Totals.nullable(),
  // since: first day the current counts include when the daily series starts inside
  // the period (the supplier row limit of the operator caps its days), else null.
  changes: z
    .strictObject({
      current: Changes,
      previous: Changes.nullable(),
      since: Day.nullable(),
      until: Day.optional(),
    })
    .nullable(),
  course: Course.nullable(),
  // Up to 24 monthly observations, including the months before the daily course.
  months: Course.nullable().optional(),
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
        broken: count.nullable().optional(),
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
    // unrated: listed domains without an authority value from the supplier, never counted as 0.
    .strictObject({ buckets: z.array(count).length(10), median: score, domains: count, unrated: count })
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
      broken: count.nullable().optional(),
      status: z.int().min(100).max(599).nullable(),
    }),
  ),
  // Linked addresses of the domain (host and path), to find pages without links.
  linked: z.array(z.string().max(2100)).max(3000),
  // A 1,024-character search address can expand to nine characters per UTF-16 unit.
  unlinked: z
    .array(z.string().max(9 * 1024))
    .max(5000)
    .optional(),
  partialTargets: z.boolean().optional(),
  rivals: z.array(
    z.strictObject({
      domain: WebsiteDomain,
      own: z.boolean(),
      date: Day.nullable(),
      points: z
        .array(
          z.strictObject({
            date: Day,
            domains: count.nullable(),
            links: count.nullable().optional(),
            authority: score.nullable().optional(),
          }),
        )
        .max(40),
    }),
  ),
})
export type BacklinkView = z.infer<typeof BacklinkView>

export const BacklinkTableName = z.enum(['domains', 'links', 'anchors', 'pages'])
export type BacklinkTableName = z.infer<typeof BacklinkTableName>
export const backlinkFilters = {
  domains: ['all', 'new', 'lost', 'strong', 'broken', 'spam'],
  links: ['all', 'new', 'lost', 'follow', 'broken'],
  anchors: ['all', 'brand', 'topic', 'url', 'generic', 'empty'],
  pages: ['all', 'broken', 'redirect'],
} as const
export const backlinkSorts = {
  domains: ['domain', 'authority', 'links', 'first', 'spam', 'visits'],
  links: ['from', 'anchor', 'to', 'authority', 'first', 'status'],
  anchors: ['anchor', 'links', 'domains', 'first', 'nofollow', 'authority'],
  pages: ['url', 'links', 'domains', 'status', 'authority'],
} as const
// What a link says about itself. Paid and user content say more than nofollow alone.
export const LinkKind = z.enum(['follow', 'nofollow', 'ugc', 'sponsored'])
export type LinkKind = z.infer<typeof LinkKind>
export const linkKindOf = ({
  follow,
  attributes = [],
}: {
  follow: boolean | null
  attributes?: readonly string[] | undefined
}): LinkKind | null =>
  attributes.includes('sponsored')
    ? 'sponsored'
    : attributes.includes('ugc')
      ? 'ugc'
      : follow === null
        ? null
        : follow
          ? 'follow'
          : 'nofollow'
export const LinkPlace = z.enum([...LinkPosition.options, 'unknown'])
export type LinkPlace = z.infer<typeof LinkPlace>
// Lists of one folder or page come from the saved links alone. They name no spam value
// and prove no new or lost domain.
export const tableFilters = (table: BacklinkTableName, target?: MarketTarget): readonly string[] =>
  target && table === 'domains' ? ['all', 'strong'] : backlinkFilters[table]
// The text of a link as the lists hold it.
export const LinkAnchor = z
  .string()
  .trim()
  .max(300)
  .regex(/^[^\p{Cc}\p{Cs}]*$/u)
export const BacklinkTableQuery = BacklinkQuery.omit({ clicked: true })
  .safeExtend({
    table: BacklinkTableName,
    // Single links of one referring domain, with one text (null: without any) or to one page.
    // Every saved link counts, so nothing is cut before the filter.
    referrer: WebsiteDomain.optional(),
    anchor: LinkAnchor.nullable().optional(),
    to: PublicPage.optional(),
    // Only the rows of one part of the domain. Free, from the saved lists.
    target: MarketTarget.optional(),
    filter: z.string().max(20).default('all'),
    sort: z.string().max(20).optional(),
    descending: z.boolean().default(true),
    text: z.string().trim().max(200).default(''),
    page: z.int().min(1).max(10000).default(1),
    size: z.union([z.literal(10), z.literal(25), z.literal(50), z.literal(100)]).default(25),
    // Domains and links from this authority on, domains up to this spam value and domains
    // with a mark. open: without one.
    minAuthority: score.optional(),
    maxAuthority: score.optional(),
    maxSpam: score.optional(),
    mark: z.enum(['open', ...LinkFlag.options]).optional(),
    // Links of this kind or at this place of their page. A domain counts with one saved link that fits.
    kind: LinkKind.optional(),
    place: LinkPlace.optional(),
    // The own website: only domains this source knows. others: also those the link data does not name.
    origin: BacklinkOrigin.optional(),
    others: z.boolean().default(false),
    // One saved page of a list that is longer than the view, for an export of all rows.
    // It comes at once, so page and size do not apply. After the parts, rest holds what
    // only the other saved lists name, a thousand rows each.
    part: z.int().min(1).max(1000).optional(),
    rest: z.int().min(1).max(1000).optional(),
  })
  .refine(
    (q) =>
      ((!q.referrer && q.anchor === undefined && !q.to) ||
        (q.table === 'links' && !q.part && !q.rest)) &&
      ((!q.kind && !q.place) || q.table === 'domains' || q.table === 'links') &&
      ((!q.origin && !q.others) || (q.table === 'domains' && !q.target)) &&
      (!q.rest || (!q.part && !q.target && (q.table === 'domains' || q.table === 'links'))) &&
      tableFilters(q.table, q.target).includes(q.filter) &&
      // Domains and anchor texts of a target are counted from links. A part would count too few.
      !(q.part && q.target && (q.table === 'domains' || q.table === 'anchors')) &&
      (q.sort === undefined || (backlinkSorts[q.table] as readonly string[]).includes(q.sort)),
  )
export type BacklinkTableQuery = z.input<typeof BacklinkTableQuery>

export const RedirectTarget = PublicPage.optional()
const DomainRow = z.strictObject({
  domain: WebsiteDomain,
  authority: score.nullable(),
  // Null when the list names only the strongest link of each domain.
  links: count.nullable(),
  nofollow: count.nullable(),
  first: Day.nullable(),
  state: LinkState,
  spam: score.nullable(),
  broken: count.nullable(),
  // The own website's sources that know the domain. Without links it comes from the others alone,
  // and the links are those Search Console names.
  origins: z.array(BacklinkOrigin).max(3).optional(),
  visits: count.optional(),
  // Lost here, but another source saw it after that.
  unclear: z.literal(true).optional(),
  // Its saved single links with the target of the strongest one. Null: none were fetched yet.
  saved: z
    .strictObject({ links: count, target: PublicPage, cut: z.literal(true).optional(), targets: count })
    .nullable()
    .optional(),
  mark: z.strictObject({ flag: LinkFlag.nullable(), note: LinkNote.nullable() }).optional(),
})
const LinkRow = z.strictObject({
  redirectTo: RedirectTarget,
  from: PublicPage,
  to: PublicPage,
  // The path is not stored, the address names only the host.
  fromCut: z.literal(true).optional(),
  toCut: z.literal(true).optional(),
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
  authority: score.nullable().optional(),
  broken: count.nullable().optional(),
  first: Day.nullable(),
})
const PageRow = z.strictObject({
  redirectTo: RedirectTarget,
  url: PublicPage,
  links: count,
  domains: count.nullable(),
  nofollow: count.nullable(),
  authority: score.nullable().optional(),
  broken: count.nullable().optional(),
  first: Day.nullable(),
  status: z.int().min(100).max(599).nullable(),
})
export type BacklinkDomainRow = z.infer<typeof DomainRow>
export type BacklinkLinkRow = z.infer<typeof LinkRow>
export type BacklinkAnchorRow = z.infer<typeof AnchorRow>
export type BacklinkPageRow = z.infer<typeof PageRow>

// More rows are saved than the view reads. Its search, order and counts cover only those it
// read. An export asks for the parts one by one.
const Excerpt = z.strictObject({
  parts: z.int().min(2).max(1000),
  rows: count,
  // Pages of what other saved lists add to it.
  rest: z.int().min(1).max(1000).optional(),
})
// How many rows each further filter leaves, with every other filter applied.
const Groups = z.strictObject({
  // Authority in steps of ten, the last one up to 100.
  bands: z.array(count).length(10),
  kinds: z.partialRecord(LinkKind, count),
  places: z.partialRecord(LinkPlace, count),
  origins: z.partialRecord(BacklinkOrigin, count).optional(),
  // Single links: the most linked targets and the most used texts.
  targets: z
    .array(z.strictObject({ to: PublicPage, links: count }))
    .max(10)
    .optional(),
  anchors: z
    .array(z.strictObject({ anchor: z.string().max(300).nullable(), links: count }))
    .max(10)
    .optional(),
})
export type BacklinkGroups = z.infer<typeof Groups>
const tablePage = {
  workspaceId: WorkspaceId,
  listId: z.hash('sha256'),
  domain: WebsiteDomain,
  // Day of the saved observation the rows come from.
  date: Day.nullable(),
  page: z.int().min(1),
  size: z.int().min(1).max(1000),
  total: count,
  // Rows per filter before the text search.
  counts: z.record(z.string(), count),
  // The supplier's full count when the saved rows are an excerpt.
  reported: count.nullable(),
  // For a shortened list or a target: rows read before filtering and completeness.
  loaded: count.optional(),
  partial: z.boolean().optional(),
  // The saved list fetched for this target, when the rows come from it. It names no lost link.
  fetched: z.strictObject({ id: z.uuid(), type: TargetLinkReportType }).optional(),
  excerpt: Excerpt.optional(),
  groups: Groups.optional(),
  // Missing access to visits (domains) or audit pages (links and pages).
  denied: z.literal(true).optional(),
  // What the overview counts for the whole domain. A saved list can name fewer.
  overview: z
    .strictObject({ date: Day, domains: count.nullable(), links: count, brokenPages: count.nullable() })
    .optional(),
}
// How many links of one referring domain the supplier counts and how many of them are saved.
export const ReferrerCoverage = z.strictObject({
  // The registrable domain. Its subdomains count too.
  domain: WebsiteDomain,
  date: Day.nullable(),
  reported: count.nullable(),
  saved: count,
  // The newest list bought for this domain alone. partial: it has more links than the list.
  fetched: z
    .strictObject({ date: Day, rows: count, total: count.nullable(), partial: z.boolean() })
    .nullable(),
  positions: z.partialRecord(LinkPlace, count),
  missing: count.nullable(),
  reason: z.enum(['no_domain', 'no_links', 'partial', 'different_counts']).nullable(),
})
export const BacklinkTable = z.discriminatedUnion('table', [
  z.strictObject({ table: z.literal('domains'), ...tablePage, rows: z.array(DomainRow).max(1000) }),
  z.strictObject({
    table: z.literal('links'),
    ...tablePage,
    referrer: ReferrerCoverage.optional(),
    rows: z.array(LinkRow).max(1000),
  }),
  z.strictObject({ table: z.literal('anchors'), ...tablePage, rows: z.array(AnchorRow).max(1000) }),
  z.strictObject({
    table: z.literal('pages'),
    fromLinks: z.literal(true).optional(),
    ...tablePage,
    rows: z.array(PageRow).max(1000),
  }),
])
export type BacklinkTable = z.infer<typeof BacklinkTable>

// A new delivery between export pages must not change the source being released.
type ListSource = Pick<BacklinkTable, 'listId' | 'domain' | 'date' | 'total' | 'excerpt' | 'fetched'> & {
  fromLinks?: boolean | undefined
}
export const sameBacklinkList = (first: ListSource, batch: ListSource) =>
  !!first.listId &&
  first.listId === batch.listId &&
  first.domain === batch.domain &&
  first.date === batch.date &&
  first.fetched?.id === batch.fetched?.id &&
  first.fromLinks === batch.fromLinks &&
  first.excerpt?.parts === batch.excerpt?.parts &&
  first.excerpt?.rows === batch.excerpt?.rows &&
  (!!first.excerpt || first.total === batch.total)

// The same entry can occur on overlapping pages of a saved list.
export const backlinkExportKey = (row: BacklinkTable['rows'][number]) =>
  'from' in row
    ? row.from + '\n' + row.to
    : 'domain' in row
      ? row.domain
      : 'url' in row
        ? row.url
        : JSON.stringify(row.anchor)

// The purchases a page offers, grouped as the sources a person chooses.
export const BacklinkSource = z.enum(['profile', 'domains', 'links', 'anchors', 'rivals'])
export type BacklinkSource = z.infer<typeof BacklinkSource>
export const BacklinkPart = z.strictObject({
  domain: WebsiteDomain,
  module: BacklinkModule,
  rows: z.int().min(1).max(2000),
  maximumCents: z.int().nonnegative(),
  previewId: MarketPreviewId.optional(),
})
export type BacklinkPart = z.infer<typeof BacklinkPart>
export const BacklinkPackage = z.enum(['overview', 'links', 'competition'])
export type BacklinkPackage = z.infer<typeof BacklinkPackage>
export const BacklinkPackages = z.array(BacklinkPackage).min(1).max(3)
const PackageModule = z.enum([...BacklinkModule.options, 'lostLinks', 'bestLinks', 'linkGap'])
// Withheld: a current list is saved that may not be shown on this way. A new order would find it.
const ListState = z.enum(['fresh', 'stale', 'never', 'withheld'])
const listPrice = {
  date: Day.nullable(),
  state: ListState,
  running: z.boolean(),
  // Its newest order failed and nothing newer was saved.
  failure: z
    .strictObject({
      reason: MarketFailure.nullable(),
      supplier: DataSupplier.optional(),
      at: z.int().positive(),
    })
    .nullable(),
  rows: count.nullable(),
  maximumCents: count.nullable(),
}
export const BacklinkPackagePrice = z.strictObject({
  id: BacklinkPackage,
  date: Day.nullable(),
  state: ListState,
  selected: z.boolean(),
  running: z.boolean(),
  maximumCents: count.nullable(),
  unavailable: z.enum(['no_rivals', 'not_configured']).nullable(),
  parts: z.array(
    z.strictObject({
      domain: WebsiteDomain,
      rival: WebsiteDomain.nullable(),
      module: PackageModule,
      ...listPrice,
    }),
  ),
})
export type BacklinkPackagePrice = z.infer<typeof BacklinkPackagePrice>
// What fetching the single links of some linking domains would cost. Nothing is offered yet.
export const ReferrerPriceQuery = z.strictObject({
  domain: MarketDomain,
  referrers: z.array(WebsiteDomain).min(1).max(100),
})
export type ReferrerPriceQuery = z.infer<typeof ReferrerPriceQuery>
export const ReferrerPrices = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  canBuy: z.boolean(),
  rows: z.array(z.strictObject({ referrer: WebsiteDomain, ...listPrice })).max(100),
})
export type ReferrerPrices = z.infer<typeof ReferrerPrices>
export const BacklinkPrices = z.strictObject({
  packages: z.array(BacklinkPackagePrice).max(3).optional(),
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  market: Market,
  // Only people who manage the website can buy. Without an offer nothing can be bought.
  canBuy: z.boolean(),
  direct: z.boolean(),
  // Lists of this domain that are saved but may not be shown right now. Only their names:
  // whoever buys one again should know it, and learns nothing about its content.
  withheld: z.array(BacklinkModule).max(BacklinkModule.options.length),
  sources: z.array(
    z.strictObject({
      id: BacklinkSource,
      parts: z.array(BacklinkPart).max(12),
      maximumCents: z.int().nonnegative(),
      // The fewest rows of a list module, for the label.
      rows: z.int().min(0).max(2000).nullable(),
      // Optional finer parts on top: daily trend with gained and lost per competitor.
      detail: z.array(BacklinkPart).max(12),
    }),
  ),
})
export type BacklinkPrices = z.infer<typeof BacklinkPrices>
// A purchase under this amount in cents starts at once. From it on a person confirms it first.
export const directStartCents = 10

// ---------------------------------------------------------------- entry (docs/backlinks.md)

// The key of one referring domain across all sources: the registrable domain in
// lower case and punycode, without www and a trailing dot. Accepts a host or an address.
export function domainKey(value: string): string | undefined {
  const raw = value.trim().toLowerCase()
  if (!raw) return undefined
  const parsed = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//u.test(raw) ? raw : 'http://' + raw)
  if (!parsed) return undefined
  const labels = parsed.hostname
    .replace(/\.+$/u, '')
    .replace(/^www\./u, '')
    .split('.')
  if (labels.length < 2) return undefined
  const keep = secondLevel.has(labels.slice(-2).join('.')) ? 3 : 2
  const key = WebsiteDomain.safeParse(labels.slice(-keep).join('.'))
  return key.success && key.data ? key.data : undefined
}

// Earlier fetches of the website across every checked domain, newest first.
export const BacklinkCheck = z.strictObject({
  domain: WebsiteDomain,
  date: Day,
  own: z.boolean(),
  // The newest fetch of this domain opens without a fixed day.
  latest: z.boolean(),
  sources: z.array(BacklinkSource).max(5),
  domains: count.nullable(),
  score: score.nullable(),
  // Charged amount in cents from the billing, absent without the right to see it.
  costCents: count.nullable(),
})
export type BacklinkCheck = z.infer<typeof BacklinkCheck>
export const BacklinkChecks = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  rivals: z.array(WebsiteDomain).max(10),
  canManage: z.boolean(),
  checks: z.array(BacklinkCheck).max(100),
})
export type BacklinkChecks = z.infer<typeof BacklinkChecks>
export const BacklinkCheckRemoval = z.strictObject({
  domain: WebsiteDomain,
  date: Day,
  // Only the lists of this part of the domain, else everything of the day.
  target: MarketTarget.optional(),
})
export type BacklinkCheckRemoval = z.infer<typeof BacklinkCheckRemoval>
export const BacklinkCheckRemoved = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  date: Day,
  removed: count,
  // The entries of the trash that hold them.
  trash: z.array(z.uuid()),
})

export const mergedFilters = ['all', 'multi', 'single', 'visits', 'conflict'] as const
export const mergedSorts = [
  'domain',
  'sources',
  'authority',
  'links',
  'visits',
  'first',
  'last',
] as const
export const MergedState = z.enum(['active', 'new', 'lost', 'conflict'])
export type MergedState = z.infer<typeof MergedState>
export const BacklinkMergedQuery = z.strictObject({
  filter: z.enum(mergedFilters).default('all'),
  sort: z.enum(mergedSorts).default('links'),
  descending: z.boolean().default(true),
  text: z.string().trim().max(200).default(''),
  page: z.int().min(1).max(10000).default(1),
  size: z.union([z.literal(10), z.literal(25), z.literal(50), z.literal(100)]).default(25),
})
export type BacklinkMergedQuery = z.input<typeof BacklinkMergedQuery>
export const MergedRow = z.strictObject({
  domain: WebsiteDomain,
  origins: z.array(BacklinkOrigin).min(1).max(3),
  // Only the link database measures authority. Without it the value stays empty.
  authority: score.nullable(),
  links: count.nullable(),
  linksFrom: BacklinkOrigin.nullable(),
  visits: count.nullable(),
  first: Day.nullable(),
  firstFrom: BacklinkOrigin.nullable(),
  last: Day.nullable(),
  lastFrom: BacklinkOrigin.nullable(),
  state: MergedState,
})
export type MergedRow = z.infer<typeof MergedRow>
const Overlap = z.strictObject({
  entries: count,
  merged: count,
  all: count,
  two: count,
  links: count,
  search: count,
  visits: count,
  active: count,
  conflict: count,
})
export const BacklinkMerged = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  sources: z.strictObject({
    links: z.strictObject({ date: Day.nullable(), domains: count, excerpt: Excerpt.optional() }),
    search: z.strictObject({
      // Search Console is connected for search data. Its link report has no API, only a file export.
      connected: z.boolean(),
      date: Day.nullable(),
      first: Day.nullable(),
      imports: count,
      domains: count,
    }),
    visits: z.strictObject({
      connected: z.boolean(),
      // The program may not read the visitors.
      denied: z.literal(true).optional(),
      // What the visitor source counts per referrer.
      metric: z.enum(['visitors', 'visits', 'views']).nullable(),
      from: Day.nullable(),
      to: Day.nullable(),
      domains: count,
      visits: count,
    }),
  }),
  overlap: Overlap,
  page: z.int().min(1),
  size: z.int().min(1).max(100),
  total: count,
  counts: z.record(z.string(), count),
  rows: z.array(MergedRow).max(100),
})
export type BacklinkMerged = z.infer<typeof BacklinkMerged>

// One Search Console link export: the three files of the report, read in the browser.
export const searchImportRows = 5000
export const SearchLinkImport = z
  .strictObject({
    date: Day,
    preview: z.boolean(),
    sites: z
      .array(
        z.strictObject({ domain: WebsiteDomain, pages: count.nullable(), targets: count.nullable() }),
      )
      .max(searchImportRows),
    links: z.array(z.strictObject({ from: PublicPage, seen: Day.nullable() })).max(searchImportRows),
    pages: z
      .array(z.strictObject({ url: PublicPage, links: count, domains: count.nullable() }))
      .max(searchImportRows),
  })
  .refine((v) => v.sites.length + v.links.length + v.pages.length > 0)
  .refine((v) => v.links.every((row) => !row.seen || row.seen <= v.date))
export type SearchLinkImport = z.input<typeof SearchLinkImport>
export const SearchLinkReceipt = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  date: Day,
  saved: z.boolean(),
  links: count.optional(),
  domains: count,
  added: count,
  known: count,
  // A few domains of the file and where they were already known.
  sample: z
    .array(
      z.strictObject({
        domain: WebsiteDomain,
        pages: count.nullable(),
        targets: count.nullable(),
        known: z.array(BacklinkOrigin).max(3),
      }),
    )
    .max(8),
})
export type SearchLinkReceipt = z.infer<typeof SearchLinkReceipt>
