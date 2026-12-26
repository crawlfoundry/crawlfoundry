import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import { Day, Window } from './analytics.ts'
import { MarketDomain } from './market-domain.ts'
import { MarketKey } from './domain-profile.ts'
import { chances, type Ranked, type Zone } from './domain-view.ts'
import { Intent, ListName, Market, Phrase, TagName, tagLimit } from './keywords.ts'
import {
  amount,
  answered,
  count,
  coverage,
  DomainScope,
  intentShare,
  NumberRange,
  pageOf,
  Paging,
  PeriodScope,
  share,
} from './market-insights.ts'
import { SerpType } from './rankings.ts'
import { WebsiteDomain } from './settings.ts'

// The views of one domain as short answers (docs/domain-profile.md). They read what the
// overview in the browser reads and use the same calculations (domain-view.ts).

export const KeywordRow = z.strictObject({
  phrase: z.string().min(1).max(200),
  position: z.int().positive(),
  // Null when the path may not be shown. The host is always known.
  url: z.string().max(2100).nullable(),
  host: z.string().max(253),
  volume: count.nullable(),
  traffic: amount.nullable(),
  difficulty: z.number().min(0).max(100).nullable(),
  intent: Intent.nullable(),
  cpcMinor: count.nullable(),
  currency: z.string().length(3).nullable(),
  // Places gained (above 0) or lost since the check before, null when nobody stated them.
  change: z
    .strictObject({ state: z.enum(['new', 'up', 'down', 'same']), by: z.int().nullable() })
    .nullable(),
  serpTypes: z.array(SerpType),
  branded: z.boolean(),
})
export type KeywordRow = z.infer<typeof KeywordRow>
export const keywordRow = (row: Ranked): KeywordRow => ({
  phrase: row.phrase,
  position: row.position,
  url: row.url,
  host: row.host,
  volume: row.volume,
  traffic: row.traffic,
  difficulty: row.difficulty,
  intent: row.intent,
  cpcMinor: row.cpcMinor,
  currency: row.currency,
  change: row.change,
  serpTypes: row.serpTypes,
  branded: row.branded,
})
const PageRow = z.strictObject({
  url: z.string().max(2100),
  path: z.string().max(2100),
  keywords: count.nullable(),
  top10: count.nullable(),
  traffic: amount.nullable(),
  valueUsd: amount.nullable(),
  // Keywords that improved or are new, and keywords that fell or are lost.
  up: count.nullable(),
  down: count.nullable(),
  links: count.nullable(),
})
const RivalRow = z.strictObject({
  domain: WebsiteDomain,
  shared: count.nullable(),
  averagePosition: amount.nullable(),
  keywords: count.nullable(),
  traffic: amount.nullable(),
})
const Bands = z.array(amount).length(5).nullable()
const Moves = z
  .strictObject({
    new: count.nullable(),
    up: count.nullable(),
    same: count.nullable(),
    down: count.nullable(),
    lost: count.nullable(),
  })
  .nullable()

// ---------------------------------------------------------------- list
export const DomainListQuery = z.strictObject({
  ...Paging,
  search: z.string().trim().min(1).max(200).optional(),
})
export type DomainListQuery = z.input<typeof DomainListQuery>
export const DomainList = z.strictObject({
  workspaceId: WorkspaceId,
  ...pageOf(
    z.strictObject({
      domain: WebsiteDomain,
      own: z.boolean(),
      day: Day,
      markets: z.array(MarketKey).max(50),
      parts: z.array(z.string().max(40)).max(40),
    }),
  ),
})

