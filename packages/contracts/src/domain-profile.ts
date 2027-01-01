import { z } from 'zod'
import { DataSupplier } from './supplier-names.ts'
import { WorkspaceId } from './access.ts'
import { DomainDataQuery, SecondDomainOverview } from './data-suppliers.ts'
import { Day } from './analytics.ts'
import { Market } from './keywords.ts'
import { CandidateKey, DiscoveryRunId, runLimits } from './keyword-discovery.ts'
import { WebsiteDomain } from './settings.ts'
import { MarketDomain } from './market-domain.ts'
import { MarketTarget } from './market-target.ts'
import { TargetLinkReportType, TargetReportType } from './target-report.ts'
import { MarketFailure, marketFailureFamily } from './backlinks.ts'
import { reasonEnum } from './errors.ts'
import { shiftDay } from './period-data.ts'
import { PoolState } from './competitors.ts'
import { Blocked } from './cancellation.ts'

// An in-app view and a fresh permission to export it have different recipients.
const revision = { id: z.uuid(), revision: z.int().nonnegative() }
export const MarketExport = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('backlinks'),
    domain: MarketDomain,
    date: Day.nullable(),
    table: z.enum(['links', 'domains', 'anchors', 'pages', 'merged']),
  }),
  z.strictObject({ kind: z.literal('links'), ...revision }),
  z.strictObject({ kind: z.literal('report'), ...revision }),
  z.strictObject({ kind: z.literal('area'), ...revision }),
  z.strictObject({
    kind: z.literal('discovery'),
    run: DiscoveryRunId,
    keys: z.array(CandidateKey).min(1).max(runLimits.candidates),
  }),
  DomainDataQuery.extend({ kind: z.literal('suppliedKeywords'), observedAt: z.int().positive() }),
  // The saved documents behind a keyword list of the domain overview.
  z.strictObject({
    kind: z.literal('domainKeywords'),
    documents: z.array(z.uuid()).min(1).max(400),
  }),
  // The saved documents behind the lists of one folder, page or host name.
  z.strictObject({
    kind: z.literal('targetList'),
    group: z.enum(['keywords', 'backlinks']),
    documents: z.array(z.uuid()).min(1).max(20),
  }),
  // The newest comparison of the referring domains with each of these competitors.
  z.strictObject({ kind: z.literal('linkGaps'), rivals: z.array(MarketDomain).min(1).max(10) }),
  z.strictObject({
    kind: z.enum(['keywords', 'visibility']),
    ids: z.array(z.uuid()).min(1).max(5000).optional(),
  }),
])
export type MarketExport = z.infer<typeof MarketExport>
export const MarketExportDecision = z.strictObject({ allowed: z.boolean() })

// The enriching domain profile of a customer (docs/domain-profile.md). Every
// fetch stays a dated observation. The profile derives the newest value of
// each figure, time series and merged lists from them.

// Search modules count per market, link modules worldwide.
export const MarketKey = z
  .string()
  .min(1)
  .max(120)
  .regex(/^(?:global|[a-z]{2}-[a-z]{2}(?:-[a-z]+)?(?:@.+)?)$/)
export type MarketKey = z.infer<typeof MarketKey>
export function marketKey(market: Market) {
  return (
    market.market.toLowerCase() +
    '-' +
    market.language +
    (market.device === 'desktop' ? '' : '-' + market.device) +
    (market.location === null ? '' : '@' + market.location)
  )
}

