import { z } from 'zod'
import { PackageId, UrlId } from '../access.ts'
import { plainText, shortText } from '../documents.ts'
import { Rule } from '../evidence.ts'
import { Description, Device, Intent, Market, Phrase } from '../keyword-filters.ts'
import { TaskCreated } from '../task-work.ts'
import { Day, Id, Instant, StoredDay, searchTerm } from './common.ts'
import {
  BriefId,
  BriefRequest,
  CareAction,
  CareReason,
  CheckPlace,
  ContentBriefBody,
  ContentKind,
  ContentPagesQuery,
  FactConflict,
  LinkDirection,
  LinkSuggestion,
  LinkSuggestionId,
  RuleHint,
  TextCheck,
  contentTextLimit,
} from './content.ts'

// Content as agents and programs see it: flat rows, times as text, details on request.
// The services behind it speak agent/content.ts.

// Rows the examples below name. tests/capabilities/content.ts creates them.
export const sample = {
  page: 'b0000000-0000-4000-8000-000000000001',
  other: 'b0000000-0000-4000-8000-000000000002',
  link: 'b0000000-0000-4000-8000-000000000001~b0000000-0000-4000-8000-000000000002',
  back: 'b0000000-0000-4000-8000-000000000002~b0000000-0000-4000-8000-000000000001',
  brief: 'b0000000-0000-4000-8000-000000000011',
  deleted: 'b0000000-0000-4000-8000-000000000012',
} as const

const text = z.string()
const number = z.number().nullable()
const total = z.int().min(0)
const address = shortText(1100)
// What the rows rest on. Nothing here is measured again by reading it.
const basis = z.strictObject({
  auditAt: Instant.nullable(),
  // Pages the audit checked, and whether it reached all of them.
  auditedPages: total.nullable(),
  auditComplete: z.boolean().nullable(),
  searchAt: Instant.nullable(),
  // The figures are older than a day or their last update failed.
  searchStale: z.boolean().nullable(),
})
export type Basis = z.infer<typeof basis>
const Decided = z.strictObject({
  reason: text.nullable(),
  until: Day.nullable(),
  at: Instant,
  by: z.enum(['person', 'connection']),
})
const row = {
  id: Id,
  url: text,
  title: text.nullable(),
  // Search Console, whole period. Null: no reading for this page.
  clicks: number,
  clicksBefore: number,
  impressions: number,
  position: number,
  // What to do with the page. leave: nothing found.
  advice: CareAction,
  // Left out: nobody decided about the page.
  decision: Decided.optional(),
  // Numbers of open tasks on this page. Null: the connection may not read tasks.
  openTasks: z.array(total).nullable(),
}
const why = {
  // The first thing to do something about.
  reason: CareReason,
  // Beside it: fewer_clicks when a fifth of the clicks is gone, lower_position from one position on.
  also: z.array(CareReason),
  urgency: z.enum(['high', 'medium', 'low']).nullable(),
}
export const PageRow = z.strictObject({
  ...row,
  kind: ContentKind,
  status: number,
  indexable: z.boolean().nullable(),
  words: number,
  linksIn: total,
  linksOut: total,
  findings: z.array(Rule),
})
export type PageRow = z.infer<typeof PageRow>
const { state, trend, kind, sort } = ContentPagesQuery.shape
const folder = ContentPagesQuery.shape.folder.describe('Only pages below this path, such as /blog/.')
export const PagesInput = z.strictObject({
  search: searchTerm(200).optional().describe('Words in address or title.'),
  kind: kind.describe('What the page is, estimated from its address and markup.'),
  state: state.describe('findings: the audit found something. errors: status 400 or higher.'),
  trend: trend.describe('Clicks against the period before.'),
  folder,
  sort: sort
    .unwrap()
    .optional()
    .describe('-clicks if left out. change: clicks won or lost. incoming: internal links.'),
})
export const Pages = z.strictObject({ basis, items: z.array(PageRow) })

