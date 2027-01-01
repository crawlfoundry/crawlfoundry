import { z } from 'zod'
import { AuditId, UrlId, WorkspaceId } from '../access.ts'
import { Day, Window } from '../analytics.ts'
import { CheckPlace, FactConflict, place } from '../content-gate.ts'
import { DocumentId, plainText, Profile, shortText } from '../documents.ts'
import { Rule } from '../evidence.ts'
import { Intent, Market, Phrase } from '../keyword-filters.ts'
import { SerpType } from '../rank-features-schema.ts'
import { searchTerm } from './common.ts'
export { CheckPlace, ContentGate, FactConflict } from '../content-gate.ts'
export * from './content-score.ts'

// Content of the own website for people and their agents: inventory, care list,
// checks, internal links, decisions and briefings. The agent writes the text.
// Nothing here generates one and nothing predicts a ranking.

const count = z.int().nonnegative()
const time = z.int().positive()
const text = (max: number) => z.string().max(max)
// Why a value is null, the same words as in every answer to agents.
export const ContentGap = z.strictObject({
  part: z.enum([
    'audit',
    'search',
    'links',
    'results',
    'intent',
    'volume',
    'questions',
    'facts',
    'pages',
  ]),
  reason: z.enum([
    'not_measured',
    'not_connected',
    'not_shared',
    'no_right',
    'expired',
    'not_delivered',
  ]),
})
export type ContentGap = z.infer<typeof ContentGap>

export const ContentKind = z.enum([
  'home',
  'article',
  'product',
  'category',
  'service',
  'faq',
  'guide',
  'contact',
  'about',
  'tool',
  'page',
  'error',
])
export type ContentKind = z.infer<typeof ContentKind>
export const CareAction = z.enum(['refresh', 'merge', 'redirect', 'remove', 'leave'])
export type CareAction = z.infer<typeof CareAction>
// A rule of the site audit or one of these observations.
export const CareReason = Rule.or(
  z.enum([
    'gone_but_linked',
    'missing_with_clicks',
    'shared_queries',
    'fewer_clicks',
    'lower_position',
    'seasonal',
    'long_sentences',
    'long_paragraphs',
    'no_subheadings',
    'no_internal_links',
    'nothing_found',
  ]),
)
export type CareReason = z.infer<typeof CareReason>
const reading = z.strictObject({ clicks: count, impressions: count, position: z.number().nullable() })
const page = z.strictObject({ pageId: UrlId, url: text(1100), title: text(500).nullable() })
export const PageDecision = z.strictObject({
  reason: text(500).nullable(),
  // The care list leaves the page out up to and including this day. Null has no end.
  until: Day.nullable(),
  at: time,
  by: z.enum(['person', 'connection']),
})
export const ContentPage = page.extend({
  path: text(700),
  kind: ContentKind,
  status: z.int().nullable(),
  indexable: z.boolean().nullable(),
  words: count.nullable(),
  // Internal links that point to the page and that leave it.
  incoming: count,
  outgoing: count,
  findings: z.array(Rule),
  // Null without readings of Search Console for this page. trend compares equal periods only.
  search: reading
    .extend({ previous: reading.nullable(), trend: z.enum(['up', 'down', 'same']).nullable() })
    .nullable(),
  care: z.strictObject({
    action: CareAction,
    reason: CareReason,
    // What the page lost in search beside that.
    also: z.array(CareReason),
    urgency: z.enum(['high', 'medium', 'low']).nullable(),
  }),
  decision: PageDecision.nullable(),
})
export type ContentPage = z.infer<typeof ContentPage>

// Where the figures come from. Every answer names it.
export const ContentBasis = z.strictObject({
  workspaceId: WorkspaceId,
  audit: z
    .strictObject({ auditId: AuditId, checkedAt: time, pages: count, complete: z.boolean() })
    .nullable(),
  search: z.strictObject({ period: Window, fetchedAt: time, stale: z.boolean() }).nullable(),
  missing: z.array(ContentGap),
})
export type ContentBasis = z.infer<typeof ContentBasis>

