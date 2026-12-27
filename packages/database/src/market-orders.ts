import { sql, TransactionRollbackError } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  MarketPlan as Plan,
  type MarketSelection,
  type BacklinkRows,
} from '@crawlfoundry/contracts/market-library'
import { MarketQuote, MarketOrder, type ConfirmMarket } from '@crawlfoundry/contracts/market-orders'
import type { Tx, Database } from './connection.ts'
import type { Scope } from './access.ts'
import { marketQueue } from './queue.ts'

export { Plan }
export async function latest(
  tx: Tx,
  s: Scope,
  keys: string[],
  kind: MarketSelection['kind'],
  id?: string,
) {
  const result = await tx.execute(
    sql`SELECT receipt AS result FROM unnest(${sql.param(keys)}::text[]) AS k(hash)
        CROSS JOIN LATERAL jobs.latest_market(${s.site},${kind},k.hash,${id ?? null}) AS history(receipt)
        WHERE receipt IS NOT NULL ORDER BY (receipt->>'acceptedAt')::bigint DESC,receipt->>'id' LIMIT 1`,
  )
  return MarketOrder.nullable().parse(result.rows[0]?.result ?? null)
}
// Null when nothing can be offered, 'quotes_open' when the person holds too many open offers.
export async function offer(tx: Tx, s: Scope, plan: Plan) {
  const result = await tx.execute(
    sql`SELECT jobs.offer_market(${s.site},${JSON.stringify(plan)}::jsonb) AS result`,
  )
  const value = result.rows[0]?.result
  const refused = z.strictObject({ error: z.enum(['quotes_open', 'closed']) }).safeParse(value)
  if (refused.success) return refused.data.error
  return MarketQuote.nullable().parse(value)
}
// Saved data or an open purchase an offer would name for free. A priced offer is discarded
// with its savepoint, so nobody can confirm it.
export async function reuse(tx: Tx, s: Scope, plan: Plan) {
  try {
    return await tx.transaction(async (sp) => {
      const found = await offer(sp, s, plan)
      return found && typeof found === 'object' && (found.documentId || found.pending)
        ? found
        : sp.rollback()
    })
  } catch (error) {
    if (error instanceof TransactionRollbackError) return undefined
    throw error
  }
}
// The saved list each of these link plans would reuse, in their order.
export async function reusable(tx: Tx, s: Scope, plans: readonly Plan[]) {
  const found = new Map<number, string | null>()
  if (plans.length) {
    const result = await tx.execute(
      sql`SELECT place,document_id FROM jobs.reusable_lists(${s.site},${JSON.stringify(plans)}::jsonb)`,
    )
    const Row = z.object({ place: z.int(), document_id: z.string().nullable() })
    for (const row of z.array(Row).parse(result.rows)) found.set(row.place, row.document_id)
  }
  return plans.map((_, at) => found.get(at + 1) ?? null)
}
export async function request(tx: Tx, s: Scope, id: string, hash: string) {
  const result = await tx.execute(
    sql`SELECT jobs.lock_market_request(${s.site},${id},${hash}) AS result`,
  )
  return z
    .strictObject({ plan: Plan, replay: z.boolean(), denied: z.boolean() })
    .nullable()
    .parse(result.rows[0]?.result)
}
export async function accept(tx: Tx, s: Scope, { bundle, ...consent }: ConfirmMarket) {
  const result = await tx.execute(
    sql`SELECT jobs.accept_market(${s.site},${JSON.stringify(consent)}::jsonb) AS result`,
  )
  const state = z.enum(['accepted', 'conflict', 'denied']).parse(result.rows[0]?.result)
  // Only how the list shows it. A full bundle leaves the order on its own.
  if (bundle && state === 'accepted')
    await tx.execute(sql`SELECT jobs.bundle_market(${s.site},${consent.id},${bundle.id},${bundle.kind})`)
  return state
}
export const Message = z.strictObject({
  v: z.literal(1),
  id: z.uuid(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
})
export async function enqueue(
  tx: Tx,
  queue: Database['queue'],
  s: Pick<Scope, 'site' | 'org'>,
  id: string,
) {
  const message = Message.parse({ v: 1, id, workspaceId: s.site, organizationId: s.org })
  if ((await queue.send(marketQueue, message, { id, db: fromDrizzle(tx, sql) })) !== id)
    throw new Error('Missing market delivery')
}
export async function due(db: Database, scope: string | undefined) {
  return db.process(async (tx) =>
    z
      .array(z.strictObject({ id: z.uuid() }))
      .parse((await tx.execute(sql`SELECT id FROM jobs.market_due(${scope ?? null})`)).rows),
  )
}
const Claim = z.strictObject({
  id: z.uuid(),
  generation: z.int().positive(),
  lookup: z.boolean(),
  sentAt: z.int().positive().nullable(),
  plan: Plan,
})
export async function claim(db: Database, id: string, scope: string | null) {
  return db.process(async (tx) =>
    Claim.nullable().parse(
      (await tx.execute(sql`SELECT jobs.market_claim(${id},${scope}) AS value`)).rows[0]?.value,
    ),
  )
}
export async function authorizeDispatch(db: Database, id: string, generation: number) {
  return db.process(
    async (tx) =>
      (await tx.execute(sql`SELECT jobs.market_permitted(${id},${generation}) AS ok`)).rows[0]?.ok ===
      true,
  )
}
type Result = {
  chargedCents: number
  externalUsd?: string | undefined
  taskId?: string | undefined
  backlinkRows?: BacklinkRows | undefined
  documentId?: string
  token?: string
  body?: unknown
}
function receipt(id: string, result?: Result) {
  const evidence = result
    ? JSON.stringify({
        id,
        chargedCents: result.chargedCents,
        externalUsd: result.externalUsd,
        taskId: result.taskId,
        backlinkRows: result.backlinkRows,
      })
    : null
  return sql`${evidence}::jsonb,${result?.documentId ?? null},${result?.token ?? null},${result?.body ? JSON.stringify(result.body) : null}::jsonb`
}
// The reason of a failure is stored in the same transaction, once. Without it
// a process that ends in between would leave a failed order nobody can explain.
export async function finish(
  db: Database,
  id: string,
  generation: number,
  outcome: 'pending' | 'failed' | 'complete',
  result?: Result,
  reason?: string,
  kept?: { day: string; answer: unknown },
) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT jobs.market_finish(${id},${generation},${outcome},${receipt(id, result)}) AS ok`,
    )
    if (rows[0]?.ok !== true) return false
    if (reason) await tx.execute(sql`SELECT jobs.market_failure(${id},${reason})`)
    if (kept)
      await tx.execute(
        sql`SELECT jobs.keep_market_answer(${id},${kept.day}::date,${JSON.stringify(kept.answer)}::jsonb)`,
      )
    return true
  })
}

// Ends an order for domain data or keywords that Crawl Foundry closed without a
// purchase. Frees its money once.
export async function unbought(db: Database, id: string, generation: number) {
  return db.process(
    async (tx) =>
      (await tx.execute(sql`SELECT jobs.close_unbought(${id},${generation}) AS ok`)).rows[0]?.ok ===
      true,
  )
}

// The supplier failed and stated a cost of zero. The order tries again later or,
// after the third time, ends unbought.
export async function retry(db: Database, id: string, generation: number) {
  return db.process(
    async (tx) =>
      (await tx.execute(sql`SELECT jobs.retry_market_order(${id},${generation}) AS ok`)).rows[0]?.ok ===
      true,
  )
}

// Paid answers we could not read are kept for 30 days and read again once per start.
const Kept = Claim.pick({ id: true, sentAt: true, plan: true })
  .extend({ day: z.iso.date(), answer: z.unknown() })
  .nullable()
export async function keptAnswer(db: Database, scope: string, before: number) {
  return db.process(async (tx) =>
    Kept.parse(
      (await tx.execute(sql`SELECT jobs.market_answer_due(${scope},${before}) AS value`)).rows[0]
        ?.value ?? null,
    ),
  )
}
export async function deliverAnswer(db: Database, id: string, scope: string, result: Result) {
  return db.process(
    async (tx) =>
      (
        await tx.execute(
          sql`SELECT jobs.deliver_market_answer(${id},${scope},${receipt(id, result)}) AS ok`,
        )
      ).rows[0]?.ok === true,
  )
}

// Records the operator notice of a failed order in the activity of its organization,
// once per reason and UTC day (operator_notice.sql). Null unless the order failed
// with this reason. operator is the address of the installation's operator.
const Notice = z
  .strictObject({
    reason: z.string().min(1).max(40),
    day: z.iso.date(),
    operator: z.string().max(254).nullable(),
  })
  .nullable()
export async function notice(tx: Tx, id: string, reason: string) {
  return Notice.parse(
    (await tx.execute(sql`SELECT jobs.market_notice(${id},${reason}) AS value`)).rows[0]?.value ?? null,
  )
}

// The free account check got no answer. The first report of an outage pauses every
// unsent order and returns whom to tell. Any later answer ends the pause.
const Outage = z
  .strictObject({ since: z.int().positive(), operator: z.string().max(254).nullable() })
  .nullable()
export async function supplierDown(tx: Tx, id: string) {
  return Outage.parse(
    (await tx.execute(sql`SELECT jobs.supplier_down(${id}) AS value`)).rows[0]?.value ?? null,
  )
}
export async function supplierUp(db: Database) {
  return db.process(
    async (tx) => (await tx.execute(sql`SELECT jobs.supplier_up() AS ok`)).rows[0]?.ok === true,
  )
}

export async function reviews(db: Database, scope: string) {
  return db.process(async (tx) =>
    z
      .array(z.strictObject({ id: z.uuid() }))
      .parse((await tx.execute(sql`SELECT id FROM jobs.market_reviews(${scope})`)).rows),
  )
}
export async function review(db: Database, id: string, scope: string) {
  return db.process(async (tx) =>
    Claim.pick({ id: true, sentAt: true, plan: true })
      .transform((item) => ({ ...item, generation: null, lookup: true }))
      .nullable()
      .parse((await tx.execute(sql`SELECT jobs.market_review(${id},${scope}) AS value`)).rows[0]?.value),
  )
}
export async function reconcile(
  db: Database,
  id: string,
  scope: string,
  result: Result,
  reason?: string,
) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT jobs.market_reconcile(${id},${scope},${receipt(id, result)}) AS ok`,
    )
    if (rows[0]?.ok !== true) return false
    if (reason) await tx.execute(sql`SELECT jobs.market_failure(${id},${reason})`)
    return true
  })
}
