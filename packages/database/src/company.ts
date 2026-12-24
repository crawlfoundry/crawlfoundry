import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  CompanyAnalysis,
  CompanyNote,
  CompanyOverview,
  CompanyState,
  RunCompany,
  SitePages,
  CompanyBrief,
  type CompanyProposal,
  type CompanyProposalId,
} from '@crawlfoundry/contracts/company'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import type { Scope } from './access.ts'
import type { Lease } from './agents.ts'
import type { Database, Tx } from './connection.ts'

// Company knowledge of the agents (company_profile.sql). Runs read through
// their lease, people through the bound website.
async function value<T extends z.ZodType>(tx: Tx, schema: T, query: ReturnType<typeof sql>) {
  const result = await tx.execute(sql`SELECT ${query} AS value`)
  return schema.parse(result.rows[0]?.value)
}
export function run(tx: Tx, lease: Lease) {
  return value(tx, RunCompany, sql`data.run_company(${lease.runId},${lease.generation}::integer)`)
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
// For the key of an agent outside the installation. Null without a profile.
export function proposer(tx: Tx, site: WorkspaceId) {
  const profile = CompanyState.shape.profile
    .unwrap()
    .pick({ version: true, brand: true, audience: true, offer: true, tone: true })
  return value(tx, profile.nullable(), sql`data.proposer_company(${site})`)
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
export function briefRoom(tx: Tx, s: Scope, maximumCents: number) {
  return value(
    tx,
    z.enum(['ok', 'limit', 'balance', 'channel']),
    sql`jobs.company_brief_room(${s.site},${maximumCents}::integer)`,
  )
}
type BriefOrder = {
  ref: string
  automatic: boolean
  source: string
  maximumCents: number
  // What the operator's account pays at most.
  supplierCents: number
  binding: object
}
// known: the same call was ordered before. account: the operator's account
// refuses. busy: too many calls without a text on this day.
export function orderBrief(tx: Tx, s: Scope, o: BriefOrder) {
  return value(
    tx,
    z.enum(['ok', 'known', 'limit', 'balance', 'channel', 'account', 'busy']),
    sql`jobs.order_company_brief(${s.site},${o.ref}::uuid,${o.automatic}::boolean,${o.source}::text,
      ${o.maximumCents}::integer,${o.supplierCents}::integer,${JSON.stringify(o.binding)}::jsonb)`,
  )
}
export function briefCurrent(db: Database, ref: string) {
  return db.entry((tx) => value(tx, z.boolean(), sql`jobs.company_brief_current(${ref}::uuid)`))
}
// Amounts are null when the provider did not report a reliable one.
export async function settleBrief(
  db: Database,
  ref: string,
  result: 'ready' | 'little' | 'failed',
  paid: { supplierCents: number; chargedCents: number; usd: string } | null,
) {
  await db.entry((tx) =>
    tx.execute(sql`SELECT jobs.settle_company_brief(${ref}::uuid,${result}::text,
      ${paid?.supplierCents ?? null}::integer,${paid?.chargedCents ?? null}::integer,${paid?.usd ?? null}::numeric)`),
  )
}
// Calls that lost their server. Run by the worker.
export async function closeBriefs(db: Database) {
  await db.process((tx) => tx.execute(sql`SELECT jobs.close_company_briefs()`))
}
// One page a person named (company_page.sql). The server orders it and waits for
// its words. Only the worker talks to the fetch service.
const PageWords = z.strictObject({
  url: z.string(),
  title: z.string(),
  description: z.string(),
  text: z.string(),
})
export type PageWords = z.infer<typeof PageWords>
export function pageReady(tx: Tx, s: Scope) {
  return value(tx, z.boolean(), sql`jobs.company_page_ready(${s.site})`)
}
export function requestPage(tx: Tx, s: Scope, id: string, page: { origin: string; path: string }) {
  return value(
    tx,
    z.enum(['new', 'same', 'limited']),
    sql`jobs.request_company_page(${s.site},${id}::uuid,${page.origin}::text,${page.path}::text)`,
  )
}
export function readPage(tx: Tx, s: Scope, id: string) {
  const state = z.enum(['queued', 'running', 'done', 'failed'])
  return value(
    tx,
    z.strictObject({ state, output: PageWords.nullable() }).nullable(),
    sql`jobs.read_company_page(${s.site},${id}::uuid)`,
  )
}
const PageJob = z.strictObject({
  id: z.uuid(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  origin: z.string(),
  path: z.string(),
})
export function claimPage(db: Database) {
  return db.process((tx) => value(tx, PageJob.nullable(), sql`jobs.claim_company_page()`))
}
export function recheckPage(db: Database, id: string) {
  return db.process((tx) => value(tx, z.boolean(), sql`jobs.recheck_company_page(${id}::uuid)`))
}
export async function savePage(db: Database, id: string, words: PageWords | null) {
  const output = words && JSON.stringify(words)
  await db.process((tx) => tx.execute(sql`SELECT jobs.save_company_page(${id}::uuid,${output}::jsonb)`))
}
export function briefPaid(tx: Tx, s: Scope) {
  return value(tx, CompanyBrief.shape.paid, sql`jobs.company_brief_paid(${s.site})`)
}
