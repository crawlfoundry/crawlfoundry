import { z } from 'zod'
import { DecimalAmount } from '../order-money.ts'
import {
  DomainPageQuery,
  domainKeywordSorts,
  DomainRankings,
  KeywordState,
  saveLimit,
  SavedKeywords as Saved,
  SaveTarget,
} from '../domain-insights.ts'
import { DomainValues } from '../data-suppliers.ts'
import { domainLimit, ModuleReason, ModuleState, type TrendFigure } from '../domain-profile.ts'
import { Intent, Phrase } from '../keyword-filters.ts'
import { MarketDomain } from '../market-domain.ts'
import { Preferences } from '../settings.ts'
import { SerpType } from '../rankings.ts'
import { Day, describedBy, Id, Instant, Interval, periodInput, sortBy } from './common.ts'
import {
  amount,
  betweenLists,
  Basis,
  count,
  domainInput,
  Format,
  Part,
  place,
  placeInput,
  Proof,
  search,
  share,
  Stand,
  text,
} from './market.ts'

// Rows the examples below name. tests/capabilities/domains.ts creates them.
export const sample = {
  domain: 'garten.example',
  phrase: 'gartenmöbel kaufen',
  page: 'https://garten.example/moebel/',
  day: 30,
  // Saved lists by the ID of the document that began them.
  snapshot: 'a0000000-0000-4000-8000-000000000101',
  removable: 'a0000000-0000-4000-8000-000000000102',
  trashed: 'a0000000-0000-4000-8000-000000000103',
} as const

const scope = { ...domainInput, ...placeInput }
const head = { domain: text, ...place }
const position = z.int().min(1)
const Money = z.strictObject({ minor: z.int().min(0), currency: text }).nullable()
const range = (label: string) => z.number().min(0).optional().describe(label)

// Names of the figures. valueUsd: what the visits would cost as ads.
export const figureNames = {
  traffic: 'traffic',
  keywords: 'keywords',
  value: 'valueUsd',
  authority: 'authority',
  domains: 'linkingDomains',
  links: 'links',
} as const
const Figure = z.strictObject({
  name: z.enum(Object.values(figureNames)),
  value: amount.nullable(),
  // Difference between the days from and to, which may lie before the period.
  change: z.number().nullable(),
  from: Day.nullable(),
  to: Day.nullable(),
})
const Bands = z
  .strictObject({ top3: amount, top10: amount, top20: amount, top50: amount, top100: amount })
  .nullable()
  .describe('Positions 1-3, 4-10, 11-20, 21-50 and 51-100.')
const Moves = DomainRankings.shape.movements
const Intents = z.array(z.strictObject({ intent: Intent, keywords: count, share }))

export const DomainOnly = z.strictObject(scope)
// What the second supplier of SEO data brought about a domain in one country. Its estimates follow
// its own way of counting and never add up with those of the other views.
export const SecondDomainInput = z.strictObject({ ...domainInput, market: Preferences.shape.market })
const estimates = z.strictObject({ keywords: count, traffic: count })
export const SecondDomain = z.strictObject({
  domain: text,
  market: text,
  totals: z
    .strictObject({ measuredAt: Instant, organic: estimates, paid: estimates.nullable() })
    .nullable(),
  // total: all that are saved, rows: the first ones. skipped: rows the supplier sent that were left
  // out, unreadable or repeated.
  keywords: z
    .strictObject({
      ...{ measuredAt: Instant, total: count, skipped: count },
      rows: z.array(
        z.strictObject({
          keyword: text,
          position: count,
          previousPosition: count.nullable(),
          // The supplier knew no earlier position. Null: it did not say.
          newlyRanked: z.boolean().nullable(),
          url: text.nullable(),
          volume: count.nullable(),
          // 0 to 100 on the scale of this supplier.
          difficulty: count.nullable(),
          // Estimated visits a month.
          traffic: count.nullable(),
          cpc: DomainValues.keywords.element.shape.cpc,
        }),
      ),
    })
    .nullable(),
  rivals: z
    .strictObject({
      ...{ measuredAt: Instant, total: count, skipped: count },
      rows: z.array(z.strictObject({ domain: text, commonKeywords: count, traffic: count.nullable() })),
    })
    .nullable(),
  history: z
    .strictObject({
      ...{ measuredAt: Instant, skipped: count },
      months: z.array(
        z.strictObject({
          ...{ month: Day, keywords: count.nullable(), traffic: count.nullable() },
          // Why a month has no figures.
          missing: z.literal('unavailable').nullable(),
        }),
      ),
    })
    .nullable(),
})
export const DomainPeriod = z.strictObject({ ...scope, ...periodInput })

