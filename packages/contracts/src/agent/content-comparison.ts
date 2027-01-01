import { z } from 'zod'
import { AiWay, GoogleInvoice } from '../ai-payer.ts'
import { DecimalAmount, Payer } from '../order-money.ts'
import { reasonEnum } from '../reason-enum.ts'

export const comparisonFamily = {
  no_results: 'site',
  too_few_pages: 'site',
  supplier: 'transient',
  // What the supplier said when it refused. Named like the refusals of a chat, because limit and
  // balance are our own page limit and wallet.
  provider_balance: 'operator',
  provider_access: 'operator',
  provider_limit: 'operator',
  provider_busy: 'transient',
  model_unavailable: 'transient',
  model_price: 'operator',
  limit: 'user',
  balance: 'user',
  stopped: 'user',
  timeout: 'transient',
  model_unusable: 'internal',
  operator: 'operator',
} as const
export const comparisonPageFamily = {
  blocked: 'site',
  robots: 'site',
  opt_out: 'site',
  not_html: 'site',
  too_large: 'site',
  timeout: 'transient',
  status: 'site',
  empty: 'site',
} as const
export const comparisonOwnFamily = {
  no_crawl: 'user',
  no_match: 'site',
  blocked: 'site',
} as const
export const ComparisonReason = reasonEnum(comparisonFamily)
export type ComparisonReason = z.infer<typeof ComparisonReason>
export const PageReason = reasonEnum(comparisonPageFamily)
export type PageReason = z.infer<typeof PageReason>
export const OwnReason = reasonEnum(comparisonOwnFamily)
export type OwnReason = z.infer<typeof OwnReason>

export const comparisonKind = 'content.comparison' as const
export const comparisonTools = {
  list: 'content.comparisons',
  read: comparisonKind,
  preview: 'content.comparison_preview',
  start: 'content.comparison_start',
  stop: 'content.comparison_stop',
  retry: 'content.comparison_retry',
  own: 'content.comparison_page',
  draft: 'content.comparison_draft',
  task: 'content.comparison_task',
  remove: 'content.comparison_remove',
} as const
export const comparisonUntrusted = [
  'phrase',
  'location',
  'ownChoice',
  'own',
  'entries',
  'result.sources',
  'result.answers',
  'result.topics',
  'result.own',
  'result.drafts',
] as const
export const ComparisonMethod = z.enum(['model', 'words'])
export type ComparisonMethod = z.infer<typeof ComparisonMethod>
export const ComparisonState = z.enum([
  'queued',
  'asking',
  'reading',
  'matching',
  'ready',
  'partial',
  'stopped',
  'failed',
])
export type ComparisonState = z.infer<typeof ComparisonState>
export const PartKind = z.enum(['serp', 'answer', 'text'])
export type PartKind = z.infer<typeof PartKind>
export const PartState = z.enum(['stored', 'waiting', 'ready', 'failed', 'unknown', 'skipped'])
export type PartState = z.infer<typeof PartState>
export const PageState = z.enum(['waiting', 'reading', 'ready', 'failed', 'skipped'])
export type PageState = z.infer<typeof PageState>
// What is known about a place on Google. ranked: it has one. outside: every place of the first ten is
// known and this website has none. unclear: some of these places could not be assigned to a website.
// unknown: the results page did not arrive or could not be read.
export const PlaceState = z.enum(['ranked', 'outside', 'unclear', 'unknown'])
export type PlaceState = z.infer<typeof PlaceState>
// empty: Google answered and showed nothing. open: the receipt is still missing.
export const GoogleState = z.enum(['ready', 'empty', 'failed', 'open'])
export type GoogleState = z.infer<typeof GoogleState>

export const PageRole = z.enum(['result', 'cited', 'own'])
export type PageRole = z.infer<typeof PageRole>

// Google overview belongs to the result page. Never order an AI Mode answer for it.
export const Assistant = z.enum([
  'openai',
  'gemini',
  'perplexity',
  'anthropic',
  'openrouter',
  'google_ai_overview',
  'local',
])
export type Assistant = z.infer<typeof Assistant>
export const comparisonLimits = {
  phrase: 180,
  assistants: 6,
  webAssistants: 3,
  results: 10,
  cited: 6,
  own: 3,
  pages: 19,
  calls: 6,
  topics: 7,
  quote: 240,
  entries: 40,
  value: 200,
  resultBytes: 262144,
  active: 3,
  attempts: 3,
  parallel: 5,
  hostMs: 5000,
  dayPages: 1000,
  previewMs: 300000,
  askingMs: 600000,
  deadlineMs: 1800000,
  reuseMs: 86400000,
  retentionMs: 7776000000,
} as const

export const ComparisonOffer = z.strictObject({
  method: ComparisonMethod,
  visibility: z.boolean(),
  pages: z.int().min(0).max(comparisonLimits.pages),
  calls: z.int().min(0).max(comparisonLimits.calls),
  serpStored: z.boolean(),
  unavailableWay: AiWay.optional(),
  charges: z
    .array(
      z.strictObject({
        part: z.enum(['serp', 'answers', 'text']),
        payer: z.union([Payer, AiWay]),
        currency: z.enum(['USD', 'EUR']),
        maximumCents: z.int().nonnegative(),
        maximumUsd: DecimalAmount.nullable(),
        availableCents: z.int().nonnegative().nullable(),
        lines: z.array(z.int().nonnegative()),
        invoice: GoogleInvoice.optional(),
      }),
    )
    .max(3)
    .optional(),
  assistants: z
    .array(
      z.strictObject({
        provider: Assistant,
        state: z.enum(['stored', 'included', 'buy', 'several_payers', 'unavailable']),
      }),
    )
    .max(comparisonLimits.assistants),
})
export type ComparisonOffer = z.infer<typeof ComparisonOffer>