export const CareInput = z.strictObject({
  advice: CareAction.exclude(['leave']).optional().describe('Only pages with this advice.'),
  minClicks: total.optional().describe('Only pages with at least this many clicks.'),
  folder,
  decided: z
    .boolean()
    .optional()
    .describe('Also pages somebody decided to leave alone. fields with decision says who and why.'),
})
// What the audit found on it is in the views pages and page.
export const CareRow = z.strictObject({ ...row, ...why })
export type CareRow = z.infer<typeof CareRow>
export const Care = z.strictObject({ basis, items: z.array(CareRow) })

const part = z.enum(['checks', 'queries', 'links'])
const include = z
  .array(part)
  .min(1)
  .max(3)
  .optional()
  .describe('Up to 50 rows of these parts. All parts with 10 rows each if left out.')
export const PageInput = z.strictObject({
  url: address.describe('Address or path of the page, such as /blog/roses.'),
  include,
})
export const PageOnly = z.strictObject({ pageId: UrlId, include })
const ref = z.strictObject({ id: Id, url: text, title: text.nullable() })
export const PageDetail = z.strictObject({
  basis,
  page: PageRow.extend({ ...why, description: text.nullable(), depth: number }),
  // Null: not asked for.
  checks: z.array(TextCheck).nullable(),
  // Queries the page is found for. others: further own pages found for the same query.
  queries: z
    .array(
      z.strictObject({
        query: text,
        clicks: total,
        clicksBefore: number,
        impressions: total,
        position: number,
        others: z.array(text),
      }),
    )
    .nullable(),
  linksFrom: z.array(ref).nullable(),
  linksTo: z.array(ref).nullable(),
})

export const OverlapsInput = z.strictObject({
  minImpressions: total.optional().describe('10 if left out.'),
})
export const OverlapRow = z.strictObject({
  query: text,
  clicks: total,
  impressions: total,
  // The page with most impressions, null when two are level. changed: another one led before.
  leader: text.nullable(),
  changed: z.boolean().nullable(),
  // How many own pages are found. pages names the five strongest.
  found: total,
  pages: z.array(z.strictObject({ url: text, clicks: total, impressions: total, position: number })),
})
export const Overlaps = z.strictObject({ basis, items: z.array(OverlapRow) })

export const CheckInput = z.strictObject({
  text: plainText(contentTextLimit).optional().describe('The text itself, best as Markdown.'),
  url: address
    .optional()
    .describe('A page of the website instead of text. It is read now, which needs the right to write.'),
  title: shortText(500).optional().describe('Title of the text.'),
  keyword: Phrase.optional().describe('Checks whether it appears in title and introduction.'),
  language: z.enum(['de', 'en']).optional(),
})
export const Checked = z.strictObject({
  page: z.strictObject({ url: text, title: text.nullable(), readAt: Instant }).nullable(),
  words: total,
  passed: total,
  checked: total,
  checks: z.array(TextCheck),
  // Checks the text was too short or incomplete for. client_rules and client_decisions: some are
  // stored and nothing here checks them. clientRules names them to compare the text with.
  unmeasured: z.array(z.enum([...TextCheck.shape.check.options, 'client_rules', 'client_decisions'])),
  clientRules: z
    .array(
      z.strictObject({
        id: Id,
        kind: z.enum(['rule', 'decision']),
        title: text,
        text,
        // The text continues in the entry.
        shortened: z.boolean(),
        // Nobody has confirmed it yet.
        confirmed: z.boolean(),
      }),
    )
    .nullable(),
  findings: z.array(Rule),
  // Paragraphs with a number and no link next to it. The first 10 are named.
  unprovenTotal: total,
  unproven: z.array(CheckPlace),
  // Places that may contradict a reviewed fact of the client. Hints to look at, no verdict.
  conflictsTotal: total,
  conflicts: z.array(
    FactConflict.extend({
      fact: z.strictObject({ documentId: Id, title: text, quote: text, updatedAt: Instant }),
    }),
  ),
  // Reviewed facts the text was compared with.
  facts: number,
  rules: z.array(RuleHint),
})