// ---------------------------------------------------------------- which domains
export const DomainsInput = z.strictObject({ search: search.describe('Part of the domain name.') })
export const DomainItems = z.strictObject({
  items: z.array(
    z.strictObject({
      domain: text,
      own: z.boolean(),
      day: Day,
      // Country and language of the saved keywords, such as de-de.
      markets: z.array(text),
      parts: z.array(Part),
    }),
  ),
})
export const CompareDomainsInput = z.strictObject({
  domains: z.array(MarketDomain).min(1).max(domainLimit).describe('Domains to compare.'),
  ...placeInput,
})
export const RecentInput = z.strictObject(placeInput)
const Suggestion = z.strictObject({
  domain: text,
  day: Day.nullable(),
  parts: z.array(z.strictObject({ part: Part, day: Day, fresh: z.boolean() })),
  visits: amount.nullable(),
  trend: z.array(amount).max(12),
})
export const DomainSuggestions = z.strictObject({ items: z.array(Suggestion).max(domainLimit) })
export const RecentDomains = z.strictObject({
  items: z.array(Suggestion.extend({ opened: Instant })).max(domainLimit),
})
export const ComparedDomains = z.strictObject({
  ...place,
  median: z.strictObject({ traffic: amount.nullable(), keywords: amount.nullable() }),
  // The most traffic first.
  items: z.array(
    z.strictObject({
      domain: text,
      own: z.boolean(),
      day: Day.nullable(),
      traffic: amount.nullable(),
      keywords: count.nullable(),
      valueUsd: amount.nullable(),
      authority: count.nullable(),
      linkingDomains: count.nullable(),
      links: count.nullable(),
    }),
  ),
  // Without any saved data.
  unknown: z.array(text),
})