// ---------------------------------------------------------------- overview
export const DomainPeriodQuery = z.strictObject({ ...DomainScope, ...PeriodScope })
export type DomainPeriodQuery = z.input<typeof DomainPeriodQuery>
export const FigureKey = z.enum(['traffic', 'keywords', 'value', 'authority', 'domains', 'links'])
export const DomainOverviewAnswer = z.strictObject({
  ...answered,
  period: Window,
  ...coverage,
  figures: z.array(
    z.strictObject({
      key: FigureKey,
      value: amount.nullable(),
      change: z.number().nullable(),
      // The first and last day the change compares. The series is longer than the period
      // when it is coarse.
      from: Day.nullable(),
      to: Day.nullable(),
      grain: z.enum(['day', 'month']),
      coarse: z.boolean(),
    }),
  ),
  // Keywords on positions 1–3, 4–10, 11–20, 21–50 and 51–100.
  bands: Bands,
  movements: Moves,
  intents: z.array(intentShare),
  keywords: z.array(KeywordRow).max(10),
  pages: z.array(PageRow).max(10),
  rivals: z.array(RivalRow).max(10),
})

// ---------------------------------------------------------------- opportunities
const zones = ['top', 'strike', 'page2', 'far'] as const satisfies readonly Zone[]
export const DomainChanceQuery = z.strictObject({
  ...DomainScope,
  ...Paging,
  // strike: positions 4 to 10, page2: 11 to 20.
  zone: z.enum(['strike', 'page2']).optional(),
  minVolume: count.optional(),
  withoutBrand: z.boolean().default(false),
})
export type DomainChanceQuery = z.input<typeof DomainChanceQuery>
export const DomainChances = z.strictObject({
  ...answered,
  ...coverage,
  zones: z.array(
    z.strictObject({ zone: z.enum(zones), keywords: count, traffic: amount, gain: amount }),
  ),
  // Visits result page elements above the organic results probably take away.
  risk: z.strictObject({
    traffic: amount,
    lost: amount,
    share: share.nullable(),
    keywords: count,
    types: z.array(z.strictObject({ type: SerpType, keywords: count, lost: amount })),
  }),
  brand: z.strictObject({ keywords: count, share: share.nullable() }),
  // Average authority the result pages are ahead of the own pages, null when unknown.
  authorityGap: z.int().nullable(),
  ...pageOf(KeywordRow.extend({ gain: z.number(), authorityGap: z.int().nullable() })),
})

// ---------------------------------------------------------------- rankings
export const DomainRankings = z.strictObject({
  ...answered,
  ...coverage,
  bands: z.strictObject({ keywords: Bands, volume: Bands, traffic: Bands }),
  movements: Moves,
  difficulty: z.array(z.strictObject({ label: z.string(), keywords: count })),
  volume: z.array(z.strictObject({ label: z.string(), keywords: count })),
  intents: z.array(intentShare),
  serp: z.array(z.strictObject({ type: SerpType, keywords: count, traffic: amount, share })),
  // Share of the traffic the strongest page, the three and the ten strongest pages get.
  concentration: z.strictObject({ top1: share, top3: share, top10: share }).nullable(),
  pages: z.array(PageRow).max(10),
})
export const DomainQuery = z.strictObject(DomainScope)
export type DomainQuery = z.input<typeof DomainQuery>

// ---------------------------------------------------------------- market
const Standing = z.strictObject({
  own: amount.nullable(),
  median: amount.nullable(),
  rank: z.int().positive().nullable(),
  of: count,
})
export const DomainMarket = z.strictObject({
  ...answered,
  ...coverage,
  // pool: confirmed competitors, suggested: the strongest organic ones.
  source: z.enum(['pool', 'suggested', 'none']),
  field: z.array(
    z.strictObject({
      domain: WebsiteDomain,
      self: z.boolean(),
      keywords: count.nullable(),
      traffic: amount.nullable(),
      authority: count.nullable(),
      domains: count.nullable(),
    }),
  ),
  standing: z.strictObject({
    keywords: Standing,
    traffic: Standing,
    authority: Standing,
    domains: Standing,
  }),
  // Keywords a competitor ranks for and the domain does not, where that was compared.
  gaps: z.array(z.strictObject({ domain: WebsiteDomain, keywords: count, day: Day })),
  rivals: z.array(RivalRow).max(50),
})