export const ProfileModule = z.enum([
  'ranked',
  'paid',
  'lostKeywords',
  'totals',
  'history',
  'pages',
  'rivals',
  'gap',
  'linkTotals',
  'anchors',
  'referrers',
  'linkPages',
  'linkHistory',
  'linkDays',
  'linkChanges',
  'linkGap',
  'links',
  'targetKeywords',
  'targetPages',
  'targetReferrers',
  'targetLinks',
  'lostLinks',
  'bestLinks',
  'sourceLinks',
])
export type ProfileModule = z.infer<typeof ProfileModule>
export const linkModules = [
  'linkTotals',
  'anchors',
  'referrers',
  'linkPages',
  'linkHistory',
  'linkDays',
  'linkChanges',
  'linkGap',
  'links',
  'targetReferrers',
  'targetLinks',
  'lostLinks',
  'bestLinks',
  'sourceLinks',
] as const satisfies readonly ProfileModule[]
export function isLinkModule(module: ProfileModule) {
  return (linkModules as readonly string[]).includes(module)
}

// Days a saved module stays fresh before a new purchase makes sense. The SQL
// function data.domain_fresh keeps the same numbers.
export const freshness = { ownDays: 14, foreignDays: 30, linkDays: 7 } as const
// The first day on which a module of this day counts as outdated.
export function outdatedOn(module: ProfileModule, own: boolean, day: string) {
  if (module === 'history' || module === 'linkHistory')
    return shiftDay(day.slice(0, 7) + '-01', 32).slice(0, 7) + '-01'
  if (module === 'linkDays' || module === 'linkChanges') return shiftDay(day, 1)
  const limit = isLinkModule(module)
    ? freshness.linkDays
    : own
      ? freshness.ownDays
      : freshness.foreignDays
  return shiftDay(day, limit)
}
export function isFresh(module: ProfileModule, own: boolean, day: string, today: string) {
  return today < outdatedOn(module, own, day)
}

export const EntityKind = z.enum([
  'keyword',
  'paidKeyword',
  'gapKeyword',
  'page',
  'rival',
  'anchor',
  'referrer',
  'linkPage',
  'linkGap',
  'link',
])
export type EntityKind = z.infer<typeof EntityKind>
// lost needs a complete list or a loss date of the supplier. An entry only
// missing from a partial list is outside the latest sample.
export const EntityState = z.enum(['current', 'outside_latest_sample', 'lost'])
export type EntityState = z.infer<typeof EntityState>

const metricName = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_.]+$/)
// Search figures need keyword research, link figures backlinks on the website.
export const ProfileGroup = z.enum(['keywords', 'backlinks'])
export type ProfileGroup = z.infer<typeof ProfileGroup>
export function groupOf(module: ProfileModule): ProfileGroup {
  return isLinkModule(module) ? 'backlinks' : 'keywords'
}
export const ProfileQuery = z.strictObject({ domain: MarketDomain, group: ProfileGroup })
export type ProfileQuery = z.infer<typeof ProfileQuery>
export const ProfileFigure = z.strictObject({
  metric: metricName,
  market: MarketKey,
  day: Day,
  value: z.number().finite(),
  module: ProfileModule,
  source: z.enum(['purchase', 'library']),
  observedDay: Day,
  fetchedAt: z.int().positive(),
  // Fetched by this website or by another website of the same customer.
  own: z.boolean(),
})
export type ProfileFigure = z.infer<typeof ProfileFigure>
export const DomainProfileLatest = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  figures: z.array(ProfileFigure).max(2000),
  // Latest independent overview, only when the second supplier measured the domain.
  second: SecondDomainOverview.optional(),
})
export type DomainProfileLatest = z.infer<typeof DomainProfileLatest>

export const TimelineQuery = z.strictObject({
  domain: MarketDomain,
  group: ProfileGroup,
  metrics: z.array(metricName).min(1).max(40),
  market: MarketKey.optional(),
})
export type TimelineQuery = z.infer<typeof TimelineQuery>
export const DomainTimeline = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  points: z
    .array(
      z.strictObject({
        metric: metricName,
        market: MarketKey,
        day: Day,
        value: z.number().finite(),
        module: ProfileModule,
      }),
    )
    .max(20000),
})
export type DomainTimeline = z.infer<typeof DomainTimeline>

