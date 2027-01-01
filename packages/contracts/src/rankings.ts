import { z } from 'zod'
import { GoogleUpdate, GoogleUpdateCoverage } from './google-updates.ts'
export { googleUpdates, googleUpdateCoverage, updatesIn, GoogleUpdate } from './google-updates.ts'
import { WorkspaceId } from './access.ts'
import { KeywordQuote, QuoteLine, RankDepth } from './keyword-orders.ts'
import { PurchaseLimit, DecimalAmount } from './order-money.ts'
import { Description, Device, KeywordId, KeywordSelection, Phrase, SerpType } from './keywords.ts'
export { SerpType }
import { WebsiteDomain } from './settings.ts'
import {
  ExportQuery,
  KeywordTableQuery,
  Period,
  RankFeatures,
  RankInterval,
  RankingQuery,
  RankingRow,
  competitorLimit,
  exportLimit,
  maxPeriodDays,
  rankingPageLimit,
  volumeSource,
} from './ranking-table.ts'

// The table with its filters and rows is in ranking-table.ts.
export * from './ranking-table.ts'
export * from './ranking-diagnosis.ts'
export * from './ranking-course.ts'
export * from './ranking-evidence.ts'
export * from './ranking-losses.ts'
export * from './ranking-suggestions.ts'
export * from './ranking-track.ts'

const day = z.iso.date()
const time = z.int().min(946684800000).max(8640000000000000)
const count = z.int().min(0).max(10_000_000_000)
const rank = z.int().min(1).max(100)
const percent = z.number().min(0).max(100)

export const HistoryQuery = z.strictObject({ period: Period, interval: RankInterval.optional() })
export type HistoryQuery = z.infer<typeof HistoryQuery>
export const HistoryPoint = z.strictObject({
  day,
  measuredAt: time,
  position: rank.nullable(),
  depth: rank,
  url: z.string().max(2048).nullable(),
  features: RankFeatures,
  results: z.int().min(0).max(250),
  // An own measurement (file or typed in). It can go to the trash as rankings.reading.
  readingId: z.string().max(60).optional(),
  // The first ten organic results of the measurement, while stored (400 days).
  top10: z
    .array(
      z.strictObject({
        position: rank,
        host: z.string().max(253),
        url: z.string().max(2048),
        own: z.boolean(),
        // url names only the host, see Result.
        cut: z.literal(true).optional(),
      }),
    )
    .max(10),
})
export const CompetitorSeries = z.strictObject({
  host: z.string().max(253),
  fixed: z.boolean(),
  points: z.array(z.strictObject({ day, position: rank.nullable() })).max(maxPeriodDays),
})
export const UrlChange = z.strictObject({
  day,
  from: z.string().max(2048).nullable(),
  to: z.string().max(2048).nullable(),
})
export const KeywordHistory = z.strictObject({
  googleUpdates: z.array(GoogleUpdate).optional(),
  googleUpdateCoverage: GoogleUpdateCoverage.optional(),
  workspaceId: WorkspaceId,
  keyword: RankingRow.pick({
    id: true,
    phrase: true,
    market: true,
    language: true,
    device: true,
    location: true,
    topic: true,
    targetPage: true,
  }),
  period: Period,
  points: z.array(HistoryPoint).max(maxPeriodDays),
  // Fixed competitors and the five best other hosts of the latest result list.
  competitors: z.array(CompetitorSeries).max(competitorLimit + 5),
  urlChanges: z.array(UrlChange).max(maxPeriodDays),
  // Every own page that ranked in the period. More than one suggests cannibalization.
  urls: z
    .array(z.strictObject({ url: z.string().max(2048), days: count, first: day, last: day, best: rank }))
    .max(100),
})
export type KeywordHistory = z.infer<typeof KeywordHistory>

export const CompetitorRow = z.strictObject({
  host: z.string().max(253),
  label: z.string().max(80).nullable(),
  fixed: z.boolean(),
  // Keywords whose latest result list in the period contains the host.
  keywords: count,
  shared: count,
  top3: count,
  top10: count,
  averagePosition: z.number().min(1).max(100).nullable(),
  visibility: percent,
})
export const CompetitorQuery = RankingQuery.extend({
  limit: z.int().min(1).max(100).default(25),
})
export type CompetitorQuery = z.infer<typeof CompetitorQuery>
export const RankingCompetitors = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  // Keywords with a stored result list. The sample behind every share.
  sample: count,
  // Visibility weighted by search volume, the same decision as the summary.
  weighted: z.boolean(),
  own: CompetitorRow.omit({ label: true, fixed: true, shared: true }),
  items: z.array(CompetitorRow).max(100 + competitorLimit),
  // Days whose sums are still being added up.
  pendingDays: count,
  canManage: z.boolean(),
})
export type RankingCompetitors = z.infer<typeof RankingCompetitors>

