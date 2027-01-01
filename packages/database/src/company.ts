import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { ModelRules, ModelSelection } from '@crawlfoundry/contracts/agent-model-catalog'
import {
  CompanyAnalysis,
  CompanyBrief,
  CompanyNote,
  CompanyOverview,
  CompanyState,
  RunCompany,
  SitePages,
  type CompanyProposal,
  type CompanyProposalId,
} from '@crawlfoundry/contracts/company'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { BrandHints } from '@crawlfoundry/contracts/shared-reports'
import type { Scope } from './access.ts'
import type { Lease } from './agents.ts'
import type { Database, Principal, Tx } from './connection.ts'

// Company knowledge of the agents (company_profile.sql). Runs read through
// their lease, people through the bound website.
async function value<T extends z.ZodType>(tx: Tx, schema: T, query: ReturnType<typeof sql>) {
  const result = await tx.execute(sql`SELECT ${query} AS value`)
  return schema.parse(result.rows[0]?.value)
}
export function run(tx: Tx, lease: Lease) {
  return value(tx, RunCompany, sql`data.run_company(${lease.runId},${lease.generation}::integer)`)
}
export function notes(tx: Tx, lease: Lease, query: string | undefined, offset: number) {
  return value(
    tx,
    CompanyState.pick({ notes: true, noteTotal: true }),
    sql`data.run_company_notes(${lease.runId},${lease.generation}::integer,${query ?? null}::text,${offset}::integer)`,
  )
}
export function note(tx: Tx, lease: Lease, id: DocumentId, part: number) {
  return value(
    tx,
    CompanyNote.nullable(),
    sql`data.run_company_note(${lease.runId},${lease.generation}::integer,${id}::uuid,${part}::integer)`,
  )
}
export function pages(tx: Tx, lease: Lease, query: string | undefined, limit: number) {
  return value(
    tx,
    SitePages,
    sql`data.run_site_pages(${lease.runId},${lease.generation}::integer,${query ?? null}::text,${limit}::integer)`,
  )
}
export const Proposed = z.enum(['open', 'same', 'invalid', 'unavailable', 'other_task'])
export function propose(tx: Tx, lease: Lease, id: CompanyProposalId, body: CompanyProposal, at: number) {
  return value(
    tx,
    Proposed,
    sql`data.propose_company(${lease.runId},${lease.generation}::integer,${id}::uuid,${JSON.stringify(body)}::jsonb,${at}::bigint)`,
  )
}
// The profile as data.company_card answers it, with the stored version that starts at 0.
export const CompanyCard = CompanyState.shape.profile
  .unwrap()
  .pick({ version: true, brand: true, audience: true, offer: true, tone: true })
// For the key of an agent outside the installation. Null without a profile.
export function proposer(tx: Tx, site: WorkspaceId) {
  return value(tx, CompanyCard.nullable(), sql`data.proposer_company(${site})`)
}
export function overview(tx: Tx, s: Scope) {
  return value(tx, CompanyOverview, sql`data.company_overview(${s.site})`)
}
export function begin(tx: Tx, s: Scope) {
  return value(tx, CompanyAnalysis, sql`data.begin_company_analysis(${s.site})`)
}
export function decide(
  tx: Tx,
  s: Scope,
  id: CompanyProposalId,
  accept: boolean,
  saved: number | null,
  note: string | null,
) {
  return value(
    tx,
    z.enum(['accepted', 'rejected', 'same', 'conflict', 'not_found']),
    sql`data.decide_company(${s.site},${id}::uuid,${accept}::boolean,${saved}::integer,${note}::text)`,
  )
}

// The paid call for the text about a company (company_brief_money.sql). Every
// limit, the balance in the Cloud and the operator's account count it together.
// review: the answer to a review of Google Maps (review_answers.sql).
export type TextSource =
  'stored' | 'address' | 'document' | 'review' | 'analysis' | 'answer_lab' | 'study' | 'comparison'