// Sort keys of merged lists. last, first and key sort by the newest sighting, the
// first sighting and the key, the others by a number of the stored row. Each kind
// allows the keys below, null marks a sort by sighting or key.
export const EntitySort = z.enum([
  'last',
  'first',
  'key',
  'position',
  'volume',
  'traffic',
  'cpc',
  'difficulty',
  'keywords',
  'value',
  'shared',
  'links',
  'domains',
  'rank',
  'spam',
])
export type EntitySort = z.infer<typeof EntitySort>
const bySighting = { last: null, first: null, key: null } as const
const keywordSorts = {
  ...bySighting,
  position: ['position'],
  volume: ['stats', 'volume'],
  traffic: ['traffic'],
  cpc: ['stats', 'cpc', 'minor'],
  difficulty: ['stats', 'difficulty'],
} as const
const linkSorts = { ...bySighting, links: ['links'], domains: ['domains'], rank: ['rank'] } as const
export const entitySorts = {
  keyword: keywordSorts,
  paidKeyword: keywordSorts,
  gapKeyword: keywordSorts,
  page: {
    ...bySighting,
    traffic: ['organic', 'traffic'],
    keywords: ['organic', 'keywords'],
    value: ['organic', 'trafficValueUsd'],
  },
  // shared: keywords both domains rank for (intersections of the supplier).
  rival: {
    ...bySighting,
    shared: ['intersections'],
    keywords: ['full', 'organic', 'keywords'],
    traffic: ['full', 'organic', 'traffic'],
    position: ['averagePosition'],
  },
  anchor: linkSorts,
  referrer: { ...linkSorts, spam: ['spam'] },
  linkPage: linkSorts,
  linkGap: { ...bySighting, links: ['links'], rank: ['rank'], spam: ['spam'] },
  link: { ...bySighting, rank: ['domainRank'], spam: ['spam'] },
} as const satisfies Record<EntityKind, Partial<Record<EntitySort, readonly string[] | null>>>
// The default sort of each kind: strongest entries first.
export const entityDefaultSort = {
  keyword: 'traffic',
  paidKeyword: 'traffic',
  gapKeyword: 'volume',
  page: 'traffic',
  rival: 'shared',
  anchor: 'domains',
  referrer: 'rank',
  linkPage: 'links',
  linkGap: 'rank',
  link: 'rank',
} as const satisfies Record<EntityKind, EntitySort>
export const entityPageSize = 20

export const EntityQuery = z
  .strictObject({
    domain: MarketDomain,
    kind: EntityKind,
    market: MarketKey.optional(),
    scope: MarketDomain.optional(),
    page: z.int().min(1).max(1000).default(1),
    pageSize: z.int().min(1).max(500).default(entityPageSize),
    // Absent keeps the order current first, newest sighting first.
    sort: EntitySort.optional(),
    // Default: descending, except for position and key.
    direction: z.enum(['asc', 'desc']).optional(),
    // Part of the key (keyword, address or domain), case does not matter.
    search: z.string().trim().min(1).max(200).optional(),
    state: EntityState.optional(),
  })
  .refine((q) => !q.sort || q.sort in entitySorts[q.kind], {
    message: 'Sort not available for this list',
    path: ['sort'],
  })
export type EntityQuery = z.input<typeof EntityQuery>
export const ProfileEntity = z.strictObject({
  market: MarketKey,
  scope: z.string().max(253),
  key: z.string().min(1).max(2100),
  firstSeen: Day,
  lastSeen: Day,
  seen: z.int().positive(),
  state: EntityState,
  lostDay: Day.nullable(),
  // The newest row of the supplier list as stored in the document.
  value: z.record(z.string(), z.unknown()),
})
export type ProfileEntity = z.infer<typeof ProfileEntity>
export const DomainEntities = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  kind: EntityKind,
  // Entries matching market, scope, state and search, on every page.
  total: z.int().nonnegative(),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(500),
  // The sort the rows follow, null for the default order.
  sort: EntitySort.nullable(),
  direction: z.enum(['asc', 'desc']),
  rows: z.array(ProfileEntity).max(500),
})
export type DomainEntities = z.infer<typeof DomainEntities>

