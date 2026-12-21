import { sql } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { MarketPlan as Plan, type MarketSelection } from '@crawlfoundry/contracts/market-library'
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
  if (z.strictObject({ error: z.literal('quotes_open') }).safeParse(value).success)
    return 'quotes_open' as const
  return MarketQuote.nullable().parse(value)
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
export async function accept(tx: Tx, s: Scope, consent: ConfirmMarket) {
  const result = await tx.execute(
    sql`SELECT jobs.accept_market(${s.site},${JSON.stringify(consent)}::jsonb) AS result`,
  )
  return z.enum(['accepted', 'conflict', 'denied']).parse(result.rows[0]?.result)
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
export async function due(db: Database) {
  return db.process(async (tx) =>
    z
      .array(z.strictObject({ id: z.uuid() }))
      .parse((await tx.execute(sql`SELECT id FROM jobs.market_due()`)).rows),
  )
}
const Claim = z.strictObject({
  id: z.uuid(),
  generation: z.int().positive(),
  lookup: z.boolean(),
  sentAt: z.int().positive().nullable(),
  plan: Plan,
})
export async function claim(db: Database, id: string, scope: string) {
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
      })
    : null
  return sql`${evidence}::jsonb,${result?.documentId ?? null},${result?.token ?? null},${result?.body ? JSON.stringify(result.body) : null}::jsonb`
}
export async function finish(
  db: Database,
  id: string,
  generation: number,
  outcome: 'pending' | 'failed' | 'complete',
  result?: Result,
) {
  return db.process(
    async (tx) =>
      (
        await tx.execute(
          sql`SELECT jobs.market_finish(${id},${generation},${outcome},${receipt(id, result)}) AS ok`,
        )
      ).rows[0]?.ok === true,
  )
}

// The short reason of a failed order, set once after it closed.
export async function failure(db: Database, id: string, reason: string) {
  return db.process(
    async (tx) =>
      (await tx.execute(sql`SELECT jobs.market_failure(${id},${reason}) AS ok`)).rows[0]?.ok === true,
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
export async function reconcile(db: Database, id: string, scope: string, result: Result) {
  return db.process(
    async (tx) =>
      (await tx.execute(sql`SELECT jobs.market_reconcile(${id},${scope},${receipt(id, result)}) AS ok`))
        .rows[0]?.ok === true,
  )
}