// Daily competitor values over the period. Fixed competitors come first,
// then the strongest other hosts. Each day counts the measurements of that day.
export const CompetitorTimelineQuery = RankingQuery.extend({
  limit: z.int().min(0).max(10).default(5),
  interval: RankInterval.optional(),
})
export type CompetitorTimelineQuery = z.infer<typeof CompetitorTimelineQuery>
export const HostDay = z.strictObject({
  day,
  // Keywords with a stored result list measured that day.
  sample: count,
  keywords: count,
  top10: count,
  averagePosition: z.number().min(1).max(100).nullable(),
  visibility: percent,
})
export const HostSeries = z.strictObject({
  host: z.string().max(253),
  label: z.string().max(80).nullable(),
  fixed: z.boolean(),
  points: z.array(HostDay).max(maxPeriodDays),
})
export const CompetitorTimeline = z.strictObject({
  googleUpdates: z.array(GoogleUpdate).optional(),
  googleUpdateCoverage: GoogleUpdateCoverage.optional(),
  workspaceId: WorkspaceId,
  period: Period,
  // hostSums: precomputed day sums. points: computed from the results for
  // list, tracking or search filters.
  source: z.enum(['hostSums', 'points']),
  // Visibility weighted by search volume, the same decision as the summary.
  weighted: z.boolean(),
  own: HostSeries.omit({ label: true, fixed: true }),
  items: z.array(HostSeries).max(competitorLimit + 10),
  // Days whose host sums are still being computed (about a minute).
  pendingDays: count,
})
export type CompetitorTimeline = z.infer<typeof CompetitorTimeline>

// Measuring a selection: explicit keywords or the current table filters.
// Larger selections become several binding quotes of at most 100 keywords.
export const MeasureSelection = z.union([
  z.strictObject({ ids: z.array(KeywordId).min(1).max(exportLimit) }),
  z.strictObject({ query: ExportQuery }),
])
export type MeasureSelection = z.infer<typeof MeasureSelection>
export const MeasureRequest = z.strictObject({
  selection: MeasureSelection,
  depth: RankDepth.default(100),
})
export type MeasureRequest = z.infer<typeof MeasureRequest>
// A free price preview from the tariff. Creates no quote and stores nothing.
// Saved keywords (a selection, the observed ones by a query) or a number of
// new keywords. Device and place do not change the price of a measurement.
export const MeasurePriceRequest = z
  .strictObject({
    selection: MeasureSelection.optional(),
    count: z.int().min(1).max(exportLimit).optional(),
    // Stored rows about to be tracked on a list or another device.
    candidates: KeywordSelection.optional(),
    depth: RankDepth.default(100),
  })
  .refine((value) => !value.candidates || value.count !== undefined)
  .refine((value) => (value.selection === undefined) !== (value.count === undefined), {
    message: 'Either a selection or a count',
  })