export const ObservationQuery = z.strictObject({
  domain: MarketDomain.optional(),
  group: ProfileGroup,
})
export type ObservationQuery = z.infer<typeof ObservationQuery>
export const ProfileObservation = z.strictObject({
  id: z.uuid(),
  domain: WebsiteDomain,
  module: ProfileModule,
  market: MarketKey,
  rival: WebsiteDomain.nullable(),
  // The part of the domain the list was fetched for, absent for the whole domain.
  target: MarketTarget.optional(),
  day: Day,
  fetchedAt: z.int().positive(),
  source: z.enum(['purchase', 'library']),
  rows: z.int().nonnegative(),
  total: z.int().nonnegative().nullable(),
  partial: z.boolean(),
  // Charged amount in cents, absent without the right to manage the website.
  costCents: z.int().nonnegative().nullable(),
  own: z.boolean(),
  // Raw documents leave after compaction or erasure, the observation stays.
  documentId: z.uuid().nullable(),
  erased: z.boolean(),
  compacted: z.boolean(),
})
export type ProfileObservation = z.infer<typeof ProfileObservation>
export const DomainObservations = z.strictObject({
  workspaceId: WorkspaceId,
  observations: z.array(ProfileObservation).max(500),
})
export type DomainObservations = z.infer<typeof DomainObservations>

export const domainLimit = 20
export const RecentQuery = z.strictObject({ market: Market })
export type RecentQuery = z.infer<typeof RecentQuery>
export const DomainSuggestion = z.strictObject({
  domain: MarketDomain,
  day: Day.nullable(),
  parts: z.array(z.strictObject({ module: ProfileModule, day: Day, fresh: z.boolean() })),
  visits: z.number().nonnegative().nullable(),
  trend: z.array(z.number().nonnegative()).max(12),
})
export const RecentDomains = z.strictObject({
  workspaceId: WorkspaceId,
  items: z.array(DomainSuggestion.extend({ opened: z.int().positive() })).max(domainLimit),
})
export type RecentDomains = z.infer<typeof RecentDomains>
// The newest saved documents per module, or just a summary for each suggestion.
export const ModulesQuery = z.strictObject({
  summaryOnly: z.boolean().optional(),
  competitionGaps: z.boolean().optional(),
  watch: z.array(z.uuid()).max(100).optional(),
  domains: z.array(MarketDomain).min(1).max(domainLimit),
  group: ProfileGroup,
  market: Market,
})
export type ModulesQuery = z.infer<typeof ModulesQuery>
export const ProfileDocument = z.strictObject({
  id: z.uuid(),
  kind: z.enum([
    'domainSnapshot',
    'domainReport',
    'linkReport',
    'marketLinks',
    'targetReport',
    'targetLinkReport',
  ]),
  body: z.record(z.string(), z.unknown()),
})
export const DomainModules = z.strictObject({
  items: z.array(DomainSuggestion).max(domainLimit).optional(),
  workspaceId: WorkspaceId,
  documents: z.array(ProfileDocument).max(400),
  failures: z
    .array(z.strictObject({ id: z.uuid(), reason: MarketFailure.or(z.literal('unknown')) }))
    .optional(),
})
export type DomainModules = z.infer<typeof DomainModules>

