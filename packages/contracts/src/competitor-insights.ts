import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Day, Window } from './analytics.ts'
import { plus, type KeywordGapRow } from './competitor-figures.ts'
import { DuelQuery, PoolEntry, PoolSource, PoolState, poolLimit } from './competitors.ts'
import { inside, saveLimit, SaveTarget } from './domain-insights.ts'
import { MarketKey } from './domain-profile.ts'
import type { Ranked } from './domain-view.ts'
import { ExportCreate, ExportFormat } from './exports.ts'
import { CompetitorHeatmapQuery } from './rankings.ts'
import { Intent, Market, Phrase } from './keywords.ts'
import { LinkFlag } from './backlinks.ts'
import { amount, count, NumberRange, pageOf, Paging, PeriodScope } from './market-insights.ts'
import { MarketDomain } from './market-domain.ts'
import { WebsiteDomain } from './settings.ts'

// The competitor views as short answers (docs/competitors.md): the saved market figures of
// the own website and its confirmed competitors, and what competitors have and it lacks.

const position = z.int().positive()

// ---------------------------------------------------------------- pool
export const PoolBulk = z.strictObject({
  domains: z
    .array(WebsiteDomain)
    .min(1)
    .max(poolLimit)
    .refine((names) => new Set(names.map((name) => name.toLowerCase())).size === names.length),
  state: PoolState,
  source: PoolSource.default('manual'),
})
export type PoolBulk = z.input<typeof PoolBulk>
export const PoolBulkResult = z.strictObject({
  workspaceId: WorkspaceId,
  entries: z.array(PoolEntry).max(poolLimit),
})

// ---------------------------------------------------------------- market
export const CompetitorMarketQuery = z.strictObject({
  market: Market.optional(),
  ...PeriodScope,
  // These domains instead of the website and its confirmed competitors.
  domains: z.array(MarketDomain).min(1).max(20).optional(),
})
export type CompetitorMarketQuery = z.input<typeof CompetitorMarketQuery>
export const CompetitorMarket = z.strictObject({
  workspaceId: WorkspaceId,
  market: MarketKey,
  period: Window,
  // The own website first, then the confirmed competitors in the order they joined.
  rows: z
    .array(
      z.strictObject({
        domain: WebsiteDomain,
        label: z.string().max(80).nullable(),
        own: z.boolean(),
        // The day and the saved list the search figures come from.
        day: Day.nullable(),
        source: z.enum(['totals', 'rivals', 'history']).nullable(),
        traffic: amount.nullable(),
        keywords: count.nullable(),
        paidTraffic: amount.nullable(),
        valueUsd: amount.nullable(),
        // Keywords on positions 1–3, 4–10, 11–20, 21–50 and 51–100.
        bands: z.array(count).length(5).nullable(),
        // Traffic of the newest month against the first month of the period.
        change: z.strictObject({ from: Day, to: Day, traffic: z.number() }).nullable(),
        linkDay: Day.nullable(),
        authority: count.nullable(),
        domains: count.nullable(),
        links: count.nullable(),
      }),
    )
    .max(20),
})
export const CompetitorHistoryQuery = z.strictObject({
  market: Market.optional(),
  ...PeriodScope,
  metric: z.enum(['traffic', 'keywords', 'paid', 'domains']).default('traffic'),
})
export type CompetitorHistoryQuery = z.input<typeof CompetitorHistoryQuery>
export const CompetitorHistory = z.strictObject({
  workspaceId: WorkspaceId,
  market: MarketKey,
  period: Window,
  metric: CompetitorHistoryQuery.shape.metric.unwrap(),
  // First days of the months. Every line has one value per month, null where nothing is saved.
  months: z.array(Day).max(120),
  lines: z
    .array(
      z.strictObject({
        domain: WebsiteDomain,
        own: z.boolean(),
        values: z.array(amount.nullable()).max(120),
      }),
    )
    .max(poolLimit + 1),
})