const linkFigures = { query: text.nullable(), impressions: number, position: number }
export const LinkRow = z.strictObject({
  // Send it to content_decide.
  id: LinkSuggestionId,
  from: text,
  to: text,
  anchor: text,
  // same_query: both are found for it. query_in_source: its words stand in the source.
  reason: LinkSuggestion.shape.reason,
  // A search query of the target page with its figures.
  ...linkFigures,
  state: LinkSuggestion.shape.state,
  decision: Decided.omit({ until: true }).optional(),
  // Only for a finished suggestion: whether the last audit saw the link.
  seen: z.boolean().optional(),
})
export type LinkRow = z.infer<typeof LinkRow>
export const LinksInput = z.strictObject({
  url: address
    .optional()
    .describe('Address or path of a page. Without it, the pages that gain most from a link.'),
  direction: LinkDirection.optional().describe('Links to the page (incoming) or from it (outgoing).'),
  state: LinkSuggestion.shape.state.optional().describe('open if left out.'),
})
export const Links = z.strictObject({ basis, items: z.array(LinkRow) })
export const TextLinksInput = z.strictObject({
  text: plainText(contentTextLimit).describe('The new text, best as Markdown.'),
  title: shortText(500).optional(),
  url: address.optional().describe('The planned address, so the text is not linked to itself.'),
})
const place = { paragraph: z.int().positive(), quote: text }
export const TextLinksFound = z.strictObject({
  basis,
  // From the text to a page, with the words that can carry the link.
  outgoing: z.array(
    z.strictObject({
      to: text,
      toTitle: text.nullable(),
      anchor: text,
      reason: z.enum(['query_in_text', 'title_in_text']),
      ...place,
      ...linkFigures,
    }),
  ),
  // From a page of the website to the new text.
  incoming: z.array(
    z.strictObject({
      from: text,
      fromTitle: text.nullable(),
      reason: LinkSuggestion.shape.reason,
      words: z.array(text),
      ...linkFigures,
    }),
  ),
})

const reason = shortText(500).optional().describe('Why. Needed to turn a link suggestion down.')
const until = StoredDay.optional().describe('The care list leaves the page out up to this day.')
const leave = z.enum(['leave', 'open']).describe('leave: no work for now. open takes that back.')
const linkState = z
  .enum(['done', 'rejected', 'open'])
  .describe('done: the link is set. open takes a decision back.')
export const DecidePages = z.strictObject({
  pages: z.array(address).min(1).max(100).describe('Addresses, paths or IDs of pages.'),
  decision: leave,
  reason,
  until,
})
export const DecidePage = z.strictObject({ pageId: UrlId, decision: leave, reason, until })
export const DecideLinks = z.strictObject({
  ids: z.array(LinkSuggestionId).min(1).max(100).describe('IDs from link_suggestions.'),
  state: linkState,
  reason,
})
export const DecideLink = z.strictObject({ suggestionId: LinkSuggestionId, state: linkState, reason })
export const Decision = z.strictObject({
  ids: z.array(text),
  decision: z.enum(['leave', 'done', 'rejected', 'open']),
})
// Ten at once, because a connection opens at most ten tasks in four hours.
export const CareTasksInput = z.strictObject({
  pages: z.array(address).min(1).max(10).describe('Addresses, paths or IDs of pages.'),
})
export const LinkTasksInput = z.strictObject({
  ids: z.array(LinkSuggestionId).min(1).max(10).describe('IDs from link_suggestions.'),
})
export const TasksOpened = z.strictObject({
  tasks: z.array(
    z.strictObject({
      // The page or suggestion behind the task.
      id: text,
      taskId: PackageId,
      // same: it exists, open or done. dismissed: people removed it, so it stays removed.
      status: TaskCreated.shape.status,
      // Numbers of other open tasks on the same page. Null: the connection may not read tasks.
      // Left out for links.
      openTasks: z.array(total).nullable().optional(),
    }),
  ),
})

// Briefings. The market of the website counts if it is left out.
const market = z
  .strictObject({
    market: Market.shape.market,
    language: Market.shape.language,
    device: Device.optional(),
    location: Description.nullable().optional(),
  })
  .optional()
  .describe('The market of the website on desktop if left out.')