export type MeasurePriceRequest = z.infer<typeof MeasurePriceRequest>
export const MeasurePrice = z.strictObject({
  workspaceId: WorkspaceId,
  // Tracked keywords priced: each distinct search counts once.
  keywords: count,
  unsuited: count.optional(),
  orders: count,
  depth: RankDepth,
  channel: z.enum(['cloud', 'connect', 'selfhost']),
  simulated: z.boolean(),
  // The most the organization's balance would be charged. Zero in self-hosting.
  maximumCents: count,
  // Provider cost the operator pays with the instance's own account.
  operatorCost: z.strictObject({ usd: DecimalAmount, cents: count }).nullable(),
  // Second measurements the maximum includes, for keywords that could lose a
  // known position. Absent or zero without one.
  rechecks: count.optional(),
  // For a number of new keywords: the same maximum at every depth.
  steps: z
    .array(z.strictObject({ depth: RankDepth, maximumCents: count, operatorCents: count.nullable() }))
    .max(10)
    .optional(),
  // For a number of new keywords: what a person sees before saving and buying them with one
  // click. The binding quote follows with that click and never exceeds the maximum above.
  offer: z
    .strictObject({
      lines: z.array(QuoteLine.extend({ quantity: count })).max(3),
      // The rate of the reservation, only for the instance's own account.
      eurPerUsd: DecimalAmount.nullable(),
      // The smallest rest of balance and money limits. Null without one or for people who
      // do not see the billing.
      availableCents: count.nullable(),
      limit: PurchaseLimit.nullable().optional(),
      blocked: z.enum(['limit', 'balance']).nullable(),
    })
    .optional(),
  validUntil: time,
})
export type MeasurePrice = z.infer<typeof MeasurePrice>
// One binding quote per order of at most 100 keywords, up to batchOrders of them. One is
// confirmed as a keyword order, several together as one batch (keywords/orders/batch).
export const MeasureQuotes = z.strictObject({
  workspaceId: WorkspaceId,
  keywords: count,
  // The most the organization's balance is charged. Zero when the operator pays the provider.
  maximumCents: count,
  // Provider cost the operator pays with the instance's own account (self-hosting):
  // estimated USD and its EUR budget in cents, rounded up. Null when the balance pays.
  operatorCost: z.strictObject({ usd: DecimalAmount, cents: count.nullable() }).nullable(),
  // Left out: already being measured, cannot be measured, or kept for the next purchase.
  pending: count.optional(),
  unsuited: count.optional(),
  left: count.optional(),
  quotes: z.array(KeywordQuote).max(100),
})
export type MeasureQuotes = z.infer<typeof MeasureQuotes>
export const RetryRequest = z.strictObject({ orderId: z.uuid().toLowerCase() })
export type RetryRequest = z.infer<typeof RetryRequest>

// Saved table views of the signed-in person. The area names the table.
export const ViewArea = z.enum(['rankings', 'keywordResearch'])
export type ViewArea = z.infer<typeof ViewArea>
const viewName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u)
export const SavedView = z.strictObject({
  id: z.uuid(),
  area: ViewArea,
  name: viewName,
  // The table state as the page keeps it (filters, sort, columns), at most 16 KB.
  state: z.record(z.string(), z.unknown()),
  createdAt: time,
  updatedAt: time,
  version: z.int().min(1),
})
export type SavedView = z.infer<typeof SavedView>
export const SavedViews = z.strictObject({
  workspaceId: WorkspaceId,
  area: ViewArea,
  items: z.array(SavedView).max(50),
})
export type SavedViews = z.infer<typeof SavedViews>
export const SaveView = z.strictObject({
  area: ViewArea,
  // Without id a new view. With id and version an update of that view.
  id: z.uuid().optional(),
  version: z.int().min(1).optional(),
  name: viewName,
  state: z.record(z.string(), z.unknown()),
})
export type SaveView = z.infer<typeof SaveView>
export const RemoveView = z.strictObject({ area: ViewArea, id: z.uuid() })
export type RemoveView = z.infer<typeof RemoveView>
export const ViewsQuery = z.strictObject({ area: ViewArea })

export const FixedCompetitor = z.strictObject({
  host: z.string().max(253),
  label: z.string().max(80).nullable(),
  createdAt: time,
})
export const FixedCompetitors = z.strictObject({
  workspaceId: WorkspaceId,
  items: z.array(FixedCompetitor).max(competitorLimit),
  canManage: z.boolean(),
})
export type FixedCompetitors = z.infer<typeof FixedCompetitors>
export const AddCompetitor = z.strictObject({
  domain: WebsiteDomain,
  label: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\p{Cc}\p{Cs}]+$/u)
    .nullable()
    .default(null),
})
export type AddCompetitor = z.infer<typeof AddCompetitor>
export const RemoveCompetitor = z.strictObject({ domain: WebsiteDomain })
export type RemoveCompetitor = z.infer<typeof RemoveCompetitor>

// The host as stored: lowercase, without "www.".
export function competitorHost(domain: string) {
  return domain.toLowerCase().replace(/^www\./, '')
}

// ---------------------------------------------------------------------------
// Data depth (API.md, "Datentiefe"). Every endpoint reads the same selection
// as the table: period, filter and the table's column filters.

// Features whose sources are stored per host.
export const FeatureKind = z.enum(['ai', 'snippet', 'local'])
export type FeatureKind = z.infer<typeof FeatureKind>
export const Owner = z.enum(['own', 'competitor', 'other', 'unknown'])
export type Owner = z.infer<typeof Owner>
const paging = {
  page: z.int().min(1).max(10000).default(1),
  pageSize: z.union([z.literal(10), z.literal(25), z.literal(50), z.literal(100)]).default(50),
}
const host = z.string().max(253)
const url = z.string().max(2048)