// Modules the domain overview buys. ranked is the list of ranking keywords,
// gap compares the domain with one rival. Prices are previews without an offer.
export const OverviewModule = z.enum([
  'ranked',
  'paid',
  'lostKeywords',
  'totals',
  'history',
  'pages',
  'rivals',
  'gap',
  'linkTotals',
  'anchors',
  'referrers',
  'linkPages',
  'linkHistory',
  'linkDays',
  'linkChanges',
])
export type OverviewModule = z.infer<typeof OverviewModule>
export const ProfilePriceQuery = z.strictObject({
  domain: MarketDomain,
  group: ProfileGroup,
  market: Market,
  // Keyword gaps against these rivals, at most three.
  rivals: z.array(MarketDomain).max(3).default([]),
})
export type ProfilePriceQuery = z.input<typeof ProfilePriceQuery>
export const ProfilePrices = z.strictObject({
  workspaceId: WorkspaceId,
  // The person may buy: editor of the website with an active supplier.
  canBuy: z.boolean(),
  // Why the person cannot buy: no data provider or no right to buy. Null otherwise.
  blocked: Blocked.nullable(),
  // Operator rate for supplier values in US dollars, if the supplier states one.
  eurPerUsd: z
    .string()
    .regex(/^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/)
    .nullable(),
  items: z
    .array(
      z.strictObject({
        module: OverviewModule,
        rival: WebsiteDomain.optional(),
        rows: z.int().nonnegative(),
        maximumCents: z.int().nonnegative(),
      }),
    )
    .max(20),
})
export type ProfilePrices = z.infer<typeof ProfilePrices>

// ---------------------------------------------------------------- states
// The state of each module the domain overview buys, so no part waits forever.
// ready: a saved copy exists (fresh tells whether it is still within its
// freshness). running: an accepted order is open. failed: the newest order failed
// after the newest copy, with its reason. cancelled: a person stopped the newest
// order after the newest copy. missing: nothing saved, with the price.
export const ModuleState = z.enum(['ready', 'running', 'failed', 'missing', 'cancelled'])
export type ModuleState = z.infer<typeof ModuleState>
// Reasons of a failed module: the order's failure code, or stalled (an open order
// passed its deadline), unconfirmed (sent, the supplier receipt is still checked,
// the data may still arrive) and unknown (failed before reasons were recorded).
// no_competitors marks a missing comparison module without comparison domains.
export const moduleReasonFamily = {
  ...marketFailureFamily,
  stalled: 'transient',
  unconfirmed: 'transient',
  unknown: 'internal',
  no_competitors: 'user',
  not_configured: 'user',
} as const
export const ModuleReason = reasonEnum(moduleReasonFamily)
export type ModuleReason = z.infer<typeof ModuleReason>
export const StatusQuery = z.strictObject({
  domain: MarketDomain,
  group: ProfileGroup,
  market: Market,
  // Domains the person chose for comparison. Used when the pool has none confirmed.
  rivals: z.array(MarketDomain).max(3).default([]),
})
export type StatusQuery = z.input<typeof StatusQuery>
export const ModuleStatus = z.strictObject({
  module: OverviewModule,
  // The compared domain of a keyword gap, otherwise null.
  rival: WebsiteDomain.nullable(),
  state: ModuleState,
  // Day of the newest saved copy, also while running or failed.
  day: Day.nullable(),
  // Origin of the newest copy: bought or imported, and by this website or another
  // website of the customer. Null without a copy.
  origin: z.enum(['purchase', 'library']).nullable(),
  own: z.boolean().nullable(),
  fresh: z.boolean(),
  partial: z.boolean().nullable(),
  rows: z.int().nonnegative().nullable(),
  total: z.int().nonnegative().nullable(),
  // running: accepted at. failed: closed at. UTC milliseconds.
  since: z.int().positive().nullable(),
  reason: ModuleReason.nullable(),
  supplier: DataSupplier.optional(),
  // Binding maximum of a new purchase for missing, failed or stale modules,
  // null without the right to buy or for fresh and running modules.
  price: z.strictObject({ rows: z.int().nonnegative(), maximumCents: z.int().nonnegative() }).nullable(),
  // The newest order of this website: its ID while running or after it ended,
  // so it can be stopped (POST .../documents/market-orders/:orderId/cancel). Null for
  // another website's order or without an order.
  orderId: z.uuid().nullable(),
  // failed or cancelled: what the newest order of this website charged. Null when
  // unknown, so the UI says "Nothing was charged" only at a real 0.
  chargedCents: z.int().nonnegative().nullable(),
  // failed or cancelled: the price of the same fetch again, 0 when free. Null
  // without the right to buy or when it cannot be fetched again.
  retryCents: z.int().nonnegative().nullable(),
  // True while the newest order of this website has not gone to the supplier and
  // this person may stop it.
  canCancel: z.boolean().optional(),
})
export type ModuleStatus = z.infer<typeof ModuleStatus>