export const BriefInput = z.strictObject({
  keyword: Phrase,
  url: address.optional().describe('The page to revise, or the planned address.'),
  market,
})
export const BriefSaveInput = BriefInput.extend({
  notes: BriefRequest.shape.notes.describe('Your own words for the writer, kept in the briefing.'),
  outline: BriefRequest.shape.outline.describe('The planned headings in their order.'),
})
const { facts, results, open } = ContentBriefBody.shape
const measured = { at: Instant, purchased: z.boolean() }
const briefPart = z.enum(['facts', 'results', 'questions', 'links', 'overlaps'])
export const Brief = z.strictObject({
  keyword: text,
  url: text.nullable(),
  market: z.strictObject({ market: text, language: text, device: Device, location: text.nullable() }),
  intent: z.strictObject({ value: Intent, ...measured }).nullable(),
  // Searches per month, from the saved keyword, earlier research or a keyword list of a domain.
  volume: z.strictObject({ value: total, ...measured }).nullable(),
  notes: text.nullable(),
  words: ContentBriefBody.shape.words,
  outline: ContentBriefBody.shape.outline.unwrap(),
  // Null: not stored, or not among the chosen parts.
  questions: z.strictObject({ items: z.array(text), ...measured }).nullable(),
  related: z.array(text),
  results: z
    .strictObject({
      items: results.unwrap().shape.items,
      types: results.unwrap().shape.types,
      ...measured,
    })
    .nullable(),
  // Reviewed facts and rules of the client, word for word. shortened: knowledge_get has the rest.
  facts: z.array(
    facts.element
      .omit({ at: true })
      .extend({ documentId: Id, updatedAt: Instant, shortened: z.boolean() }),
  ),
  linkTargets: ContentBriefBody.shape.linkTargets,
  overlaps: ContentBriefBody.shape.overlaps,
  // What the writer still has to settle.
  open,
})
export type Brief = z.infer<typeof Brief>
export const BriefPrepared = z.strictObject({ brief: Brief })
const figureSource = z.enum(['file', 'manual', 'provider', 'research', 'domain_list'])
export const WritingPlan = z.strictObject({
  goal: text,
  sameBrief: BriefId.optional(),
  volume: ContentBriefBody.shape.volume
    .unwrap()
    .unwrap()
    .extend({ source: figureSource })
    .nullable()
    .default(null),
  intent: ContentBriefBody.shape.intent.unwrap().extend({ source: figureSource }).nullable(),
  outline: z.array(
    Brief.shape.outline.element.extend({
      // How many of the compared pages write about it. Null: no comparison is stored, or the
      // heading says nothing beyond the keyword.
      covered: total.nullable(),
    }),
  ),
  // own: the outline you sent. questions: what people also ask. Null: nothing stored speaks for
  // an outline, so none is made up.
  outlineFrom: z.enum(['own', 'questions']).nullable(),
  // The first ten results without the own page, from a comparison already made.
  pageOne: z
    .strictObject({
      at: Instant,
      compared: total,
      words: z.strictObject({ lowest: total, median: total, highest: total }).nullable(),
      topics: z.array(z.strictObject({ word: text, pages: total })),
    })
    .nullable(),
  facts: Brief.shape.facts,
  words: Brief.shape.words,
  linkTargets: Brief.shape.linkTargets,
  // Questions no confirmed fact answers. The keyword itself if no questions are stored.
  missingFacts: z.array(text).nullable(),
  open,
})
export const BriefRow = z.strictObject({
  id: Id,
  keyword: text,
  url: text.nullable(),
  createdAt: Instant,
  // How many points are still open.
  open: total,
})
export const BriefSaved = BriefRow.extend({ open })
export const BriefsInput = z.strictObject({
  keyword: searchTerm(200).optional().describe('Part of the keyword.'),
})
export const Briefs = z.strictObject({ items: z.array(BriefRow) })
export const BriefOnly = z.strictObject({ briefId: BriefId })
export const BriefReadInput = BriefOnly.extend({
  format: z.enum(['json', 'md']).optional().describe('md: one Markdown text to work from.'),
  include: z
    .array(briefPart)
    .min(1)
    .max(5)
    .optional()
    .describe('Only these parts, facts then in full. All parts with short facts if left out.'),
})
export const StoredBrief = z.strictObject({
  id: Id,
  createdAt: Instant,
  brief: Brief.nullable(),
  markdown: text.nullable(),
})

export const ContentExportInput = z.strictObject({
  type: z.enum(['pages', 'care', 'overlaps', 'links']),
  format: z.enum(['csv', 'xlsx', 'json']).optional().describe('csv if left out.'),
})