// ---------------------------------------------------------------- history
export const DomainHistoryQuery = z.strictObject({
  ...DomainScope,
  ...PeriodScope,
  // Days exist for links only.
  interval: z.enum(['month', 'day']).default('month'),
})
export type DomainHistoryQuery = z.input<typeof DomainHistoryQuery>
export const DomainHistoryAnswer = z.strictObject({
  ...answered,
  period: Window,
  interval: z.enum(['month', 'day']),
  ...coverage,
  search: z
    .array(
      z.strictObject({
        day: Day,
        traffic: amount.nullable(),
        keywords: count.nullable(),
        valueUsd: amount.nullable(),
        top3: share.nullable(),
        top10: share.nullable(),
        gained: count.nullable(),
        lost: count.nullable(),
        paidTraffic: amount.nullable(),
        paidKeywords: count.nullable(),
      }),
    )
    .max(120),
  links: z
    .array(
      z.strictObject({
        day: Day,
        domains: count.nullable(),
        links: count,
        authority: count.nullable(),
      }),
    )
    .max(1000),
  // Domains when the link index states them, links otherwise.
  moves: z.strictObject({ unit: z.enum(['domains', 'links']), gained: count, lost: count }).nullable(),
  yearOverYear: z.array(
    z.strictObject({ month: Day, now: amount.nullable(), before: amount.nullable() }),
  ),
})

// ---------------------------------------------------------------- keywords
export const KeywordState = z.enum(['current', 'new', 'up', 'down', 'lost'])
export type KeywordState = z.infer<typeof KeywordState>
export const DomainKeywordFilter = z.strictObject({
  // paid: keywords with an ad of the domain, gap: keywords only competitors rank for.
  kind: z.enum(['organic', 'paid', 'gap']).default('organic'),
  // Only the organic list knows movements and lost keywords.
  state: KeywordState.default('current'),
  // With kind gap: one competitor instead of the best of all.
  rival: MarketDomain.optional(),
  search: z.string().trim().min(1).max(200).optional(),
  position: NumberRange.optional(),
  volume: NumberRange.optional(),
  traffic: NumberRange.optional(),
  difficulty: NumberRange.optional(),
  intents: z.array(Intent).min(1).max(4).optional(),
  // Any of these elements on the result page.
  serpTypes: z.array(SerpType).min(1).max(SerpType.options.length).optional(),
  // A page as path or address, or a folder that ends with a slash.
  page: z.string().trim().min(1).max(2000).optional(),
  withoutBrand: z.boolean().default(false),
})
export type DomainKeywordFilter = z.output<typeof DomainKeywordFilter>
const consistent = (q: { kind: string; state: string; rival?: string | undefined }) =>
  (q.kind === 'organic' || q.state === 'current') && (q.rival === undefined || q.kind === 'gap')
export const domainKeywordSorts = [
  'phrase',
  'position',
  'volume',
  'traffic',
  'difficulty',
  'change',
] as const
export const DomainKeywordQuery = z
  .strictObject({
    ...DomainScope,
    ...DomainKeywordFilter.shape,
    ...Paging,
    sort: z.enum(domainKeywordSorts).default('traffic'),
    direction: z.enum(['asc', 'desc']).optional(),
  })
  .refine(consistent, { path: ['state'] })
export type DomainKeywordQuery = z.input<typeof DomainKeywordQuery>

// ---------------------------------------------------------------- one keyword over time
export const DomainKeywordCourseQuery = z.strictObject({
  ...DomainScope,
  ...PeriodScope,
  phrase: z.string().trim().min(1).max(200),
})
export type DomainKeywordCourseQuery = z.input<typeof DomainKeywordCourseQuery>
export const DomainKeywordCourse = z.strictObject({
  ...answered,
  phrase: z.string().max(200),
  period: Window,
  points: z
    .array(
      z.strictObject({
        day: Day,
        position: z.int().positive().nullable(),
        // Whether a missing position is proven. An excerpt proves nothing.
        whole: z.boolean(),
        url: z.string().max(2100).nullable(),
        traffic: amount.nullable(),
      }),
    )
    .max(24),
})