// The lists fetched for one folder, page or host name, apart from those of the domain.
export const TargetQuery = z.strictObject({
  domain: MarketDomain,
  group: ProfileGroup,
  market: Market,
  target: MarketTarget,
})
export type TargetQuery = z.infer<typeof TargetQuery>
export const TargetStatus = ModuleStatus.pick({
  state: true,
  day: true,
  own: true,
  fresh: true,
  since: true,
  reason: true,
  supplier: true,
  orderId: true,
  chargedCents: true,
  canCancel: true,
}).extend({
  module: z.union([TargetReportType, TargetLinkReportType]),
  // This list can be bought right now and the saved list of the domain does not already
  // hold every row of it.
  offered: z.boolean(),
  // A list is saved and would be free again, but may not be shown right now.
  withheld: z.boolean(),
})
export type TargetStatus = z.infer<typeof TargetStatus>
// Surfaces that read the domain profile. A surface shows its full view only after
// its own fetch. Parts other surfaces brought in stay a hint in its entry state.
export const Surface = z.enum(['domainOverview', 'backlinks', 'competitors', 'keywordResearch'])
export type Surface = z.infer<typeof Surface>
export const surfaceGroup = {
  domainOverview: 'keywords',
  backlinks: 'backlinks',
  competitors: 'keywords',
  keywordResearch: 'keywords',
} as const satisfies Record<Surface, ProfileGroup>
const time = z.int().positive()
// First and last own fetch per surface, null when the surface never fetched.
export const SurfacesOpened = z.strictObject({
  domainOverview: z.strictObject({ first: time, last: time }).nullable(),
  backlinks: z.strictObject({ first: time, last: time }).nullable(),
  competitors: z.strictObject({ first: time, last: time }).nullable(),
  keywordResearch: z.strictObject({ first: time, last: time }).nullable(),
})
export type SurfacesOpened = z.infer<typeof SurfacesOpened>
// Records the start of a surface's own fetch. Call it when the person starts the
// fetch in that surface, before the quotes.
export const OpenSurface = z.strictObject({ domain: MarketDomain, surface: Surface })
export type OpenSurface = z.infer<typeof OpenSurface>
export const SurfaceOpened = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  opened: SurfacesOpened,
})
export type SurfaceOpened = z.infer<typeof SurfaceOpened>

export const DomainTarget = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  target: MarketTarget,
  // The person may buy. The price comes with the offer.
  canBuy: z.boolean(),
  blocked: Blocked.nullable(),
  // The newest saved list per module, bodies are parsed with the document contracts.
  documents: z.array(ProfileDocument).max(2),
  modules: z.array(TargetStatus).max(2),
})
export type DomainTarget = z.infer<typeof DomainTarget>

export const DomainStatus = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  group: ProfileGroup,
  canBuy: z.boolean(),
  // Why the person cannot buy: no data provider or no right to buy. Null otherwise.
  blocked: Blocked.nullable(),
  opened: SurfacesOpened,
  // Saved copies another fetch already brought in: fresh modules count with the
  // price a purchase would have cost now. Null cents without the right to buy.
  reuse: z.strictObject({
    modules: z.int().nonnegative(),
    savedCents: z.int().nonnegative().nullable(),
  }),
  // Excludes optional keyword reports. Null without the right to buy.
  dueCents: z.int().nonnegative().nullable(),
  // True while any module runs. Poll again only then.
  running: z.boolean(),
  // Domains of the keyword gap: confirmed pool, else the chosen rivals, else none.
  comparison: z.strictObject({
    source: z.enum(['pool', 'selected', 'none']),
    domains: z.array(WebsiteDomain).max(3),
  }),
  modules: z.array(ModuleStatus).max(40),
})
export type DomainStatus = z.infer<typeof DomainStatus>

