import { z } from 'zod'
import { LinkFlag, LinkNote } from '../backlinks.ts'
import { CompetitorHistoryQuery, GapKind, GapUnavailable, IntentCounts } from '../competitor-insights.ts'
import { PoolChange, PoolEntry, poolLimit, PoolSource, PoolState } from '../competitors.ts'
import { saveLimit, SaveTarget } from '../domain-insights.ts'
import { Description, Device, Intent, ListName, Phrase } from '../keyword-filters.ts'
import { MarketDomain } from '../market-domain.ts'
import { Relation } from '../rankings.ts'
import { WebsiteDomain } from '../settings.ts'
import { Day, Id, Instant, periodInput, sortBy, SearchPhrase } from './common.ts'
import { Measured } from './rankings.ts'
import { amount, Compared, count, Format, place, placeInput, search, share, text } from './market.ts'

// Rows the examples below name. tests/capabilities/competitors.ts creates them.
export const sample = {
  rival: 'radhaus.example',
  studyHost: 'radhaus.beispiel',
  study: 'b6f0b185-c455-46a9-98ad-3d5ab865c420',
  activeStudy: 'b5fb444b-368c-442d-ad3f-1437337d1822',
  suggested: 'velo-laden.example',
  removable: 'alter-laden.example',
  gap: 'rasen mähen',
  linkGap: 'magazin.example',
} as const

const position = z.int().min(1)
const rank = position.nullable()
const label = PoolChange.shape.label
const rivals = z
  .array(MarketDomain)
  .min(1)
  .max(poolLimit)
  .optional()
  .describe('Only these competitors instead of all confirmed ones.')

// ---------------------------------------------------------------- the pool
export const PoolInput = z.strictObject({
  state: PoolState.optional().describe(
    'confirmed if left out. suggested: found in search results, nobody decided yet.',
  ),
})
export const Competitor = z.strictObject({
  domain: text,
  label: text.nullable(),
  state: PoolState,
  sources: z.array(PoolSource),
  // From the newest measured search results of the watched keywords.
  evidence: z
    .strictObject({
      day: Day,
      keywords: count,
      shared: count,
      top10: count,
      // 0 to 1. Of the watched keywords the website ranks for, those the competitor ranks for too.
      overlap: share,
      // 0 to 1. Of the clicks place 1 for every watched keyword would bring.
      visibility: share,
    })
    .nullable(),
  confirmedAt: Instant.nullable(),
  updatedAt: Instant,
})
export const Pool = z.strictObject({
  // The state of these rows. The total of the page counts only them, counts all three.
  state: PoolState,
  counts: z.strictObject({ confirmed: count, suggested: count.nullable(), hidden: count }),
  // Confirmed competitors a website may have.
  limit: count,
  items: z.array(Competitor),
})
const domain = WebsiteDomain.describe('Domain of the competitor.')
export const CompetitorOnly = z.strictObject({ domain })
export const OneCompetitor = z.strictObject({ competitor: Competitor })
const expectedUpdatedAt = Instant.refine(
  (value) => PoolEntry.shape.updatedAt.safeParse(Date.parse(value)).success,
).describe('Use updatedAt from the last read to reject stale changes.')
export const RemoveCompetitor = CompetitorOnly.extend({
  expectedUpdatedAt: expectedUpdatedAt.optional(),
})
export const AddCompetitor = z.strictObject({
  expectedUpdatedAt: expectedUpdatedAt.nullable().optional(),
  domain,
  label: label.describe('Name shown in the app.'),
  state: PoolState.optional().describe('confirmed if left out.'),
})
export const ChangeCompetitor = z.strictObject({
  expectedUpdatedAt: expectedUpdatedAt.optional(),
  domain,
  label: label.describe('Name shown in the app, null removes it.'),
  state: PoolState.optional(),
})
export const ManyCompetitors = z.strictObject({
  domains: z.array(WebsiteDomain).min(1).max(poolLimit),
  state: PoolState.optional().describe('confirmed if left out.'),
})
export const SavedCompetitors = z.strictObject({ competitors: z.array(Competitor) })
export const RemovedCompetitor = z.strictObject({
  domain: text,
  // It stays as a suggestion while it still ranks for watched keywords.
  state: PoolState.nullable(),
  updatedAt: Instant.nullable(),
})