// Heatmap keyword x measurement. Columns are the measurement days of the
// period, condensed into equal buckets when there are more than columns.
// A cell shows the newest measurement inside its bucket.
export const HeatmapQuery = KeywordTableQuery.omit({ facets: true }).extend({
  pageSize: paging.pageSize,
  columns: z.int().min(5).max(60).default(30),
})
export type HeatmapQuery = z.infer<typeof HeatmapQuery>
export const HeatClass = z.enum(['top3', 'top10', 'top20', 'top50', 'top100', 'notFound', 'beyond'])
export const HeatCell = z
  .strictObject({
    position: rank.nullable(),
    // notFound: '>depth' (checked to depth without a hit).
    depth: rank,
    class: HeatClass,
  })
  .nullable()
export const RankingHeatmap = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  columns: z.array(z.strictObject({ from: day, to: day })).max(60),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  rows: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        device: Device,
        location: Description.nullable(),
        cells: z.array(HeatCell).max(60),
        // Per cell: the ranking URL and whether its page differs from the
        // measurement before (also one before the period). Null without a URL.
        urls: z.array(z.strictObject({ url: url.nullable(), changed: z.boolean() }).nullable()).max(60),
      }),
    )
    .max(rankingPageLimit),
})
export type RankingHeatmap = z.infer<typeof RankingHeatmap>

// Position x search volume. Up to 2000 single points. Above that the points
// are aggregated into position x volume cells.
export const ScatterQuery = KeywordTableQuery.omit({
  facets: true,
  page: true,
  pageSize: true,
  sort: true,
  desc: true,
})
export type ScatterQuery = z.infer<typeof ScatterQuery>
export const RankingScatter = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  aggregated: z.boolean(),
  // Keywords with a position or a not-found check and a known volume.
  plotted: count,
  // Measured keywords without a known volume (not plotted).
  withoutVolume: count,
  points: z
    .array(
      z.strictObject({
        // Null: not found (plotted beyond the depth).
        position: rank.nullable(),
        volume: count,
        keywords: count,
        // The keyword of a single point.
        keyword: z.strictObject({ id: KeywordId, phrase: Phrase }).nullable(),
        // The keywords of the point with the most volume, at most 3.
        top: z
          .array(
            z.strictObject({ id: KeywordId, phrase: Phrase, position: rank.nullable(), volume: count }),
          )
          .max(3),
      }),
    )
    .max(2000),
})
export type RankingScatter = z.infer<typeof RankingScatter>

// Ranking pages, directories, topics, lists and tags of the own website, from the
// state on the last day of the period, change against the previous period.
export const GroupBy = z.enum(['page', 'directory', 'topic', 'list', 'tag'])
export type GroupBy = z.infer<typeof GroupBy>
export const GroupQuery = KeywordTableQuery.omit({ facets: true, sort: true, pageSize: true }).extend({
  by: GroupBy,
  // Directory depth: /a/ (1) up to /a/b/c/ (3).
  level: z.int().min(1).max(3).default(1),
  sort: z.enum(['keywords', 'position', 'change', 'volume', 'traffic', 'name']).default('traffic'),
  pageSize: paging.pageSize,
  // Only groups with a cannibalization conflict.
  conflicted: z.boolean().optional(),
})
export type GroupQuery = z.infer<typeof GroupQuery>
const Distribution = z.strictObject({
  top3: count,
  top10: count,
  top20: count,
  top100: count,
  notFound: count,
  beyond: count,
})
export const GroupRow = z.strictObject({
  // URL, directory path, topic, list or tag. Null: no topic.
  name: z.string().max(2048).nullable(),
  keywords: count,
  // Distinct ranking pages (every group but a page).
  pages: count,
  averagePosition: z.number().min(1).max(100).nullable(),
  // Positive when the average position improved.
  change: z.number().min(-99).max(99).nullable(),
  volume: count.nullable(),
  traffic: z.number().min(0).nullable(),
  distribution: Distribution,
  // The best ranking keyword of the group (best position, then volume).
  best: z.strictObject({ phrase: Phrase, position: rank }).nullable(),
  // Keywords of the group with several own pages in their newest result list.
  conflicts: count,
  // Pages only (null otherwise): the other own pages in the result lists of
  // the group's keywords, by shared keywords, at most 5, and their number.
  rivals: z
    .strictObject({
      total: count,
      items: z.array(z.strictObject({ url, path: url, keywords: count })).max(5),
    })
    .nullable(),
})
export const RankingGroups = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  by: GroupBy,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  // Groups with a conflict under every other filter.
  withConflict: count,
  items: z.array(GroupRow).max(rankingPageLimit),
})
export type RankingGroups = z.infer<typeof RankingGroups>