// ---------------------------------------------------------------- comparison
// The domains the overview compares with: the confirmed pool, else the strongest
// organic competitors without hidden hosts, platforms and the own domain.
export const ComparisonQuery = z.strictObject({
  domain: MarketDomain,
  market: Market,
  size: z.int().min(1).max(10).default(7),
})
export type ComparisonQuery = z.input<typeof ComparisonQuery>
export const ComparisonDomain = z.strictObject({
  domain: WebsiteDomain,
  // State in the competitor pool of the website, null when it is not in the pool.
  pool: PoolState.nullable(),
  // Keywords both domains rank for in the market (intersections), null if unknown.
  shared: z.int().nonnegative().nullable(),
  // Organic keywords and estimated monthly visits of the domain in the market.
  keywords: z.int().nonnegative().nullable(),
  traffic: z.number().nonnegative().nullable(),
  // Average position of the domain on the shared keywords.
  averagePosition: z.number().nonnegative().nullable(),
})
export type ComparisonDomain = z.infer<typeof ComparisonDomain>
export const DomainComparison = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  source: z.enum(['pool', 'suggested', 'none']),
  // The person may confirm or hide hosts (PUT /competitors/pool).
  canManage: z.boolean(),
  domains: z.array(ComparisonDomain).max(10),
})
export type DomainComparison = z.infer<typeof DomainComparison>

// ---------------------------------------------------------------- trends
// Course of one figure over a period from the finest series the profile holds:
// daily link series, then monthly histories, then single fetches.
export const TrendFigure = z.enum([
  'authority',
  'domains',
  'backlinks',
  'newLinks',
  'lostLinks',
  'newDomains',
  'lostDomains',
  'keywords',
  'traffic',
  'trafficValue',
  'top3',
  'top10',
  'paidKeywords',
  'paidTraffic',
])
export type TrendFigure = z.infer<typeof TrendFigure>
export const TrendGranularity = z.enum(['day', 'month', 'fetch'])
export type TrendGranularity = z.infer<typeof TrendGranularity>
export const TrendQuery = z
  .strictObject({
    domain: MarketDomain,
    figures: z.array(TrendFigure).min(1).max(14),
    // Search figures per market. Link figures are worldwide.
    market: Market.optional(),
    from: Day,
    to: Day,
  })
  .refine((q) => q.from <= q.to, { message: 'from after to', path: ['from'] })
export type TrendQuery = z.infer<typeof TrendQuery>
const TrendPoint = z.strictObject({ day: Day, value: z.number().finite() })
export const FigureTrend = z.strictObject({
  figure: TrendFigure,
  // day: one value per day, month: per month (day = first of the month), fetch:
  // one value per saved fetch. Null without any value.
  granularity: TrendGranularity.nullable(),
  // True when the period is shorter than the granularity: points are then the
  // last two values up to the end of the period, never a stretched axis.
  coarse: z.boolean(),
  points: z.array(TrendPoint).max(1100),
  // First and last point of the answer and their difference. Null below two points.
  change: z
    .strictObject({
      from: TrendPoint,
      to: TrendPoint,
      delta: z.number().finite(),
      // delta divided by the first value, null when the first value is 0.
      ratio: z.number().finite().nullable(),
    })
    .nullable(),
})
export type FigureTrend = z.infer<typeof FigureTrend>
export const DomainTrends = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  from: Day,
  to: Day,
  trends: z.array(FigureTrend).max(14),
})
export type DomainTrends = z.infer<typeof DomainTrends>