// ---------------------------------------------------------------- keyword gaps
export const GapKind = z.enum(['missing', 'shared', 'weaker', 'stronger', 'exclusive'])
export type GapKind = z.infer<typeof GapKind>
const Rivals = z.array(MarketDomain).min(1).max(poolLimit)
export const KeywordGapFilter = z.strictObject({
  // missing: only competitors rank. shared: both do. weaker and stronger: shared keywords on
  // which the best competitor stands above or below the own website. exclusive: only us.
  kind: GapKind.default('missing'),
  // Confirmed competitors when left out.
  rivals: Rivals.optional(),
  search: z.string().trim().min(1).max(200).optional(),
  volume: NumberRange.optional(),
  difficulty: NumberRange.optional(),
  intents: z.array(Intent).min(1).max(4).optional(),
  minRivals: z.int().min(1).max(poolLimit).default(1),
  // The keywords somebody hid instead of the others.
  hidden: z.boolean().default(false),
})
export type KeywordGapFilter = z.output<typeof KeywordGapFilter>
export const KeywordGapQuery = z.strictObject({
  market: Market.optional(),
  ...KeywordGapFilter.shape,
  ...Paging,
  // Without a sort: shared by the most competitors first, then the highest volume.
  sort: z.enum(['phrase', 'volume', 'traffic', 'difficulty', 'rivals', 'position']).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
})
export type KeywordGapQuery = z.input<typeof KeywordGapQuery>
const file = ExportCreate.pick({ locale: true }).extend({
  format: ExportFormat.extract(['csv', 'xlsx', 'json']).default('csv'),
})
export const CompetitorExport = z.discriminatedUnion('kind', [
  file.extend({
    kind: z.literal('competitors.keyword_gaps'),
    filter: KeywordGapQuery.omit({ limit: true, cursor: true }),
  }),
  file.extend({
    kind: z.literal('competitors.keywords'),
    filter: CompetitorHeatmapQuery.omit({ page: true, pageSize: true }),
  }),
  file.extend({ kind: z.literal('competitors.study'), filter: z.strictObject({ id: z.uuid() }) }),
  file.extend({ kind: z.literal('competitors.duel'), filter: DuelQuery }),
])
export type CompetitorExport = z.input<typeof CompetitorExport>

const GapRow = z.strictObject({
  phrase: z.string().min(1).max(200),
  volume: count.nullable(),
  // The day of the purchased list the volume came from.
  volumeDay: Day.optional(),
  difficulty: z.number().min(0).max(100).nullable(),
  intent: Intent.nullable(),
  // Estimated visits the competitors get together. Null: their lists name none.
  traffic: amount.nullable(),
  own: position.nullable(),
  rivals: z
    .array(z.strictObject({ domain: WebsiteDomain, position, url: z.string().max(2100).nullable() }))
    .max(poolLimit),
})
export type GapRow = z.infer<typeof GapRow>
export const GapUnavailable = z.enum(['no_rivals', 'missing_list', 'partial_list'])
export const IntentCounts = z.record(z.enum([...Intent.options, 'unknown']), count)
export const KeywordGaps = z.strictObject({
  unavailable: GapUnavailable.nullable(),
  // All matches before paging. No counts when the comparison is unavailable.
  intentCounts: IntentCounts.nullable(),
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  market: MarketKey,
  compared: z.array(z.strictObject({ domain: WebsiteDomain, day: Day, whole: z.boolean() })).max(11),
  // Domains without the saved list this comparison needs.
  missing: z.array(WebsiteDomain).max(11),
  ...pageOf(GapRow),
})
export type KeywordGaps = z.infer<typeof KeywordGaps>