// ---------------------------------------------------------------- one domain
const PartState = z.enum([...ModuleState.options, 'not_shared'])
export const DomainSummary = z.strictObject({
  ...head,
  eurPerUsd: DecimalAmount.optional(),
  own: z.boolean(),
  figures: z.array(Figure),
  movements: Moves,
  // Positions 4 to 20 that promise the most additional visits. null without a keyword list.
  chances: z
    .strictObject({
      keywords: count,
      gain: amount,
      top: z.array(z.strictObject({ phrase: text, position, gain: amount })),
    })
    .nullable(),
  parts: z.array(z.strictObject({ part: Part, state: PartState, day: Day.nullable() })),
})
export const DomainStatus = z.strictObject({
  ...head,
  parts: z.array(
    z.strictObject({
      part: Part,
      rival: text.nullable(),
      state: PartState,
      day: Day.nullable(),
      // Whether a new fetch would find something newer.
      fresh: z.boolean(),
      partial: z.boolean().nullable(),
      rows: count.nullable(),
      total: count.nullable(),
      reason: ModuleReason.nullable(),
      runId: Id.nullable(),
    }),
  ),
})
export const DomainOverview = z.strictObject({
  ...head,
  parts: Basis,
  figures: z.array(Figure),
  bands: Bands,
  movements: Moves,
  intents: Intents,
  keywords: z.array(
    z.strictObject({
      phrase: text,
      position,
      change: z.int().nullable(),
      volume: count.nullable(),
      traffic: amount.nullable(),
    }),
  ),
  pages: z.array(z.strictObject({ url: text, keywords: count.nullable(), traffic: amount.nullable() })),
  rivals: z.array(
    z.strictObject({ domain: text, shared: count.nullable(), traffic: amount.nullable() }),
  ),
  note: text.nullable(),
})
export const OpportunitiesInput = z.strictObject({
  ...scope,
  zone: z.enum(['strike', 'page2']).optional().describe('strike: positions 4-10, page2: 11-20.'),
  volumeMin: count.optional(),
  withoutBrand: z.boolean().optional(),
})
export const Opportunities = z.strictObject({
  ...head,
  zones: z.array(
    z.strictObject({
      zone: z.enum(['top', 'strike', 'page2', 'far']),
      keywords: count,
      traffic: amount,
      gain: amount,
    }),
  ),
  // Visits that elements above the organic results probably take away.
  risk: z.strictObject({
    keywords: count,
    traffic: amount,
    lost: amount,
    share: share.nullable(),
    types: z.array(z.strictObject({ type: SerpType, keywords: count, lost: amount })),
  }),
  brand: z.strictObject({ keywords: count, share: share.nullable() }),
  authorityGap: z.int().nullable(),
  // The largest gain in monthly visits first.
  items: z.array(
    z.strictObject({
      phrase: text,
      position,
      url: text.nullable(),
      volume: count.nullable(),
      difficulty: amount.nullable(),
      intent: Intent.nullable(),
      traffic: amount.nullable(),
      gain: z.number(),
      authorityGap: z.int().nullable(),
    }),
  ),
})
// Keywords from min to max, both included. The last one is open.
const Bucket = z.array(z.strictObject({ min: count, max: count.nullable(), keywords: count }))
export const Rankings = z.strictObject({
  ...head,
  parts: Basis,
  bands: z.strictObject({ keywords: Bands, volume: Bands, traffic: Bands }),
  movements: Moves,
  difficulty: Bucket,
  volume: Bucket,
  intents: Intents,
  serp: z.array(z.strictObject({ type: SerpType, keywords: count, traffic: amount, share })),
  // Share of the traffic on the strongest page, the three and the ten strongest pages.
  concentration: z.strictObject({ top1: share, top3: share, top10: share }).nullable(),
  // The pages that moved the most.
  pages: z.array(
    z.strictObject({
      url: text,
      traffic: amount.nullable(),
      up: count.nullable(),
      down: count.nullable(),
    }),
  ),
})
const Standing = z.strictObject({
  own: amount.nullable(),
  median: amount.nullable(),
  rank: position.nullable(),
  of: count,
})
export const Market = z.strictObject({
  ...head,
  parts: Basis,
  source: z
    .enum(['pool', 'suggested', 'none'])
    .describe('pool: confirmed competitors, suggested: the strongest organic ones.'),
  field: z.array(
    z.strictObject({
      domain: text,
      self: z.boolean(),
      keywords: count.nullable(),
      traffic: amount.nullable(),
      authority: count.nullable(),
      linkingDomains: count.nullable(),
    }),
  ),
  standing: z.strictObject({
    keywords: Standing,
    traffic: Standing,
    authority: Standing,
    linkingDomains: Standing,
  }),
  // Keywords a competitor ranks for and the domain does not.
  gaps: z.array(z.strictObject({ domain: text, keywords: count, day: Day })),
})
export const HistoryInput = z.strictObject({
  ...scope,
  ...periodInput,
  interval: z.enum(['month', 'day']).optional().describe('day: only links, up to 400 days.'),
})
export const History = z.strictObject({
  ...head,
  parts: Basis,
  search: z.array(
    z.strictObject({
      month: Day,
      traffic: amount.nullable(),
      keywords: count.nullable(),
      valueUsd: amount.nullable(),
      top3: share.nullable(),
      top10: share.nullable(),
      gained: count.nullable(),
      lost: count.nullable(),
      paidTraffic: amount.nullable(),
    }),
  ),
  links: z.array(
    z.strictObject({
      day: Day,
      linkingDomains: count.nullable(),
      links: count,
      authority: count.nullable(),
    }),
  ),
  moves: z.strictObject({ unit: z.enum(['domains', 'links']), gained: count, lost: count }).nullable(),
  yearOverYear: z.array(
    z.strictObject({ month: Day, now: amount.nullable(), before: amount.nullable() }),
  ),
})