// Files take large parts, so a big website is not read again for every few rows.
const most = 5000
const paging = { limit: z.int().min(1).max(most).default(50), offset: count.max(1_000_000).default(0) }
const folder = text(600)
  .regex(/^\/(?:[^?#]*\/)?$/)
  .optional()
export const ContentPagesQuery = z.strictObject({
  kind: ContentKind.optional(),
  state: z.enum(['ok', 'findings', 'errors', 'noindex']).optional(),
  trend: z.enum(['up', 'down']).optional(),
  folder,
  search: searchTerm(200).optional(),
  sort: z
    .enum([
      'path',
      'clicks',
      '-clicks',
      'change',
      '-change',
      'findings',
      '-findings',
      'incoming',
      '-incoming',
    ])
    .default('-clicks'),
  ...paging,
})
export type ContentPagesQuery = z.input<typeof ContentPagesQuery>
export const CareQuery = z.strictObject({
  action: CareAction.exclude(['leave']).optional(),
  minClicks: count.default(0),
  folder,
  // Also pages somebody decided to leave alone.
  decided: z.boolean().default(false),
  ...paging,
})
export type CareQuery = z.input<typeof CareQuery>
export const ContentPages = ContentBasis.extend({ total: count, items: z.array(ContentPage).max(most) })
export type ContentPages = z.infer<typeof ContentPages>
// care: pages with something to do and no decision yet. losing: fewer clicks than before.
export const ContentState = ContentBasis.extend({
  care: count,
  urgent: count,
  losing: count.nullable(),
})

// One page, by the ID of a list or by its address.
export const PageRef = z.union([
  z.strictObject({ pageId: UrlId }),
  z.strictObject({ url: shortText(1100) }),
])
export type PageRef = z.infer<typeof PageRef>
export const TextCheck = z.strictObject({
  check: z.enum([
    'title',
    'description',
    'heading',
    'language',
    'alt',
    'noindex',
    'canonical',
    'sentences',
    'paragraphs',
    'subheadings',
    'keyword_in_title',
    'keyword_in_intro',
    'link_texts',
  ]),
  passed: z.boolean(),
  // What was measured, for example 24.5 words in an average sentence.
  value: z.number().nullable(),
  // The most (sentences, paragraphs) or fewest (subheadings) that passes.
  limit: z.number().nullable(),
})
export type TextCheck = z.infer<typeof TextCheck>
export const ContentPageDetail = ContentBasis.extend({
  page: ContentPage.extend({
    description: text(1000).nullable(),
    depth: count.nullable(),
    checks: z.array(TextCheck),
    // Newest first by clicks. others: further pages found for the same query.
    queries: z
      .array(
        reading.extend({ query: text(1024), previous: reading.nullable(), others: z.array(text(1100)) }),
      )
      .max(50),
    links: z.strictObject({
      from: z.array(page).max(50),
      to: z.array(page).max(50),
    }),
  }),
})
export type ContentPageDetail = z.infer<typeof ContentPageDetail>

export const OverlapsQuery = z.strictObject({ minImpressions: count.default(10), ...paging })
export type OverlapsQuery = z.input<typeof OverlapsQuery>
export const ContentOverlap = z.strictObject({
  query: text(1024),
  impressions: count,
  clicks: count,
  // Null when two pages are level. changed: another page led in the period before.
  leader: text(1100).nullable(),
  changed: z.boolean().nullable(),
  pages: z.array(reading.extend({ pageId: UrlId.nullable(), url: text(1100) })).max(50),
})
export const ContentOverlaps = ContentBasis.extend({
  total: count,
  items: z.array(ContentOverlap).max(most),
})
export type ContentOverlaps = z.infer<typeof ContentOverlaps>

// Checks. Nothing is stored, nothing is scored against rankings.
const language = z.enum(['de', 'en'])
export const contentTextLimit = 150_000
export const CheckText = z.strictObject({
  text: plainText(contentTextLimit),
  title: shortText(500).optional(),
  keyword: Phrase.optional(),
  purpose: shortText(1000).optional(),
  language: language.optional(),
})
export type CheckText = z.infer<typeof CheckText>
export const CheckAddress = z.strictObject({
  url: shortText(1100),
  keyword: Phrase.optional(),
  purpose: shortText(1000).optional(),
})
export type CheckAddress = z.infer<typeof CheckAddress>
export const RuleHint = z.strictObject({
  id: text(40),
  topic: text(100),
  statement: text(2000),
  // How well it is proven: A Google, B studies, C several practitioners, D one opinion.
  tier: z.enum(['A', 'B', 'C', 'D']).nullable(),
  check: TextCheck.shape.check,
})
export type RuleHint = z.infer<typeof RuleHint>
export const ContentCheck = z.strictObject({
  workspaceId: WorkspaceId,
  // Null for a text that was sent along.
  address: z.strictObject({ url: text(1100), title: text(500).nullable(), readAt: time }).nullable(),
  words: count,
  passed: count,
  total: count,
  checks: z.array(TextCheck),
  // Checks the text was too short or incomplete for.
  unmeasured: z.array(TextCheck.shape.check),
  // Findings of the site audit rules, only for an address.
  findings: z.array(Rule),
  // Paragraphs with a number and no link next to it.
  unproven: z.array(CheckPlace).max(50),
  conflicts: z.array(FactConflict).max(100),
  // Confirmed facts the text was compared with. Null without access to the knowledge.
  facts: count.nullable(),
  rules: z.array(RuleHint).max(12),
})
export type ContentCheck = z.infer<typeof ContentCheck>
const paragraphs = z.array(text(contentTextLimit)).max(contentTextLimit)
export const ContentComparison = ContentCheck.extend({ paragraphs })
export const PageComparison = z.strictObject({
  check: ContentCheck,
  page: ContentCheck.shape.address.unwrap().extend({ paragraphs }),
})

// Internal links. The ID names source and target, so a decision survives the next audit.
export const LinkSuggestionId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f-]{27}~[0-9a-f]{8}-[0-9a-f-]{27}$/)
  .brand<'LinkSuggestion'>()
export type LinkSuggestionId = z.infer<typeof LinkSuggestionId>
const linkReason = z.enum(['same_query', 'query_in_source', 'shared_words'])
export const LinkSuggestion = z.strictObject({
  suggestionId: LinkSuggestionId,
  source: page,
  target: page,
  anchor: text(500),
  // query: a real search query of the target page. title: its title.
  anchorFrom: z.enum(['query', 'title']),
  reason: linkReason,
  words: z.array(text(100)).max(20),
  // Impressions and position of the target page for the query.
  query: reading.extend({ query: text(1024) }).nullable(),
  state: z.enum(['open', 'done', 'rejected']),
  decision: PageDecision.omit({ until: true }).nullable(),
  // Whether the last audit saw the link of a finished suggestion.
  found: z.boolean().nullable(),
})
export type LinkSuggestion = z.infer<typeof LinkSuggestion>
export const LinkDirection = z.enum(['incoming', 'outgoing'])
export const LinksQuery = z.strictObject({
  // Without a page: the pages that gain most from another link.
  page: PageRef.optional(),
  direction: LinkDirection.default('incoming'),
  state: LinkSuggestion.shape.state.default('open'),
  ...paging,
})
export type LinksQuery = z.input<typeof LinksQuery>
export const LinkSuggestions = ContentBasis.extend({
  total: count,
  items: z.array(LinkSuggestion).max(most),
})
export type LinkSuggestions = z.infer<typeof LinkSuggestions>
export const LinksForText = z.strictObject({
  text: plainText(contentTextLimit),
  title: shortText(500).optional(),
  // The planned address. Links to it and from it are left out.
  url: shortText(1100).optional(),
})
export type LinksForText = z.infer<typeof LinksForText>
export const TextLinks = ContentBasis.extend({
  // From the text to a page, with the words of the text that can carry the link.
  outgoing: z
    .array(
      LinkSuggestion.pick({ target: true, anchor: true, query: true, words: true }).extend({
        reason: z.enum(['query_in_text', 'title_in_text']),
        place,
      }),
    )
    .max(20),
  // From a page of the website to the new text.
  incoming: z
    .array(LinkSuggestion.pick({ source: true, words: true, query: true, reason: true }))
    .max(20),
})
export type TextLinks = z.infer<typeof TextLinks>

export const ContentDecision = z.discriminatedUnion('target', [
  z.strictObject({
    target: z.literal('page'),
    ids: z.array(UrlId).min(1).max(100),
    // open takes a decision back.
    decision: z.enum(['leave', 'open']),
    reason: shortText(500).optional(),
    until: Day.optional(),
  }),
  z
    .strictObject({
      target: z.literal('link'),
      ids: z.array(LinkSuggestionId).min(1).max(100),
      decision: z.enum(['done', 'rejected', 'open']),
      // Needed to turn a suggestion down.
      reason: shortText(500).optional(),
    })
    .refine(({ decision, reason }) => decision !== 'rejected' || reason !== undefined, {
      path: ['reason'],
    }),
])
export type ContentDecision = z.infer<typeof ContentDecision>
export const ContentDecided = z.strictObject({
  workspaceId: WorkspaceId,
  target: z.enum(['page', 'link']),
  ids: z.array(z.string()).max(100),
  decision: z.enum(['leave', 'done', 'rejected', 'open']),
})
export type ContentDecided = z.infer<typeof ContentDecided>

// A briefing collects what is already stored. It is a dated state and never changes.
export const BriefId = z.uuid().toLowerCase().brand<'ContentBrief'>()
export type BriefId = z.infer<typeof BriefId>
export const BriefOutline = z
  .array(
    z.strictObject({
      heading: shortText(200),
      level: z
        .union([z.literal(2), z.literal(3)])
        .optional()
        .describe('2 if left out.'),
      note: shortText(300).optional(),
    }),
  )
  .max(40)
export const BriefRequest = z.strictObject({
  keyword: Phrase,
  // The page to revise, or the planned address.
  url: shortText(1100).optional(),
  market: Market.optional(),
  // What the writer should know beside the stored data.
  notes: plainText(5000).optional(),
  outline: BriefOutline.optional(),
})
export type BriefRequest = z.infer<typeof BriefRequest>
const dated = { at: time }
// Purchased readings may leave the app only where the supplier allows it.
const measured = { ...dated, source: z.string().max(40), purchased: z.boolean() }
export const ContentBriefBody = z.strictObject({
  keyword: Phrase,
  url: text(1100).nullable(),
  market: Market,
  // Null: not stored, see missing.
  intent: z.strictObject({ value: Intent, ...measured }).nullable(),
  // Searches per month. Briefings from before it say nothing about it.
  volume: z
    .strictObject({ value: count, ...measured })
    .nullable()
    .default(null),
  notes: text(5000).nullable().default(null),
  outline: BriefOutline.default([]),
  questions: z.strictObject({ items: z.array(text(300)).max(40), ...measured }).nullable(),
  related: z.array(text(300)).max(40),
  results: z
    .strictObject({
      items: z
        .array(
          z.strictObject({ position: z.int().positive(), url: text(1100), title: text(300).nullable() }),
        )
        .max(20),
      types: z.array(SerpType).max(64),
      lookupId: z.uuid().optional(),
      ...measured,
    })
    .nullable(),
  words: Profile.shape.words,
  // Confirmed company facts and rules, word for word.
  facts: z
    .array(
      z.strictObject({
        documentId: DocumentId,
        title: text(200),
        category: text(40),
        text: text(90_000),
        origin: text(240).nullable(),
        ...dated,
      }),
    )
    .max(30),
  linkTargets: z
    .array(z.strictObject({ url: text(1100), title: text(500).nullable(), anchor: text(500) }))
    .max(10),
  // Own pages that are already found for the keyword.
  overlaps: z.array(reading.extend({ url: text(1100), query: text(1024) })).max(20),
  // What the writer still has to settle.
  open: z.array(
    z.enum([
      'fetch_results',
      'fetch_metrics',
      'connect_search',
      'run_audit',
      'confirm_company',
      'review_facts',
      'choose_page',
      'answer_questions',
    ]),
  ),
  missing: z.array(ContentGap),
  // Where the parts come from.
  sources: z
    .array(
      z.strictObject({
        part: z.enum(['intent', 'volume', 'questions', 'results', 'facts', 'links', 'overlaps']),
        source: text(60),
        ...dated,
      }),
    )
    .max(20),
})
export type ContentBriefBody = z.infer<typeof ContentBriefBody>
const brief = { briefId: BriefId, workspaceId: WorkspaceId, createdAt: time }
export const ContentBrief = z.strictObject({ ...brief, body: ContentBriefBody })
export type ContentBrief = z.infer<typeof ContentBrief>
export const BriefPreview = z.strictObject({ workspaceId: WorkspaceId, body: ContentBriefBody })
export const BriefsQuery = z.strictObject({
  keyword: searchTerm(200).optional(),
  latest: z.boolean().optional(),
  ...paging,
})
export type BriefsQuery = z.input<typeof BriefsQuery>
export const ContentBriefs = z.strictObject({
  workspaceId: WorkspaceId,
  total: count,
  items: z
    .array(z.strictObject({ ...brief, keyword: Phrase, url: text(1100).nullable(), open: count }))
    .max(most),
})
export type ContentBriefs = z.infer<typeof ContentBriefs>