// ---------------------------------------------------------------- comparison
const comparisonPlace = {
  ...placeInput,
  device: Device.optional(),
  location: Description.optional(),
}
const chosen = {
  intent: Intent.optional().describe('Search intent from saved keyword data.'),
  search: SearchPhrase.optional().describe('Part of the keyword.'),
  list: ListName.optional().describe('Name of a keyword list.'),
  topic: Description.optional(),
}
export const CompareInput = z.strictObject({ ...comparisonPlace, ...periodInput, ...chosen })
export const Comparison = z.strictObject({
  ...place,
  // Watched keywords of the choice, and how many of them have a result list.
  sample: count,
  compared: count,
  measuredDay: Day.nullable(),
  domains: z.array(
    z.strictObject({
      domain: text,
      label: text.nullable(),
      own: z.boolean(),
      // From the own rank tracking.
      measured: z
        .strictObject({
          keywords: count,
          top3: count,
          top10: count,
          // Keywords that came into or left the first ten in the period.
          entered: count,
          left: count,
        })
        .nullable(),
      // From saved market data about the whole domain.
      estimated: z
        .strictObject({
          day: Day.nullable(),
          traffic: amount.nullable(),
          change: z.number().nullable().describe('Share of the traffic gained since the first month.'),
          keywords: count.nullable(),
          paidTraffic: amount.nullable(),
          valueUsd: amount.nullable(),
          authority: count.nullable(),
          linkingDomains: count.nullable(),
          links: count.nullable(),
        })
        .nullable(),
    }),
  ),
})
const group = z.enum(['topic', 'list', 'term'])
export const TopicsInput = z.strictObject({
  ...comparisonPlace,
  groupBy: group
    .optional()
    .describe('term: words the keywords share. The first one with groups if left out.'),
  ...periodInput,
  intent: chosen.intent,
})
export const Topics = z.strictObject({
  groupBy: group,
  items: z.array(
    z.strictObject({
      name: text.nullable(),
      keywords: count,
      // Keywords among the first ten per domain.
      top10: z.record(text, count),
      // Searches for keywords a competitor has among the first ten and the website has not.
      gapVolume: count.nullable(),
    }),
  ),
})
export const RankedKeywordsInput = z.strictObject({
  ...comparisonPlace,
  ...periodInput,
  ...chosen,
  relation: z
    .enum([...Relation.options, 'shared'])
    .optional()
    .describe('ahead or behind: both rank. onlyThem: only a competitor. onlyUs: only the website.'),
  gap: z
    .enum(['behind', 'ahead'])
    .optional()
    .describe('Largest deficit or largest lead first. By volume if left out.'),
})
export const RankedKeywords = z.strictObject({
  relations: z.strictObject({ ahead: count, behind: count, onlyThem: count, onlyUs: count }),
  items: z.array(
    z.strictObject({
      id: Id,
      phrase: text,
      volume: count.nullable(),
      volumeMeasured: Measured.optional(),
      relation: Relation.nullable(),
      // Places behind the best competitor, below 0 ahead of it.
      gap: z.int().nullable(),
      position: rank,
      // Per competitor. Null: not among the measured results.
      rivals: z.record(text, rank),
    }),
  ),
})
export const HistoryInput = z.strictObject({
  ...comparisonPlace,
  ...periodInput,
  metric: CompetitorHistoryQuery.shape.metric
    .unwrap()
    .optional()
    .describe('traffic if left out. domains: linking domains.'),
})
export const History = z.strictObject({
  ...place,
  metric: CompetitorHistoryQuery.shape.metric.unwrap(),
  months: z.array(Day),
  lines: z.array(z.strictObject({ domain: text, own: z.boolean(), values: z.array(amount.nullable()) })),
})
export const DuelInput = z.strictObject({
  ...comparisonPlace,
  domain,
  against: WebsiteDomain.optional().describe('The website itself if left out.'),
  ...periodInput,
  ...chosen,
})
export const Duel = z.strictObject({
  a: text,
  b: text,
  // Keywords for which the lead changed in the period.
  changes: count,
  // before: the last measurement before the change, when the other side led.
  recent: z.array(
    z.strictObject({
      ...{ phrase: text, day: Day, a: rank, b: rank, leader: z.enum(['a', 'b']) },
      before: z.strictObject({ day: Day, a: rank, b: rank }),
    }),
  ),
  // The strongest pages of b.
  pages: z.array(
    z.strictObject({
      url: text,
      keywords: count,
      top10: count,
      best: position,
      volume: count.nullable(),
    }),
  ),
  items: z.array(
    z.strictObject({
      ...{ phrase: text, volume: count.nullable(), volumeMeasured: Measured.optional() },
      ...{ a: rank, b: rank },
    }),
  ),
})

// ---------------------------------------------------------------- gaps
const range = (help: string) => z.number().min(0).optional().describe(help)
export const gapSorts = {
  keywords: ['volume', 'phrase', 'traffic', 'difficulty', 'rivals', 'position'],
  links: ['authority', 'domain', 'spam', 'links', 'rivals'],
} as const
const sort = sortBy(
  'volume',
  'phrase',
  'traffic',
  'difficulty',
  'rivals',
  'position',
  'authority',
  'domain',
  'spam',
  'links',
)
  .optional()
  .describe(
    `Keywords: ${gapSorts.keywords.join(', ')}. Links: ${gapSorts.links.join(', ')}. The most competitors first if left out.`,
  )