// ---------------------------------------------------------------- series, saved lists, changes
export const trendMetrics = {
  traffic: 'traffic',
  keywords: 'keywords',
  valueUsd: 'trafficValue',
  top3: 'top3',
  top10: 'top10',
  paidTraffic: 'paidTraffic',
  paidKeywords: 'paidKeywords',
  authority: 'authority',
  linkingDomains: 'domains',
  links: 'backlinks',
  newDomains: 'newDomains',
  lostDomains: 'lostDomains',
  newLinks: 'newLinks',
  lostLinks: 'lostLinks',
} as const satisfies Record<string, TrendFigure>
export type TrendMetric = keyof typeof trendMetrics
const Metric = z.enum(Object.keys(trendMetrics) as [TrendMetric, ...TrendMetric[]])
export const TrendsInput = z.strictObject({
  ...scope,
  metrics: z.array(Metric).min(1).max(6).optional().describe('traffic and keywords if left out.'),
  ...periodInput,
  interval: Interval.optional().describe('day: up to 100 days. Fits the period if left out.'),
})
export const Trends = z.strictObject({
  ...head,
  eurPerUsd: DecimalAmount.optional(),
  interval: Interval,
  trends: z.array(
    z.strictObject({
      metric: Metric,
      first: z.strictObject({ day: Day, value: z.number() }).nullable(),
      last: z.strictObject({ day: Day, value: z.number() }).nullable(),
      high: z.number().nullable(),
      low: z.number().nullable(),
      // Difference and share of the first value.
      change: z.strictObject({ by: z.number(), ratio: z.number().nullable() }).nullable(),
      points: z.array(z.strictObject({ day: Day, value: z.number() })),
    }),
  ),
})
export const Timeline = z.strictObject({
  domain: text,
  items: z.array(
    z.strictObject({
      day: Day,
      part: Part,
      // Country and language, or global for links.
      market: text,
      rival: text.nullable(),
      target: text.nullable(),
      rows: count,
      total: count.nullable(),
      partial: z.boolean(),
      // Fetched by this website or by another one of the same customer.
      own: z.boolean(),
      // The rows are gone, the figures stay.
      compacted: z.boolean(),
    }),
  ),
})
export const SnapshotsInput = z.strictObject({
  domain: MarketDomain.optional().describe('Only the lists of this domain.'),
})
export const Snapshot = z.strictObject({
  id: text,
  domain: text,
  parts: z.array(Part),
  market: text,
  rival: text.nullable(),
  target: text.nullable(),
  day: Day,
  rows: count,
  fetchedAt: Instant,
})
export const Snapshots = z.strictObject({ items: z.array(Snapshot) })
export const SnapshotInput = z.strictObject({
  id: z.string().min(1).max(100).describe('From the list of saved lists.'),
})
export const SnapshotRows = z.strictObject({
  snapshot: Snapshot,
  // values as they were delivered.
  items: z.array(z.strictObject({ n: position, part: Part, values: z.record(text, z.unknown()) })),
})
const ChangeState = z.enum(['new', 'lost', 'up', 'down'])
export const ChangesInput = z.strictObject({
  ...scope,
  ...betweenLists,
  state: ChangeState.optional(),
})
export const Changes = z.strictObject({
  ...head,
  earlier: Stand.nullable(),
  later: Stand.nullable(),
  proof: Proof,
  counts: z.strictObject({ new: count.nullable(), lost: count.nullable(), up: count, down: count }),
  // The largest change in traffic first.
  items: z.array(
    z.strictObject({
      phrase: text,
      state: ChangeState,
      before: position.nullable(),
      after: position.nullable(),
      url: text.nullable(),
      volume: count.nullable(),
      trafficChange: z.number(),
    }),
  ),
})