const TextLink = z.strictObject({
  grantId: z.uuid(),
  payer: z.string(),
  priceVersion: z.int().positive(),
  availableCents: z.int().nonnegative(),
  validUntil: z.int().positive(),
  selection: ModelSelection,
  revision: z.int().nonnegative(),
  rules: ModelRules,
})
export function textLink(tx: Tx, s: Scope, source: TextSource) {
  if (source === 'answer_lab') return Promise.resolve(null)
  return value(tx, TextLink.nullable(), sql`jobs.connect_text_offer(${s.site},${source}::text)`)
}
export function textCurrent(db: Database, actor: Principal, ref: string) {
  return db.read(actor, (tx) => value(tx, z.boolean(), sql`jobs.connect_text_current(${ref}::uuid)`))
}
export function briefRoom(tx: Tx, s: Scope, maximumCents: number, source: TextSource) {
  if (source === 'answer_lab') {
    return value(
      tx,
      z.enum(['ok', 'limit', 'balance', 'channel']),
      sql`CASE WHEN jobs.answer_lab_models(${s.site}) IS NULL THEN 'channel' ELSE jobs.company_brief_room(${s.site},${maximumCents}::integer,${source}::text) END`,
    )
  }
  return value(
    tx,
    z.enum(['ok', 'limit', 'balance', 'channel']),
    sql`jobs.company_brief_room(${s.site},${maximumCents}::integer,${source}::text)`,
  )
}
export function analysisFits(tx: Tx, s: Scope, supplierCents: number) {
  return value(tx, z.boolean(), sql`jobs.analysis_fits(${s.site},${supplierCents}::integer)`)
}
export type BriefOrder = {
  ref: string
  automatic: boolean
  source: TextSource
  // The review that is answered.
  review?: string
  maximumCents: number
  // What the operator's account pays at most.
  supplierCents: number
  binding: object
}
// known: the same call was ordered before. account: the operator's account
// refuses. busy: too many calls without a text on this day. open: one is written for this review.
export function orderBrief(tx: Tx, s: Scope, o: BriefOrder) {
  return value(
    tx,
    z.enum([
      'ok',
      'known',
      'open',
      'limit',
      'balance',
      'channel',
      'account',
      'busy',
      'ai_day',
      'ai_month',
    ]),
    sql`jobs.order_company_brief(${s.site},${o.ref}::uuid,${o.automatic}::boolean,${o.source}::text,
      ${o.maximumCents}::integer,${o.supplierCents}::integer,${JSON.stringify(o.binding)}::jsonb,
      ${o.review ?? null}::uuid)`,
  )
}
export function briefCurrent(db: Database, ref: string) {
  return db.entry((tx) => value(tx, z.boolean(), sql`jobs.company_brief_current(${ref}::uuid)`))
}
// Amounts are null when the provider did not report a reliable one.
export async function settleBrief(
  db: Database,
  ref: string,
  result: 'ready' | 'little' | 'failed' | 'model_price',
  paid: { supplierCents: number; chargedCents: number; usd: string } | null,
  // Only for a review. Null without a usable text.
  answer?: string | null,
) {
  const amounts = sql`${paid?.supplierCents ?? null}::integer,${paid?.chargedCents ?? null}::integer,${paid?.usd ?? null}::numeric`
  await db.entry((tx) =>
    tx.execute(
      answer === undefined
        ? sql`SELECT jobs.settle_company_brief(${ref}::uuid,${result}::text,${amounts})`
        : sql`SELECT jobs.settle_review_answer(${ref}::uuid,${result}::text,${amounts},${answer}::text)`,
    ),
  )
}
// Whether an answer to this review is written right now, and how the order ref ended.
export async function answerOrder(tx: Tx, s: Scope, review: string, ref: string | null) {
  const found = await value(
    tx,
    z
      .strictObject({
        open: z.boolean(),
        result: z.enum(['ready', 'little', 'failed', 'model_price']).nullable(),
        free: z.boolean(),
      })
      .nullable(),
    sql`jobs.review_answer_order(${s.site},${review}::uuid,${ref}::uuid)`,
  )
  // Whoever may not buy learns nothing about an order.
  return found ?? { open: false, result: null, free: false }
}
// Calls that lost their server. Run by the worker.
export async function closeBriefs(db: Database) {
  await db.process((tx) => tx.execute(sql`SELECT jobs.close_company_briefs()`))
}
// One page a person named (company_page.sql, content_work.sql). The server orders it and
// waits for its words. Only the worker talks to the fetch service. company: for the text
// about the company, content: check of an own page, import: a source of the knowledge,
// brand: the look of the own website (report_brands.sql).
const PagePurpose = z.enum(['company', 'content', 'import', 'brand'])
export type PagePurpose = z.infer<typeof PagePurpose>
const PageWords = z.strictObject({
  lang: z
    .string()
    .regex(/^[a-z]{2,3}$/)
    .optional(),
  url: z.string(),
  title: z.string(),
  description: z.string(),
  // Markdown for a check and an import, one line for the company.
  text: z.string(),
  issues: z.array(Rule).optional(),
  brand: BrandHints.optional(),
})
export type PageWords = z.infer<typeof PageWords>
// Older servers accept only PageWords. A fetched page always has a URL.
const timedOut: PageWords = { url: '', title: '', description: '', text: '' }
const PageOutput = PageWords.transform((page) => (page.url === '' ? ('timeout' as const) : page))
export function pageReady(tx: Tx, s: Scope, purpose: PagePurpose) {
  return value(tx, z.boolean(), sql`jobs.page_ready(${s.site},${purpose})`)
}
export function requestPage(
  tx: Tx,
  s: Scope,
  id: string,
  purpose: PagePurpose,
  page: { origin: string; path: string },
) {
  return value(
    tx,
    z.enum(['new', 'same', 'limited']),
    sql`jobs.request_page(${s.site},${id}::uuid,${purpose},${page.origin}::text,${page.path}::text)`,
  )
}
export function readPage(tx: Tx, s: Scope, id: string) {
  const state = z.enum(['queued', 'running', 'done', 'failed'])
  return value(
    tx,
    z.strictObject({ state, output: PageOutput.nullable() }).nullable(),
    sql`jobs.read_company_page(${s.site},${id}::uuid)`,
  )
}
const PageJob = z.strictObject({
  id: z.uuid(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  origin: z.string(),
  path: z.string(),
  purpose: PagePurpose,
})
export function claimPage(db: Database) {
  return db.process((tx) => value(tx, PageJob.nullable(), sql`jobs.claim_company_page()`))
}
export function recheckPage(db: Database, id: string) {
  return db.process((tx) => value(tx, z.boolean(), sql`jobs.recheck_company_page(${id}::uuid)`))
}
export async function savePage(db: Database, id: string, words: z.infer<typeof PageOutput> | null) {
  const output = words && JSON.stringify(words === 'timeout' ? timedOut : words)
  await db.process((tx) => tx.execute(sql`SELECT jobs.save_company_page(${id}::uuid,${output}::jsonb)`))
}
export function briefPaid(tx: Tx, s: Scope) {
  return value(tx, CompanyBrief.shape.paid, sql`jobs.company_brief_paid(${s.site})`)
}
