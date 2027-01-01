import { z } from 'zod'
import { ExportFormat } from '../exports.ts'
import { Description, Market } from '../keyword-filters.ts'
import { MarketDomain } from '../market-domain.ts'
import { targetPathLimit } from '../market-target.ts'
import { PublicPage } from '../keywords.ts'
import { Instant, SearchTerm, sortBy } from './common.ts'

// A few figures for up to a thousand domains and pages at once, kept as an evaluation with
// a number (docs/adr/0020-agent-access.md).

// Numbers the examples below name. tests/capabilities/domains.ts creates them.
export const bulkSample = {
  number: 1,
  spare: 2,
  deleted: 3,
  target: 'nachbar-holz.auditfixture',
} as const

export const bulkLimit = 1000
// Of all targets together, so an order stays small enough to be stored.
export const bulkCharacters = 150_000
// search: estimated visitors a month from Google and the keywords behind them. authority: 0 to
// 100. domains: referring domains. links: backlinks. spam: 0 to 100.
export const bulkKinds = ['search', 'authority', 'domains', 'links', 'spam'] as const
export const BulkKind = z.enum(bulkKinds)
export type BulkKind = z.infer<typeof BulkKind>
export const usualBulkKinds: BulkKind[] = ['search', 'authority', 'domains']
export const isLinkFigure = (kind: BulkKind) => kind !== 'search'

// One domain or one page, as it is bought and stored: a domain without www, a page with its
// whole address.
const longest = 253 + targetPathLimit + 9
export const BulkTarget = z
  .string()
  .min(3)
  .max(longest)
  .refine((text) => readBulkTarget(text) === text)
// Undefined: no public domain and no page that can be looked up.
export function readBulkTarget(input: string): string | undefined {
  const text = input.trim()
  if (/\p{Cc}/u.test(text)) return
  const whole = /^https?:\/\//i.test(text)
  const url = URL.parse(whole ? text : 'https://' + text)
  const host = MarketDomain.safeParse(url?.hostname.replace(/\.$/, '')).data
  if (!url || !host || url.username || url.password || url.port) return
  url.hash = ''
  if (url.pathname === '/' && !url.search) return host
  const page = PublicPage.safeParse(url.href).data
  return page && page.length <= longest ? page : undefined
}

const market = Market.shape.market.describe('Country of the search, such as DE.')
const language = Market.shape.language.describe('Language of the search.')
const targets = z
  .array(z.string().trim().min(3).max(longest))
  .min(1)
  .max(bulkLimit)
  .describe(
    'Up to 1,000 domains such as example.com or pages with their whole address. The same one twice counts once.',
  )
const figures = z
  .array(BulkKind)
  .min(1)
  .max(bulkKinds.length)
  .refine((list) => new Set(list).size === list.length)
const wished = figures
  .optional()
  .describe(
    'search: estimated visitors a month and keywords. authority: 0 to 100. domains: referring domains. links: backlinks. spam: 0 to 100. Each costs extra. search, authority and domains if left out.',
  )
const name = Description.optional().describe('What the evaluation is for, such as "Link prospects".')
export const BulkPreview = z.strictObject({
  targets,
  figures: wished,
  market,
  language,
  name,
  fresh: z
    .boolean()
    .optional()
    .describe('true buys again although current figures are stored. A person has to approve that.'),
})
export const BulkSave = BulkPreview.omit({ fresh: true })
export type BulkSave = z.infer<typeof BulkSave>
// What is stored with the preview, so that a person approves exactly this.
export const BulkOrder = z.strictObject({
  targets: z.array(BulkTarget).min(1).max(bulkLimit),
  figures,
  market,
  language,
  name: Description.nullable(),
  fresh: z.boolean(),
})
export type BulkOrder = z.infer<typeof BulkOrder>

