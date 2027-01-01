import { and, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { Cents, OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { AgentModelPrice } from '@crawlfoundry/contracts/agent-model-catalog'
import { PagePath, PublicHttpsOrigin } from '@crawlfoundry/contracts/fetch'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import {
  AnalysisInput,
  AnalysisPages,
  AnalysisRun,
  StatementArea,
  Statements,
  UnreadablePage,
  type Proposal,
  type Statement,
  type StatementKey,
  type StatementQuery,
} from '@crawlfoundry/contracts/website-knowledge'
import type { Scope } from './access.ts'
import type { Database, Tx } from './connection.ts'
import { documents as d } from './schema.ts'

async function value<T extends z.ZodType>(tx: Tx, schema: T, query: ReturnType<typeof sql>) {
  const result = await tx.execute(sql`SELECT ${query} AS value`)
  return schema.parse(result.rows[0]?.value)
}

// The title a note gets from its own words.
export const headline = (text: string) =>
  Array.from(text.replace(/\s+/gu, ' ').trim()).slice(0, 95).join('')
export async function statements(
  tx: Tx,
  s: Scope,
  q: z.output<typeof StatementQuery>,
  key?: StatementKey,
) {
  const found = await value(
    tx,
    Statements,
    sql`data.knowledge_list(${s.site},${q.area ?? null},${q.state ?? null},
    ${q.limit}::integer,${q.offset}::integer,${key?.id ?? null}::uuid,${key?.field ?? null})`,
  )
  const ids = found.items.flatMap(({ id, field }) => (field ? [] : [id]))
  if (!ids.length) return found
  const rows = await tx
    .select({ id: d.id, title: d.title })
    .from(d)
    .where(and(eq(d.workspaceId, s.site), eq(d.kind, 'note'), inArray(d.id, ids)))
  const titles = new Map<string, string>(rows.map(({ id, title }) => [id, title]))
  // A title that only repeats the beginning says nothing.
  const told = ({ id, text }: Statement) => {
    const title = titles.get(id)
    return title && !headline(text).startsWith(title.trim()) ? title : null
  }
  return {
    ...found,
    items: found.items.map((item) => (item.field ? item : { ...item, title: told(item) })),
  }
}
export function suggest(tx: Tx, s: Scope, items: Proposal[]) {
  return value(tx, z.int(), sql`data.suggest_claims(${s.site},${JSON.stringify(items)}::jsonb)`)
}
export function review(
  tx: Tx,
  s: Scope,
  entry: Statement,
  target: StatementKey | null,
  decision: Statement['state'],
  content: string,
  moved = false,
) {
  const { id, version, area, page, quote, origin } = entry
  const claim = { id, version, area, page, quote, origin, edited: moved || entry.text !== content }
  return value(
    tx,
    z.boolean(),
    sql`data.review_claim(${s.site},${JSON.stringify(claim)}::jsonb,
    ${target?.id ?? null}::uuid,${target?.field ?? null},${decision},${content})`,
  )
}

// Pages of the latest check of this website, the important ones first.
const Inventory = z.strictObject({
  audit: z.uuid(),
  origin: z.string(),
  pages: z.array(z.strictObject({ path: z.string(), lang: z.string().nullable() })),
})
export function inventory(tx: Tx, s: Scope) {
  return value(tx, Inventory.nullable(), sql`jobs.knowledge_pages(${s.site})`)
}

export const Plan = z.strictObject({
  language: z.string().regex(/^[a-z]{2,3}$/),
  groups: AnalysisInput.shape.groups,
  audit: z.uuid(),
  origin: PublicHttpsOrigin,
  pages: AnalysisPages.optional(),
  paths: z.array(PagePath).min(1).max(500),
  price: AgentModelPrice,
  rate: DecimalAmount,
  maximumCents: z.int().positive(),
  supplierCents: z.int().positive(),
  payer: z.enum(['supplier', 'wallet']),
  connect: z
    .strictObject({
      grantId: z.uuid(),
      payer: z.string(),
      priceVersion: z.int().positive(),
      revision: z.int().nonnegative(),
      rulesRevision: z.int().nonnegative(),
      usd: DecimalAmount,
    })
    .optional(),
  binding: z.string(),
})
export type Plan = z.infer<typeof Plan>
export function preview(tx: Tx, s: Scope, id: string, plan?: Plan, expires?: number) {
  return value(
    tx,
    Plan.nullable(),
    sql`jobs.knowledge_preview(${s.site},${id}::uuid,
    ${plan ? JSON.stringify(plan) : null}::jsonb,${expires ?? null}::bigint)`,
  )
}
export function queue(tx: Tx, s: Scope, id: string, plan: Plan) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.queue_knowledge(${s.site},${id}::uuid,${JSON.stringify(plan)}::jsonb)`,
  )
}
const StoredRun = AnalysisRun.extend({ maximumCents: Cents })
export function status(tx: Tx, s: Scope, id?: string, ended = false) {
  return value(
    tx,
    StoredRun.nullable(),
    sql`jobs.knowledge_status(${s.site},${id ?? null}::uuid,${ended})`,
  )
}
export function cancel(tx: Tx, s: Scope, id: string) {
  return value(tx, z.boolean(), sql`jobs.cancel_knowledge(${s.site},${id}::uuid)`)
}
const Lease = z.strictObject({
  id: z.uuid(),
  generation: z.uuid(),
  org: OrganizationId,
  site: WorkspaceId,
})
type Lease = z.infer<typeof Lease>
const Dispatch = z.strictObject({
  fingerprints: z.record(PagePath, z.string()),
  gone: z.array(z.uuid()),
  found: z.array(z.uuid()),
  short: z.int().nonnegative(),
  reused: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
  unreadable: z.array(UnreadablePage).max(10).optional(),
})
export type Dispatch = z.infer<typeof Dispatch>
const Group = Lease.extend({
  dispatch: Dispatch.optional(),
  plan: Plan,
  stop: z.enum(['cancelled', 'no_access', 'unknown_receipt', 'interrupted']).nullable(),
  processed: z.int().nonnegative(),
  receipts: z.array(DecimalAmount),
  known: z.record(z.string(), z.string()),
  // Confirmed and proposed quotes on the pages of this group.
  quotes: z.array(
    z.strictObject({
      id: z.uuid(),
      area: StatementArea,
      page: z.string(),
      quote: z.string(),
      proposed: z.boolean().optional(),
    }),
  ),
})
export type Group = z.infer<typeof Group>
export function next(db: Database, listen: (group: Group) => Promise<void>) {
  return db.entry(async (tx) => {
    const group = await value(tx, Group.nullable(), sql`jobs.next_knowledge()`)
    // The worker can claim the group as soon as this transaction commits.
    if (group && !group.stop) await listen(group)
    return group
  })
}
const FetchGroup = Lease.extend({ origin: PublicHttpsOrigin, paths: z.array(PagePath).min(1).max(10) })
export function fetchGroup(db: Database) {
  return db.process((tx) => value(tx, FetchGroup.nullable(), sql`jobs.fetch_knowledge()`))
}
const lease = (g: Lease) => sql`${g.id}::uuid,${g.generation}::uuid,${g.site}::uuid,${g.org}::uuid`
export function allowed(db: Database, group: Lease, send: boolean) {
  const run = send ? db.entry : db.process
  return run((tx) => value(tx, z.boolean(), sql`jobs.check_knowledge(${lease(group)},${send})`))
}
export function mayCollect(db: Database, group: Group) {
  return db.entry((tx) => value(tx, z.boolean(), sql`jobs.collect_connect_knowledge(${lease(group)})`))
}
export function dispatch(db: Database, group: Group, detail: Dispatch) {
  return db.entry((tx) =>
    value(
      tx,
      z.boolean(),
      sql`jobs.dispatch_connect_knowledge(${lease(group)},${JSON.stringify(detail)}::jsonb)`,
    ),
  )
}
export async function deliver(db: Database, packets: string[]) {
  await db.process(async (tx) => {
    for (const packet of packets) await tx.execute(sql`SELECT pg_notify('cf_knowledge',${packet})`)
  })
}
export type Batch = {
  reason: z.infer<typeof AnalysisRun>['reason']
  // replaces: the claim whose quote is gone.
  items: (Proposal & { replaces?: string })[]
  gone: string[]
  found?: string[]
  short?: number
  // Pages with a usable answer.
  fingerprints: Record<string, string>
  reused: number
  skipped: number
  unreadable?: AnalysisRun['unreadable']
  // Nothing was charged and the same group may be asked again.
  busy: boolean
  usd: string | null
  // All groups so far, and what the payer owes when this one is of no use.
  total: { usd: string; supplierCents: number; chargedCents: number } | null
  spared: number
}
// Only the holder of the lease gets through, and only once. So it may be repeated.
export async function finish(db: Database, group: Group, batch: Batch) {
  if (group.plan.connect)
    return db.entry((tx) =>
      value(
        tx,
        z.boolean(),
        sql`jobs.finish_connect_knowledge(${lease(group)},${JSON.stringify(batch)}::jsonb)`,
      ),
    )
  await db.entry((tx) =>
    tx.execute(sql`SELECT jobs.finish_knowledge(${lease(group)},${JSON.stringify(batch)}::jsonb)`),
  )
  return false
}