// Keywords with several own URLs in one result list or a change of the
// ranking URL inside the period.
export const CannibalQuery = KeywordTableQuery.omit({ facets: true, sort: true, pageSize: true }).extend(
  {
    pageSize: paging.pageSize,
  },
)
export type CannibalQuery = z.infer<typeof CannibalQuery>
export const RankingCannibalization = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  // Measured keywords of the selection.
  measured: count,
  keywords: count,
  pages: count,
  share: percent,
  switches: count,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  items: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        position: rank.nullable(),
        depth: rank.describe('Number of organic positions checked.'),
        // Own URLs of the newest result list, best first.
        urls: z.array(z.strictObject({ url, position: rank })).max(10),
        // Ranking URL changes inside the period, newest first.
        switches: z.array(z.strictObject({ day, from: url.nullable(), to: url })).max(20),
        // Which own URL ranked when: the period in at most 30 equal slices,
        // equal neighbours merged. Null url: measured without a ranking page.
        // cut: ranked with an address that is not published.
        band: z
          .array(
            z.strictObject({
              from: day,
              to: day,
              url: url.nullable(),
              cut: z.literal(true).optional(),
            }),
          )
          .max(30),
      }),
    )
    .max(rankingPageLimit),
})
export type RankingCannibalization = z.infer<typeof RankingCannibalization>

// Overlap with every domain of the result lists (state on the last day).
export const OverlapQuery = KeywordTableQuery.omit({ facets: true, sort: true, pageSize: true }).extend({
  sort: z.enum(['shared', 'ahead', 'top10', 'ai', 'host']).default('shared'),
  pageSize: paging.pageSize,
})
export type OverlapQuery = z.infer<typeof OverlapQuery>
export const CompetitorOverlap = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  // Keywords with a stored result list.
  sample: count,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  items: z
    .array(
      z.strictObject({
        host,
        fixed: z.boolean(),
        // Keywords where both rank.
        shared: count,
        // The competitor ranks better / the own site ranks better.
        ahead: count,
        behind: count,
        // Only the competitor was found.
        only: count,
        top3: count,
        top10: count,
        averagePosition: z.number().min(1).max(100).nullable(),
        // Null for measurements before feature sources were stored.
        aiCitations: count.nullable(),
        snippets: count.nullable(),
      }),
    )
    .max(rankingPageLimit),
})
export type CompetitorOverlap = z.infer<typeof CompetitorOverlap>
// Own position against the best fixed competitor of a keyword: both found and
// own better (ahead) or worse (behind), only a competitor, only the website.
export const Relation = z.enum(['ahead', 'behind', 'onlyThem', 'onlyUs'])
export type Relation = z.infer<typeof Relation>
// Keyword x fixed competitor, state on the last day.
export const CompetitorHeatmap = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  hosts: z.array(host).max(competitorLimit),
  // Keywords per relation under every other filter.
  relations: z.strictObject({ ahead: count, behind: count, onlyThem: count, onlyUs: count }),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  rows: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        volume: count.nullable(),
        ...volumeSource,
        relation: Relation.nullable(),
        // Own position minus the best fixed competitor, a missing side at
        // depth + 1. Positive: behind. Null without a stored result list.
        gap: z.int().min(-100).max(100).nullable(),
        own: HeatCell,
        // One cell per host, same order. Null cell: no stored result list.
        cells: z.array(HeatCell).max(competitorLimit),
      }),
    )
    .max(rankingPageLimit),
})
export type CompetitorHeatmap = z.infer<typeof CompetitorHeatmap>