// Why gained or lost entries cannot be named: nothing older is saved, or one of the two
// lists is an excerpt. A missing entry of an excerpt proves nothing.
export const CompareGap = z.enum(['no_earlier', 'earlier_partial', 'later_partial'])
export type CompareGap = z.infer<typeof CompareGap>
const Stand = z.strictObject({ day: Day, rows: count, total: count.nullable(), whole: z.boolean() })
export const DomainKeywords = z.strictObject({
  ...answered,
  day: Day.nullable(),
  // The list behind the rows. An excerpt holds the keywords with the most traffic.
  stand: Stand.nullable(),
  // The list lost keywords were on.
  earlier: Stand.nullable(),
  unknown: CompareGap.nullable(),
  ...pageOf(KeywordRow.extend({ rival: WebsiteDomain.optional() })),
})

// The brand of a domain is its name. Suppliers mark brand keywords rarely.
export function namesBrand(row: Pick<Ranked, 'phrase' | 'branded'>, domain: string) {
  const plain = (text: string) => text.toLowerCase().replace(/[\s.-]+/g, '')
  const brand = plain(domain.split('.')[0] ?? '')
  return row.branded || (brand.length >= 3 && plain(row.phrase).includes(brand))
}
export const inside = (value: number | null, range: NumberRange | undefined) =>
  !range || (value !== null && value >= (range.min ?? -Infinity) && value <= (range.max ?? Infinity))
export function onPath(url: string | null, wanted: string | undefined) {
  if (!wanted) return true
  const parsed = url === null ? null : URL.parse(url)
  const target = URL.parse(wanted, parsed?.origin)
  if (!parsed || !target || (/^https?:/i.test(wanted) && target.hostname !== parsed.hostname))
    return false
  return target.pathname.endsWith('/') && target.pathname !== '/'
    ? parsed.pathname.startsWith(target.pathname)
    : parsed.pathname === target.pathname
}
// Whether a keyword passes the filter. Its state is decided by the list it comes from.
export function keywordMatches(filter: DomainKeywordFilter, domain: string) {
  const text = filter.search?.toLowerCase()
  return (row: Ranked) =>
    (filter.state === 'current' || filter.state === 'lost' || row.change?.state === filter.state) &&
    (!text || row.phrase.toLowerCase().includes(text)) &&
    inside(row.position, filter.position) &&
    inside(row.volume, filter.volume) &&
    inside(row.traffic, filter.traffic) &&
    inside(row.difficulty, filter.difficulty) &&
    (!filter.intents || (row.intent !== null && filter.intents.includes(row.intent))) &&
    (!filter.serpTypes || filter.serpTypes.some((type) => row.serpTypes.includes(type))) &&
    onPath(row.url, filter.page) &&
    !(filter.withoutBrand && namesBrand(row, domain))
}
export function domainChances(
  rows: Ranked[],
  domain: string,
  { zone, minVolume, withoutBrand }: z.output<typeof DomainChanceQuery>,
) {
  return chances(rows).filter(
    (row) =>
      (!zone || row.zone === zone) &&
      (row.volume ?? 0) >= (minVolume ?? 0) &&
      !(withoutBrand && namesBrand(row, domain)),
  )
}

// ---------------------------------------------------------------- pages
export const DomainPageQuery = z.strictObject({
  ...DomainScope,
  ...Paging,
  // A folder that ends with a slash, or one page.
  path: z.string().trim().min(1).max(2000).optional(),
  search: z.string().trim().min(1).max(200).optional(),
  moved: z.enum(['up', 'down']).optional(),
  sort: z.enum(['traffic', 'keywords', 'top10', 'links', 'up', 'down', 'path']).default('traffic'),
  direction: z.enum(['asc', 'desc']).optional(),
})
export type DomainPageQuery = z.input<typeof DomainPageQuery>
export const DomainPages = z.strictObject({ ...answered, ...coverage, ...pageOf(PageRow) })

// ---------------------------------------------------------------- changes between two days
// Both days or none of them.
export const inOrder = ({ from, to }: { from?: string | undefined; to?: string | undefined }) =>
  from && to ? from < to : from === to