export const missingGap = (row: KeywordGapRow): GapRow => ({
  phrase: row.phrase,
  volume: row.volume,
  ...(row.volumeDay && { volumeDay: row.volumeDay }),
  difficulty: row.stats?.difficulty ?? null,
  intent: row.stats?.intent ?? null,
  traffic: row.traffic,
  own: null,
  rivals: row.rivals.map(({ host, position, url }) => ({ domain: host, position, url: url ?? null })),
})
// The caller checks that all competitor lists are complete before asking for exclusive rows.
export function sharedGaps(
  own: readonly Ranked[],
  rivals: ReadonlyMap<string, readonly Ranked[]>,
  kind: Exclude<GapKind, 'missing'>,
): GapRow[] {
  const rows = new Map(
    own.map((row) => [
      row.phrase.toLowerCase(),
      {
        phrase: row.phrase,
        volume: row.volume,
        difficulty: row.difficulty,
        intent: row.intent,
        traffic: null as number | null,
        own: row.position,
        rivals: [] as GapRow['rivals'],
      },
    ]),
  )
  for (const [domain, list] of rivals)
    for (const { phrase, position, url, traffic } of list) {
      const row = rows.get(phrase.toLowerCase())
      if (!row) continue
      row.rivals.push({ domain, position, url })
      row.traffic = plus(row.traffic, traffic)
    }
  return [...rows.values()]
    .filter((row) => {
      if (kind === 'exclusive') return rivals.size > 0 && !row.rivals.length
      if (!row.rivals.length) return false
      const best = Math.min(...row.rivals.map(({ position }) => position))
      return kind === 'shared' || (kind === 'weaker' ? best < row.own : best > row.own)
    })
    .sort(
      (a, b) =>
        b.rivals.length - a.rivals.length ||
        (b.volume ?? 0) - (a.volume ?? 0) ||
        (b.traffic ?? 0) - (a.traffic ?? 0) ||
        a.phrase.localeCompare(b.phrase),
    )
}
export function gapMatches(filter: KeywordGapFilter, hidden: ReadonlySet<string>) {
  const text = filter.search?.toLowerCase()
  return (row: GapRow) =>
    hidden.has(row.phrase.toLowerCase()) === filter.hidden &&
    (filter.kind === 'exclusive' || row.rivals.length >= filter.minRivals) &&
    (!text || row.phrase.toLowerCase().includes(text)) &&
    inside(row.volume, filter.volume) &&
    inside(row.difficulty, filter.difficulty) &&
    (!filter.intents || (row.intent !== null && filter.intents.includes(row.intent)))
}
export const KeywordGapChange = z.strictObject({
  market: Market.optional(),
  selection: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('phrases'), phrases: z.array(Phrase).min(1).max(saveLimit) }),
    z.strictObject({
      kind: z.literal('filter'),
      filter: KeywordGapFilter,
      except: z.array(Phrase).max(saveLimit).optional(),
    }),
  ]),
  action: z.discriminatedUnion('do', [
    z.strictObject({ do: z.literal('save'), ...SaveTarget }),
    z.strictObject({ do: z.literal('hide') }),
    z.strictObject({ do: z.literal('show') }),
    // A task per keyword that only competitors rank for.
    z.strictObject({ do: z.literal('task'), rivals: Rivals.optional() }),
  ]),
})
export type KeywordGapChange = z.input<typeof KeywordGapChange>
// matched: keywords of the selection. changed: saved, hidden, shown again or now a task.
// known: they already were. The rest found no comparison that is recent enough.
export const GapChanged = z.strictObject({
  workspaceId: WorkspaceId,
  matched: count,
  changed: count,
  known: count,
})
export type GapChanged = z.infer<typeof GapChanged>

// ---------------------------------------------------------------- link gaps
export const LinkGapQuery = z.strictObject({
  rivals: Rivals.optional(),
  // Only these linking domains.
  domains: z.array(WebsiteDomain).min(1).max(100).optional(),
  search: z.string().trim().min(1).max(200).optional(),
  authority: NumberRange.optional(),
  spam: NumberRange.optional(),
  minRivals: z.int().min(1).max(poolLimit).default(1),
  // open: neither remembered nor hidden. Without it everything except hidden domains.
  flag: z.enum(['open', ...LinkFlag.options]).optional(),
  ...Paging,
  sort: z.enum(['domain', 'authority', 'spam', 'links', 'rivals']).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
})
export type LinkGapQuery = z.input<typeof LinkGapQuery>
export const LinkGapAnswer = z.strictObject({
  workspaceId: WorkspaceId,
  domain: WebsiteDomain,
  compared: z.array(z.strictObject({ domain: WebsiteDomain, day: Day, whole: z.boolean() })).max(10),
  missing: z.array(WebsiteDomain).max(10),
  ...pageOf(
    z.strictObject({
      domain: WebsiteDomain,
      rivals: z.array(WebsiteDomain).min(1).max(poolLimit),
      links: count,
      // Null when the link index states neither.
      authority: z.int().min(0).max(100).nullable(),
      spam: z.int().min(0).max(100).nullable(),
      first: Day.nullable(),
      flag: LinkFlag.nullable(),
      note: z.string().nullable(),
    }),
  ),
})