const minRivals = z
  .int()
  .min(1)
  .max(poolLimit)
  .optional()
  .describe('Only rows at least this many competitors have.')
export const keywordGapFields = {
  kind: GapKind.optional().describe(
    'missing (default): only competitors rank. shared: both rank. weaker: they lead. stronger: the website leads. exclusive: only the website ranks. Requires complete competitor lists and ignores minRivals.',
  ),
  rivals,
  search: search.describe('Part of the keyword or domain.'),
  volumeMin: range('Searches per month.'),
  volumeMax: range('Searches per month.'),
  difficultyMin: range('0 to 100.'),
  difficultyMax: range('0 to 100.'),
  intents: z.array(Intent).min(1).max(4).optional(),
  minRivals,
  hidden: z.boolean().optional().describe('Rows somebody has hidden instead of the others.'),
}
export const KeywordGapsInput = z.strictObject({ ...comparisonPlace, ...keywordGapFields, sort })
const compared = {
  domain: text,
  compared: z.array(Compared),
  // Competitors without saved data for this comparison.
  unknown: z.array(text),
}
export const KeywordGaps = z.strictObject({
  ...compared,
  ...place,
  unavailable: GapUnavailable.nullable(),
  intentCounts: IntentCounts.nullable().describe('All matches by intent before paging.'),
  note: text,
  items: z.array(
    z.strictObject({
      phrase: text,
      volume: count.nullable(),
      volumeMeasured: Measured.optional(),
      difficulty: amount.nullable(),
      intent: Intent.nullable(),
      // Estimated visits of the competitors together. Null: their lists name none.
      traffic: amount.nullable(),
      own: rank,
      rivals: z.array(z.strictObject({ domain: text, position, url: text.nullable() })),
    }),
  ),
})
export const LinkGapsInput = z.strictObject({
  rivals,
  search: search.describe('Part of the keyword or domain.'),
  authorityMin: range('0 to 100.'),
  spamMax: range('0 to 100. Domains without a value drop out.'),
  minRivals,
  flag: z
    .enum(['open', ...LinkFlag.options])
    .optional()
    .describe('open: nobody decided yet.'),
  sort,
})
export const LinkGaps = z.strictObject({
  ...compared,
  items: z.array(
    z.strictObject({
      domain: text,
      rivals: z.array(text),
      links: count,
      authority: count.nullable(),
      spam: count.nullable(),
      first: Day.nullable(),
      flag: LinkFlag.nullable(),
      note: text.nullable(),
    }),
  ),
})
export const SaveKeywordGaps = z.strictObject({
  change: z
    .enum(['save', 'task', 'hide', 'show'])
    .describe(
      'save: into the keywords. task: one task for the action center. hide and show: this list.',
    ),
  ...comparisonPlace,
  phrases: z.array(Phrase).min(1).max(saveLimit).optional(),
  filter: z.strictObject(keywordGapFields).optional().describe('Every match instead of phrases.'),
  except: z.array(Phrase).max(saveLimit).optional().describe('Only with filter.'),
  list: SaveTarget.list.describe('Only with save.'),
  tags: SaveTarget.tags,
  rivals: rivals.describe('Only with task: the competitors it names.'),
})
export const SavedGaps = z.strictObject({
  matched: count,
  changed: count,
  // Already there or already in this state.
  known: count,
})
// A task made of link gaps becomes another way to change them here.
export const SaveLinkGaps = z.strictObject({
  domains: z.array(WebsiteDomain).min(1).max(500).describe('Linking domains.'),
  flag: z
    .enum([...LinkFlag.options, 'none'])
    .optional()
    .describe('none takes the mark away.'),
  note: LinkNote.nullable().optional(),
})
export const FlaggedLinks = z.strictObject({ changed: count })

const savedFiles = ['market', 'history', 'keyword_gaps', 'link_gaps'] as const
// From the own rank tracking.
export const trackedFiles = ['topics', 'keywords', 'duel'] as const
export const competitorFiles = [...savedFiles, ...trackedFiles, 'study'] as const
export const CompetitorExportInput = z.strictObject({
  type: z.enum(competitorFiles),
  id: Id.optional().describe('Run ID, required for study only.'),
  format: Format,
  ...comparisonPlace,
  ...periodInput,
  metric: HistoryInput.shape.metric,
  ...keywordGapFields,
  authorityMin: LinkGapsInput.shape.authorityMin,
  spamMax: LinkGapsInput.shape.spamMax,
  flag: LinkGapsInput.shape.flag,
  groupBy: TopicsInput.shape.groupBy,
  sort,
  intent: chosen.intent,
  list: chosen.list,
  topic: chosen.topic,
  relation: RankedKeywordsInput.shape.relation,
  gap: RankedKeywordsInput.shape.gap,
  domain: domain.optional().describe('Only for duel, required there.'),
  against: DuelInput.shape.against,
})
