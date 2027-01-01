import { z } from 'zod'
import { visibleIssue, visibleText } from './whitespace.ts'
import { WorkspaceId } from './access.ts'
import { Day } from './analytics.ts'
import { Market, Phrase, PublicPage } from './keywords.ts'
import { MarketPreviewId } from './market-orders.ts'
import { DecimalAmount } from './order-money.ts'
import { Period, RankingFilter, volumeSource } from './rankings.ts'
import { WebsiteDomain } from './settings.ts'
import { MarketDomain } from './market-domain.ts'

// One competitor pool per website (docs/competitors.md). Rankings, the
// competitor analysis and keyword research read and write the same entries.

// Confirmed hosts are the fixed competitors of rankings, at most this many.
export const poolLimit = 10
export const poolPageSize = 10

export const PoolState = z.enum(['confirmed', 'suggested', 'hidden'])
export type PoolState = z.infer<typeof PoolState>
// Who named a host: discovered in tracked result lists, the competitor
// analysis, keyword research or typed in by hand.
export const PoolSource = z.enum(['tracking', 'analysis', 'research', 'manual'])
export type PoolSource = z.infer<typeof PoolSource>

const time = z.int().min(946684800000).max(8640000000000000)
const count = z.int().min(0)
// Hundredths of a percent, 0 to 10,000.
const share = z.int().min(0).max(10000)

export const PoolEntry = z.strictObject({
  host: z.string().min(3).max(253),
  label: z.string().max(80).nullable(),
  state: PoolState,
  sources: z.array(PoolSource).min(1).max(4),
  // Evidence from the newest day with host sums of tracked keywords. Null
  // when the host does not appear in the result lists of tracked keywords.
  evidence: z
    .strictObject({
      // Tracked keywords with the host in the newest result list.
      keywords: count,
      // Of those, keywords on which the own website ranks too.
      shared: count,
      top10: count,
      // Share of the own ranking keywords on which the host ranks too.
      overlap: share,
      // Estimated clicks against position 1 on every tracked keyword.
      visibility: share,
      day: z.iso.date(),
    })
    .nullable(),
  createdAt: time,
  updatedAt: time,
  confirmedAt: time.nullable(),
})
export type PoolEntry = z.infer<typeof PoolEntry>

export const PoolQuery = z.strictObject({
  state: PoolState.default('confirmed'),
  page: z.int().min(1).max(1000).default(1),
})
export type PoolQuery = z.input<typeof PoolQuery>

export const CompetitorPool = z.strictObject({
  workspaceId: WorkspaceId,
  state: PoolState,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(poolPageSize),
  total: count,
  items: z.array(PoolEntry).max(poolPageSize),
  counts: z.strictObject({ confirmed: count, suggested: count, hidden: count }),
  limit: z.int().min(1).max(poolLimit),
  canManage: z.boolean(),
})
export type CompetitorPool = z.infer<typeof CompetitorPool>

const Label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine(visibleText, visibleIssue)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u)
  .nullable()

// Puts a host into a state. Confirming a new host creates it, the source is
// added to its sources. Leaving out the label keeps the current one.
export const PoolChange = z.strictObject({
  // null requires a new host. Older callers omit the precondition.
  expectedUpdatedAt: time.nullable().optional(),
  domain: WebsiteDomain,
  state: PoolState,
  source: PoolSource.default('manual'),
  label: Label.optional(),
})
export type PoolChange = z.input<typeof PoolChange>

// Takes a host out of the pool. A host still found in tracked result lists
// stays as a suggestion, any other host leaves.
export const PoolRemoval = z.strictObject({ domain: WebsiteDomain, expectedUpdatedAt: time.optional() })
export type PoolRemoval = z.infer<typeof PoolRemoval>

export const PoolResult = z.strictObject({ workspaceId: WorkspaceId, entry: PoolEntry.nullable() })
export type PoolResult = z.infer<typeof PoolResult>

// ---------------------------------------------------------------------------
// Competitor analysis (docs/competitors.md, "Analysis"). Every figure reads the
// own rankings measurement of the pool: free, no supplier call.