// Result pages of the selection: feature landscape, owners and changes.
export const SerpOverview = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  // Measured keywords with element types stored (newest measurement).
  analyzed: count,
  // Measured keywords without stored element types (older measurements).
  unknown: count,
  ownAiCitations: count,
  ownSnippets: count,
  // All selected keywords, including those still awaiting their first measurement.
  keywords: count,
  // Keywords with changes and individual feature changes between measurements.
  changed: count,
  changes: count,
  added: count,
  latest: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        day,
        type: SerpType,
        change: z.enum(['added', 'removed']),
      }),
    )
    .max(8),
  features: z
    .array(
      z.strictObject({
        type: SerpType,
        keywords: count,
        share: percent,
        // Who appears, for ai, featured_snippet and local_pack only.
        owners: z
          .strictObject({ own: count, competitor: count, other: count, unknown: count })
          .nullable(),
        // The most frequent hosts of ai, featured_snippet and local_pack, at most 10.
        hosts: z
          .array(z.strictObject({ host, keywords: count, owner: Owner.exclude(['unknown']) }))
          .max(10)
          .nullable(),
      }),
    )
    .max(64),
})
export type SerpOverview = z.infer<typeof SerpOverview>
export const SerpKeywordsQuery = KeywordTableQuery.omit({ facets: true, pageSize: true }).extend({
  type: SerpType.optional(),
  // Only keywords whose features changed inside the period.
  changed: z.boolean().optional(),
  pageSize: paging.pageSize,
})
export type SerpKeywordsQuery = z.infer<typeof SerpKeywordsQuery>
export const SerpKeywords = z.strictObject({
  workspaceId: WorkspaceId,
  period: Period,
  page: z.int().min(1),
  pageSize: z.int().min(1).max(rankingPageLimit),
  total: count,
  items: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        position: rank.nullable(),
        depth: rank.describe('Number of organic positions checked.'),
        measuredAt: time,
        types: z.array(SerpType).max(64).nullable(),
        volume: count.nullable(),
        ...volumeSource,
        // Net change of the period: types present at the end but not at the
        // first stored measurement of the period, and the reverse.
        added: z.array(SerpType).max(64),
        removed: z.array(SerpType).max(64),
        owners: z
          .array(z.strictObject({ feature: FeatureKind, owner: Owner, hosts: z.array(host).max(20) }))
          .max(3),
        changes: z
          .array(z.strictObject({ day, type: SerpType, change: z.enum(['added', 'removed']) }))
          .max(50),
      }),
    )
    .max(rankingPageLimit),
})
export type SerpKeywords = z.infer<typeof SerpKeywords>

export const SerpPageQuery = z.strictObject({ day: day.optional() })
export type SerpPageQuery = z.infer<typeof SerpPageQuery>
// The result page of a keyword in its newest measurement, or in the newest one up
// to a day. Titles and texts are provider data, shown as plain text only.
export const SerpPage = z.strictObject({
  workspaceId: WorkspaceId,
  keywordId: KeywordId,
  // Null without a measurement by that day.
  measuredAt: time.nullable(),
  source: z.enum(['file', 'manual', 'provider']).nullable(),
  position: rank.nullable(),
  depth: rank.nullable(),
  // Element types of the whole page. Null: not stored.
  types: z.array(SerpType).max(64).nullable(),
  // page: every element of page 1, kept for the newest measurement only.
  // results: the organic results of an earlier one. none: nothing is stored.
  detail: z.enum(['page', 'results', 'none']),
  items: z
    .array(
      z.strictObject({
        type: z.string().max(40),
        absolute: z.int().min(1).max(250),
        organic: rank.nullable(),
        title: z.string().max(200).nullable(),
        url: url.nullable(),
        host: host.nullable(),
        // Snippet or element text, cut to 300 characters.
        text: z.string().max(300).nullable(),
        owner: Owner,
      }),
    )
    .max(100),
})
export type SerpPage = z.infer<typeof SerpPage>

// The keywords of one measurement order with their result.
export const OrderKeywords = z.strictObject({
  workspaceId: WorkspaceId,
  orderId: z.uuid(),
  depth: RankDepth.nullable(),
  items: z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: Phrase,
        state: z.enum(['delivered', 'missing', 'pending']),
        position: rank.nullable(),
        depth: rank.nullable(),
        measuredAt: time.nullable(),
        unknown: z.literal(true).optional(),
        // Measured without the website and held back, see RankingRow.doubt.
        unconfirmed: z.literal(true).optional(),
      }),
    )
    .max(100),
})
export type OrderKeywords = z.infer<typeof OrderKeywords>
// Same selection, order and paging as the keyword table.
export const CompetitorHeatmapQuery = KeywordTableQuery.omit({ facets: true, pageSize: true }).extend({
  pageSize: paging.pageSize,
  // shared: both found, the own website ahead or behind.
  relation: z.union([Relation, z.literal('shared')]).optional(),
  // Order by the gap instead of sort: largest deficit (behind) or largest
  // lead (ahead) first, keywords without a gap last.
  gap: z.enum(['behind', 'ahead']).optional(),
})
export type CompetitorHeatmapQuery = z.infer<typeof CompetitorHeatmapQuery>
// Same selection as the table, without paging.
export const SerpQuery = ScatterQuery
export type SerpQuery = ScatterQuery