export const BulkNumber = z.int().min(1).max(2147483647).describe('Number of the evaluation.')
export const BulkOnly = z.strictObject({ number: BulkNumber })
// waiting: ordered. partial: some figures did not arrive.
export const BulkState = z.enum(['waiting', 'complete', 'partial', 'failed'])
export type BulkState = z.infer<typeof BulkState>
const check = z.strictObject({
  number: z.int(),
  name: z.string().nullable(),
  state: BulkState,
  targets: z.int(),
  figures: z.array(BulkKind),
  market: z.string(),
  language: z.string(),
  createdAt: Instant,
})
export const BulkChecks = z.strictObject({ items: z.array(check) })
const figure = z.number().nullable()
const values = {
  // Estimated visitors a month from the organic results of Google.
  traffic: figure,
  keywords: figure,
  authority: figure,
  referringDomains: figure,
  backlinks: figure,
  spamScore: figure,
}
export const bulkSorts = [
  'target',
  'traffic',
  'keywords',
  'authority',
  'referringDomains',
  'backlinks',
  'spamScore',
  'measuredAt',
] as const
const figureFilter = {
  q: SearchTerm.optional().describe('Part of the domain or address.'),
  kind: z.enum(['domain', 'page']).optional(),
  minAuthority: z.int().min(0).max(100).optional(),
  minTraffic: z.int().min(0).optional(),
  maxSpam: z.int().min(0).max(100).optional().describe('Targets without a spam score are left out.'),
}
const filter = { number: BulkNumber, ...figureFilter }
export const BulkInput = z.strictObject({
  ...filter,
  sort: sortBy(...bulkSorts)
    .optional()
    .describe('A leading minus sorts from the largest value. The order of the input if left out.'),
})
export type BulkInput = z.infer<typeof BulkInput>
export const BulkView = z.strictObject({
  check,
  // Over all targets of the evaluation, not only the filtered ones. The middle value.
  median: z.strictObject(values),
  items: z.array(
    z.strictObject({
      target: z.string(),
      kind: z.enum(['domain', 'page']),
      ...values,
      // Of the oldest figure in this row. Null: nothing arrived yet.
      measuredAt: Instant.nullable(),
    }),
  ),
})
export const BulkExport = z.strictObject({
  ...filter,
  format: ExportFormat.optional().describe('csv if left out.'),
})
export const BulkFilter = z.strictObject(filter)
export const BulkSaved = z.strictObject({
  check,
  // Figures no stored value was current for. domains_preview names their price.
  missing: z.int().min(0),
})

// A tab cannot occur in a stored name. Only names resembling check numbers need a tag.
export const checkTag = '#check\t'
export const nameTag = '#name\t'
export const checkNumber = /^#[1-9][0-9]{0,9}$/
export const CheckList = z.string().trim().min(1).max(64)
export const CheckedFilter = z.strictObject({
  list: CheckList.optional().describe(
    'Use the exact name from lists. A check without a name has its own list.',
  ),
  ...figureFilter,
})
export type CheckedFilter = z.infer<typeof CheckedFilter>
export const CheckedInput = CheckedFilter.extend({
  sort: sortBy(...bulkSorts)
    .optional()
    .describe('A leading minus sorts from the largest value. -traffic if left out.'),
})
export type CheckedInput = z.infer<typeof CheckedInput>
export const CheckedView = z.strictObject({
  // Newest first, with the number of targets.
  lists: z.array(z.strictObject({ name: z.string(), targets: z.int().min(0) })),
  items: z.array(
    z.strictObject({
      target: z.string(),
      kind: z.enum(['domain', 'page']),
      ...values,
      lists: z.array(z.string()),
      // Remembered for link building.
      marked: z.boolean(),
      // Of the oldest figure in this row. Null: nothing arrived yet.
      measuredAt: Instant.nullable(),
    }),
  ),
})

// Where domains worth a check are known from already.
export const checkSources = ['competitors', 'partners', 'backlinks', 'gaps', 'checks', 'serps'] as const
export const CheckSource = z
  .enum(checkSources)
  .describe(
    'competitors: confirmed ones. partners: remembered for link building or linking to competitors but not to the website. backlinks: linking to the website. gaps: competitors with keywords the website lacks. checks: of earlier checks. serps: on stored result pages.',
  )
export type CheckSource = z.infer<typeof CheckSource>
export const CandidatesInput = z.strictObject({
  source: CheckSource,
  q: SearchTerm.optional().describe('Part of the domain or address.'),
})
export type CandidatesInput = z.infer<typeof CandidatesInput>
const candidate = {
  target: z.string(),
  // How often the source names it: shared keywords, competitors it links to, links, missing
  // keywords, lists or result pages.
  count: z.int().min(0).nullable(),
  marked: z.boolean(),
}
export const CandidateRow = z.strictObject({ ...candidate, at: z.int().nullable() })
export type CandidateRow = z.infer<typeof CandidateRow>
export const CandidatesView = z.strictObject({
  // measuredAt: of its oldest figure from an earlier check.
  items: z.array(z.strictObject({ ...candidate, measuredAt: Instant.nullable() })),
})