// The selection of the rankings read model: period and keyword filter.
export const AnalysisQuery = z.strictObject({ period: Period, filter: RankingFilter.default({}) })
export type AnalysisQuery = z.input<typeof AnalysisQuery>

const host = z.string().min(1).max(253)
const rank = z.int().min(1).max(100)
// Own website first, then the confirmed hosts in the order they joined.
const perHost = z.array(count).max(poolLimit + 1)
export const HostStanding = z.strictObject({
  host,
  label: z.string().max(80).nullable(),
  own: z.boolean(),
  // State on the newest result list of each keyword in the period.
  keywords: count,
  top3: count,
  top10: count,
  // Best positions 1–3, 4–10, 11–20, 21–50 and 51–100.
  bands: z.array(count).length(5),
  // Keywords measured at least twice in the period that entered or left the
  // first ten between the first and the newest result list.
  entered: count,
  left: count,
  // Keywords whose AI overview, featured snippet or local pack names the host.
  // Null while no result list of the selection stored its element types.
  ai: count.nullable(),
  snippet: count.nullable(),
  local: count.nullable(),
})
export type HostStanding = z.infer<typeof HostStanding>
export const TopicStanding = z.strictObject({
  // The topic of tracked keywords, null for keywords without one.
  topic: z.string().max(120).nullable(),
  keywords: count,
  // Keywords of the topic with the host in the first ten, same order as hosts.
  top10: perHost,
  // Search volume of the topic where a pool host is in the first ten and the own website is not.
  gapVolume: count.nullable(),
})
export type TopicStanding = z.infer<typeof TopicStanding>
export const CompetitorAnalysis = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  // Newest measurement day of the selection, null without one.
  day: z.iso.date().nullable(),
  // Keywords with a stored result list in the period.
  sample: count,
  // Of those, keywords with an earlier result list in the period.
  compared: count,
  hosts: z
    .array(HostStanding)
    .min(1)
    .max(poolLimit + 1),
  topics: z.array(TopicStanding).max(50),
  // The same keywords grouped by rankings list and by a shared main term
  // (null: without list, without shared term). Topics without any fall back to these.
  lists: z.array(TopicStanding).max(50),
  terms: z.array(TopicStanding).max(50),
  // AI answers of the period that cite a host as a source, per model.
  answers: z.strictObject({
    total: count,
    models: z
      .array(z.strictObject({ model: z.string().min(1).max(100), answers: count, cited: perHost }))
      .max(12),
  }),
  // Operator rate for supplier values in US dollars, null without a direct supplier.
  eurPerUsd: DecimalAmount.nullable(),
})
export type CompetitorAnalysis = z.infer<typeof CompetitorAnalysis>

// Two hosts of the pool or the own website against each other.
export const DuelQuery = AnalysisQuery.extend({ a: WebsiteDomain, b: WebsiteDomain }).refine(
  (q) => poolHost(q.a) !== poolHost(q.b),
)
export type DuelQuery = z.input<typeof DuelQuery>
export const duelPointLimit = 2000
export const CompetitorDuel = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  a: host,
  b: host,
  // Day of the newest result list in the period.
  day: z.iso.date().nullable(),
  // Keywords of the newest result lists on which at least one side ranks.
  total: count,
  winsA: count,
  winsB: count,
  shared: count,
  // The keywords with most search volume first, at most duelPointLimit.
  points: z
    .array(
      z.strictObject({
        phrase: Phrase,
        volume: count.nullable(),
        ...volumeSource,
        a: rank.nullable(),
        b: rank.nullable(),
      }),
    )
    .max(duelPointLimit),
  // Keywords whose better side changed between two result lists in the period.
  changes: count,
  // Pages of b in the newest result lists, the most searched keywords first.
  // shared counts the keywords of a page on which a ranks as well.
  pages: z
    .array(
      z.strictObject({
        url: PublicPage,
        keywords: count,
        top10: count,
        best: rank,
        volume: count.nullable(),
        shared: count,
      }),
    )
    .max(8),
  // The newest changes, the most searched first on the same day.
  recent: z
    .array(
      z.strictObject({
        phrase: Phrase,
        day: z.iso.date(),
        a: rank.nullable(),
        b: rank.nullable(),
        leader: z.enum(['a', 'b']),
        // The last result list before, when the other side led.
        before: z.strictObject({ day: z.iso.date(), a: rank.nullable(), b: rank.nullable() }),
      }),
    )
    .max(5),
})
export type CompetitorDuel = z.infer<typeof CompetitorDuel>

