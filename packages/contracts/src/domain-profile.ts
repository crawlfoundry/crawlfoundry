import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Day } from './analytics.ts'
import { Market } from './keywords.ts'
import { WebsiteDomain } from './settings.ts'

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
] as const satisfies readonly ProfileModule[]
export function isLinkModule(module: ProfileModule) {
  return (linkModules as readonly string[]).includes(module)
}

// Days a saved module stays fresh before a new purchase makes sense. The SQL
// function data.domain_fresh keeps the same numbers.
export const freshness = { ownDays: 14, foreignDays: 30, linkDays: 7 } as const
export function isFresh(module: ProfileModule, own: boolean, day: string, today: string) {
  if (module === 'history' || module === 'linkHistory') return day.slice(0, 7) === today.slice(0, 7)
  if (module === 'linkDays' || module === 'linkChanges') return day === today
  const age = (Date.parse(today) - Date.parse(day)) / 86400000
  const limit = isLinkModule(module)
    ? freshness.linkDays
    : own
      ? freshness.ownDays
      : freshness.foreignDays
  return age < limit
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
export const ProfileQuery = z.strictObject({ domain: WebsiteDomain, group: ProfileGroup })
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
})
export type DomainProfileLatest = z.infer<typeof DomainProfileLatest>

export const TimelineQuery = z.strictObject({
  domain: WebsiteDomain,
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

export const EntityQuery = z.strictObject({
  domain: WebsiteDomain,
  kind: EntityKind,
  market: MarketKey.optional(),
  scope: WebsiteDomain.optional(),
  page: z.int().min(1).max(1000).default(1),
  pageSize: z.int().min(1).max(500).default(100),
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
  total: z.int().nonnegative(),
  rows: z.array(ProfileEntity).max(500),
})
export type DomainEntities = z.infer<typeof DomainEntities>

export const ObservationQuery = z.strictObject({
  domain: WebsiteDomain.optional(),
  group: ProfileGroup,
})
export type ObservationQuery = z.infer<typeof ObservationQuery>
export const ProfileObservation = z.strictObject({
  id: z.uuid(),
  domain: WebsiteDomain,
  module: ProfileModule,
  market: MarketKey,
  rival: WebsiteDomain.nullable(),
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

// The newest saved document per module of each domain, from every website of
// the customer. Bodies are parsed by the reader with the document contracts.
export const ModulesQuery = z.strictObject({
  domains: z.array(WebsiteDomain).min(1).max(20),
  group: ProfileGroup,
  market: Market,
})
export type ModulesQuery = z.infer<typeof ModulesQuery>
export const ProfileDocument = z.strictObject({
  id: z.uuid(),
  kind: z.enum(['domainSnapshot', 'domainReport', 'linkReport', 'marketLinks']),
  body: z.record(z.string(), z.unknown()),
})
export const DomainModules = z.strictObject({
  workspaceId: WorkspaceId,
  documents: z.array(ProfileDocument).max(400),
})
export type DomainModules = z.infer<typeof DomainModules>

// Modules the domain overview buys. ranked is the list of ranking keywords,
// gap compares the domain with one rival. Prices are previews without an offer.
export const OverviewModule = z.enum([
  'ranked',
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
  domain: WebsiteDomain,
  group: ProfileGroup,
  market: Market,
  // Keyword gaps against these rivals, at most three.
  rivals: z.array(WebsiteDomain).max(3).default([]),
})
export type ProfilePriceQuery = z.input<typeof ProfilePriceQuery>
export const ProfilePrices = z.strictObject({
  workspaceId: WorkspaceId,
  // The person may buy: editor of the website with an active supplier.
  canBuy: z.boolean(),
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