export const DomainChangeQuery = z
  .strictObject({
    ...DomainScope,
    ...Paging,
    // Neither of them: the last two lists that can be compared.
    from: Day.optional(),
    to: Day.optional(),
    state: z.enum(['new', 'lost', 'up', 'down']).optional(),
  })
  .refine(inOrder, { path: ['from'] })
export type DomainChangeQuery = z.input<typeof DomainChangeQuery>
export const DomainChanges = z.strictObject({
  ...answered,
  // The newest list on or before each day.
  earlier: Stand.nullable(),
  later: Stand.nullable(),
  // Null: gained and lost keywords are proven. up and down count on both lists either way.
  unknown: CompareGap.nullable(),
  counts: z.strictObject({ new: count.nullable(), lost: count.nullable(), up: count, down: count }),
  ...pageOf(
    z.strictObject({
      phrase: z.string().max(200),
      state: z.enum(['new', 'lost', 'up', 'down']),
      before: z.int().positive().nullable(),
      after: z.int().positive().nullable(),
      url: z.string().max(2100).nullable(),
      volume: count.nullable(),
      trafficChange: z.number(),
    }),
  ),
})
type ChangeRow = z.infer<typeof DomainChanges>['rows'][number]
// Every keyword that differs between two lists, the largest change in traffic first.
export function keywordChanges(earlier: readonly Ranked[], later: readonly Ranked[], proven: boolean) {
  const before = new Map(earlier.map((row) => [row.phrase.toLowerCase(), row]))
  const after = new Set(later.map((row) => row.phrase.toLowerCase()))
  const row = (now: Ranked | undefined, then: Ranked | undefined, state: ChangeRow['state']) => {
    const shown = (now ?? then)!
    return {
      phrase: shown.phrase,
      state,
      before: then?.position ?? null,
      after: now?.position ?? null,
      url: shown.url,
      volume: shown.volume,
      trafficChange: (now?.traffic ?? 0) - (then?.traffic ?? 0),
    }
  }
  const rows: ChangeRow[] = later.flatMap((now) => {
    const then = before.get(now.phrase.toLowerCase())
    if (!then) return proven ? [row(now, undefined, 'new')] : []
    if (then.position === now.position) return []
    return [row(now, then, now.position < then.position ? 'up' : 'down')]
  })
  if (proven)
    for (const then of earlier)
      if (!after.has(then.phrase.toLowerCase())) rows.push(row(undefined, then, 'lost'))
  return rows.sort(
    (a, b) =>
      Math.abs(b.trafficChange) - Math.abs(a.trafficChange) ||
      (b.volume ?? 0) - (a.volume ?? 0) ||
      a.phrase.localeCompare(b.phrase),
  )
}

// ---------------------------------------------------------------- saving keywords
export const SaveTarget = {
  list: ListName.optional(),
  // Also check the positions of the keywords.
  tracked: z.boolean().default(false),
  tags: z.array(TagName).max(tagLimit).optional(),
}
export const saveLimit = 500
export const DomainKeywordSave = z.strictObject({
  domain: MarketDomain,
  market: Market.optional(),
  selection: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('phrases'), phrases: z.array(Phrase).min(1).max(saveLimit) }),
    // Every match of the filter except the ones named.
    z
      .strictObject({
        kind: z.literal('filter'),
        filter: DomainKeywordFilter,
        except: z.array(Phrase).max(saveLimit).optional(),
      })
      .refine(({ filter }) => consistent(filter)),
  ]),
  ...SaveTarget,
})
export type DomainKeywordSave = z.input<typeof DomainKeywordSave>
export const SavedKeywords = z.strictObject({
  workspaceId: WorkspaceId,
  // Keywords the selection holds, and those now in the library.
  matched: count,
  saved: count,
  refused: z
    .array(
      z.strictObject({
        phrase: z.string().max(200),
        reason: z.enum(['conflict', 'limit_reached', 'invalid_request']),
      }),
    )
    .max(200),
  refusedTotal: count,
})
export type SavedKeywords = z.infer<typeof SavedKeywords>