// Binding maximum per module as a fresh quote would state it, without an offer.
// rivals (organic competitors) is offered for the own website only. gap and
// linkGap compare a domain with one rival. history and linkHistory are the
// monthly series of the market and of the link index (twelve months).
export const AnalysisModule = z.enum([
  'totals',
  'linkTotals',
  'pages',
  'rivals',
  'gap',
  'linkGap',
  'history',
  'linkHistory',
])
export type AnalysisModule = z.infer<typeof AnalysisModule>
export const PriceQuery = z.strictObject({
  refresh: z
    .array(
      z.strictObject({
        domain: MarketDomain,
        module: AnalysisModule,
        rival: MarketDomain.optional(),
      }),
    )
    .max((poolLimit + 1) * 8)
    .optional(),
  domains: z
    .array(MarketDomain)
    .min(1)
    .max(poolLimit + 1),
  // Keyword and link gaps: what the rival has and the domain lacks, one module per pair.
  gaps: z
    .array(
      z.strictObject({
        domain: MarketDomain,
        rival: MarketDomain,
        module: z.enum(['gap', 'linkGap']).default('linkGap'),
      }),
    )
    .max(poolLimit * 4)
    .default([]),
  market: Market,
  from: Day,
  to: Day,
})
export type PriceQuery = z.input<typeof PriceQuery>
export const AnalysisPrices = z.strictObject({
  workspaceId: WorkspaceId,
  // The person may buy: editor of the website with an active supplier.
  canBuy: z.boolean(),
  // The person may edit the website. False canBuy with true canManage means no active supplier.
  canManage: z.boolean(),
  items: z
    .array(
      z.strictObject({
        domain: WebsiteDomain,
        module: AnalysisModule,
        rival: WebsiteDomain.optional(),
        maximumCents: count,
        previewId: MarketPreviewId.optional(),
        refresh: z.literal(true).optional(),
      }),
    )
    .max((poolLimit + 1) * AnalysisModule.options.length + poolLimit * 4),
})
export type AnalysisPrices = z.infer<typeof AnalysisPrices>
// Below this binding maximum a module starts at once. From it, a confirmation shows first.
export const directPurchaseCents = 10

// The host as stored: lowercase, without "www.".
export function poolHost(domain: string) {
  return domain.toLowerCase().replace(/^www\./, '')
}

// A brand name the product already knows for a domain, offered in the competitor
// dialog. Stored data only, never a paid request and never derived from the domain.
export const BrandQuery = z.strictObject({ domain: WebsiteDomain })
export type BrandQuery = z.infer<typeof BrandQuery>
export const KnownBrand = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  name: z.string().trim().min(1).max(80).nullable(),
})
export type KnownBrand = z.infer<typeof KnownBrand>

// Platforms are no competitors: social networks, video and image sites,
// marketplaces, directories and encyclopedias. Subdomains count as well.
export const platformHosts = [
  'facebook.com',
  'instagram.com',
  'youtube.com',
  'tiktok.com',
  'pinterest.com',
  'pinterest.de',
  'linkedin.com',
  'x.com',
  'twitter.com',
  'reddit.com',
  'wikipedia.org',
  'amazon.de',
  'amazon.com',
  'ebay.de',
  'ebay.com',
  'pexels.com',
  'unsplash.com',
  'shutterstock.com',
  'istockphoto.com',
  'gettyimages.com',
  'gettyimages.de',
  'adobe.com',
  'google.com',
  'google.de',
  'yelp.com',
  'yelp.de',
  'gelbeseiten.de',
  'dasoertliche.de',
  'flickr.com',
  'behance.net',
  'vimeo.com',
  'quora.com',
] as const