// ---------------------------------------------------------------- keywords
export const keywordFields = {
  kind: z
    .enum(['organic', 'paid', 'gap'])
    .optional()
    .describe('paid: keywords with an ad, gap: keywords only competitors rank for.'),
  state: KeywordState.optional().describe('Only organic. current if left out.'),
  rival: MarketDomain.optional().describe('Only with kind gap: this competitor instead of all.'),
  search: search.describe('Part of the keyword.'),
  positionMin: range('Best position.'),
  positionMax: range('Worst position, 10 for the first page.'),
  volumeMin: range('Searches per month.'),
  volumeMax: range('Searches per month.'),
  trafficMin: range('Estimated visits per month.'),
  difficultyMin: range('0 to 100.'),
  difficultyMax: range('0 to 100.'),
  intents: z.array(Intent).min(1).max(4).optional(),
  serpTypes: z
    .array(describedBy(SerpType, 'serp_get', 'type'))
    .min(1)
    .max(20)
    .optional()
    .describe('Any of these on the result page.'),
  page: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .optional()
    .describe('Address or path, or a folder that ends with a slash.'),
  withoutBrand: z.boolean().optional(),
}
export const DomainKeywordsInput = z.strictObject({
  ...scope,
  ...keywordFields,
  sort: sortBy('traffic', ...domainKeywordSorts.filter((name) => name !== 'traffic'))
    .optional()
    .describe('-traffic if left out.'),
})
export const DomainKeyword = z.strictObject({
  phrase: text,
  position,
  move: z.enum(['new', 'up', 'down', 'same']).nullable(),
  // Places gained, or lost below 0.
  change: z.int().nullable(),
  url: text.nullable(),
  volume: count.nullable(),
  traffic: amount.nullable(),
  difficulty: amount.nullable(),
  intent: Intent.nullable(),
  cpc: Money,
  serpTypes: z.array(SerpType),
  rival: text.nullable(),
})
export const DomainKeywords = z.strictObject({
  ...head,
  // The list behind the rows and the one before it.
  list: Stand.nullable(),
  earlier: Stand.nullable(),
  proof: Proof,
  note: text,
  items: z.array(DomainKeyword),
})
export const PageKeywordsInput = z.strictObject({
  ...scope,
  url: z.string().trim().min(1).max(2000).describe('Address of the page, or its path.'),
})
export const KeywordCourseInput = z.strictObject({
  ...scope,
  phrase: z.string().trim().min(1).max(200),
  ...periodInput,
})
export const KeywordCourse = z.strictObject({
  ...head,
  phrase: text,
  points: z.array(
    z.strictObject({
      day: Day,
      state: z.enum(['found', 'not_found', 'unknown']),
      position: position.nullable(),
      url: text.nullable(),
      traffic: amount.nullable(),
    }),
  ),
})

// ---------------------------------------------------------------- pages and rivals
export const listSorts = {
  pages: DomainPageQuery.shape.sort.unwrap().options,
  rivals: ['shared', 'domain', 'averagePosition', 'keywords', 'traffic'],
} as const
const sort = sortBy(
  'traffic',
  ...[...new Set([...listSorts.pages, ...listSorts.rivals])].filter((name) => name !== 'traffic'),
)
  .optional()
  .describe(
    `Pages: ${listSorts.pages.join(', ')}, -traffic if left out. Rivals: ${listSorts.rivals.join(', ')}, -shared if left out.`,
  )
export const PagesInput = z.strictObject({
  ...scope,
  search: search.describe('Part of the address.'),
  path: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .optional()
    .describe('One page, or a folder that ends with a slash.'),
  moved: z.enum(['up', 'down']).optional().describe('Only pages with keywords that rose or fell.'),
  sort,
})
export const Pages = z.strictObject({
  ...head,
  note: text,
  items: z.array(
    z.strictObject({
      url: text,
      keywords: count.nullable(),
      top10: count.nullable(),
      traffic: amount.nullable(),
      valueUsd: amount.nullable(),
      up: count.nullable(),
      down: count.nullable(),
      links: count.nullable(),
    }),
  ),
})
export const RivalsInput = z.strictObject({
  ...scope,
  sort,
})
export const Rivals = z.strictObject({
  ...head,
  items: z.array(
    z.strictObject({
      domain: text,
      shared: count.nullable(),
      averagePosition: amount.nullable(),
      keywords: count.nullable(),
      traffic: amount.nullable(),
    }),
  ),
})

// ---------------------------------------------------------------- saving and files
export const SaveKeywordsInput = z.strictObject({
  ...scope,
  phrases: z.array(Phrase).min(1).max(saveLimit).optional(),
  filter: z
    .strictObject(keywordFields)
    .optional()
    .describe('Every match instead of phrases. Up to 5000 keywords.'),
  except: z.array(Phrase).max(saveLimit).optional().describe('Only with filter.'),
  list: SaveTarget.list,
  tags: SaveTarget.tags,
})
export const SavedKeywords = Saved.omit({ workspaceId: true })
export const domainFiles = [
  'keywords',
  'opportunities',
  'pages',
  'rivals',
  'history',
  'changes',
] as const
export const DomainExportInput = z.strictObject({
  type: z.enum(domainFiles),
  format: Format,
  ...scope,
  ...betweenLists,
  ...keywordFields,
  zone: OpportunitiesInput.shape.zone,
  path: PagesInput.shape.path,
  moved: PagesInput.shape.moved,
})
