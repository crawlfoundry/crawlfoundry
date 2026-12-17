import { sql } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import {
  KeywordDelivery,
  KeywordAvailability,
  KeywordOrder,
  OrderPlan,
  type ConfirmOrder,
  OrderId,
  type QuoteRequest,
  type RateCard,
} from '@crawlfoundry/contracts/keyword-orders'
import type { Tx, Database } from './connection.ts'
import type { Scope } from './access.ts'
import { keywordQueue } from './queue.ts'

// Bind only transactions on the keyword routes. A pooled connection never
// carries the previous request's account to a different profile or workspace.
export function withProfile(
  db: Database,
  scope: string,
  channel: RateCard['channel'],
  grant?: string,
): Database {
  const active = grant
    ? sql`CASE WHEN billing.connect_enabled(NULL,${grant}) THEN ${scope} ELSE '' END`
    : sql`${scope}`
  const bind = (tx: Tx) =>
    tx.execute(sql`SELECT set_config('cf.keyword_scope',${active},true),
    set_config('cf.keyword_channel',${channel},true)`)
  return {
    ...db,
    read: (actor, run) =>
      db.read(actor, async (tx) => {
        await bind(tx)
        return run(tx)
      }),
    write: (actor, run) =>
      db.write(actor, async (tx, queue) => {
        await bind(tx)
        return run(tx, queue)
      }),
  }
}

// Binds the profile that is current when each transaction starts, so a
// changed installation profile applies without a restart.
export function withDynamicProfile(
  db: Database,
  profile: () => { scope: string; channel: RateCard['channel']; grant?: string } | undefined,
): Database {
  const bind = (tx: Tx) => {
    const current = profile()
    if (!current) return Promise.resolve()
    const active = current.grant
      ? sql`CASE WHEN billing.connect_enabled(NULL,${current.grant}) THEN ${current.scope} ELSE '' END`
      : sql`${current.scope}`
    return tx.execute(sql`SELECT set_config('cf.keyword_scope',${active},true),
    set_config('cf.keyword_channel',${current.channel},true)`)
  }
  return {
    ...db,
    read: (actor, run) =>
      db.read(actor, async (tx) => {
        await bind(tx)
        return run(tx)
      }),
    write: (actor, run) =>
      db.write(actor, async (tx, queue) => {
        await bind(tx)
        return run(tx, queue)
      }),
  }
}
export async function history(tx: Tx, s: Scope, id?: OrderId) {
  const result = await tx.execute(sql`SELECT jobs.keyword_history(${s.site},${id ?? null}) AS items`)
  return z
    .array(KeywordOrder)
    .max(id ? 1 : 30)
    .parse(result.rows[0]?.items)
}
export async function measured(
  tx: Tx,
  s: Scope,
  ids: KeywordId[],
  scope: string,
  channel: RateCard['channel'],
  criteria: Pick<QuoteRequest, 'kind' | 'depth'>,
  keys: string[] = [],
) {
  const metrics = criteria.kind === 'metrics'
  const result = await tx.execute(
    sql`SELECT jobs.keyword_measurements(${s.site},${sql.param(ids)}::uuid[],${scope},${channel},${metrics ? 'metrics' : 'serp'},${criteria.depth}) AS items,
      jobs.keyword_pending(${s.site},${scope},${metrics},${sql.param(keys)}::text[]) AS pending`,
  )
  const items = z
    .array(z.strictObject({ id: KeywordId, at: z.int().positive() }))
    .max(100)
    .parse(result.rows[0]?.items)
  const pending = z
    .array(z.string().regex(/^[0-9a-f]{64}$/))
    .max(100)
    .parse(result.rows[0]?.pending)
  return { measured: new Map(items.map((item) => [item.id, item.at])), pending: new Set(pending) }
}
export async function offer(tx: Tx, s: Scope, plan: OrderPlan) {
  const result = await tx.execute(
    sql`SELECT jobs.offer_keywords(${s.site},${JSON.stringify(plan)}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}
export async function availability(tx: Tx, s: Scope, ids: OrderId[]) {
  const result = await tx.execute(
    sql`SELECT offer_id AS id,availability FROM jobs.keyword_availability(${s.site},${sql.param(ids)}::uuid[])`,
  )
  const rows = z
    .array(z.strictObject({ id: OrderId, availability: KeywordAvailability }))
    .max(30)
    .parse(result.rows)
  return new Map(rows.map((row) => [row.id, row.availability]))
}
const Decision = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('pending'), plan: OrderPlan }),
  z.strictObject({ state: z.literal('replay') }),
  z.strictObject({ state: z.literal('denied') }),
])
export async function lockRequest(tx: Tx, s: Scope, order: OrderId, key: string, hash: string) {
  const result = await tx.execute(
    sql`SELECT jobs.lock_keyword_request(${s.site},${order},${key},${hash}) AS value`,
  )
  return Decision.nullable().parse(result.rows[0]?.value)
}
export async function decide(
  tx: Tx,
  s: Scope,
  queue: Database['queue'],
  key: string,
  input: ConfirmOrder,
  allow: boolean,
) {
  const result = await tx.execute(
    sql`SELECT jobs.accept_keywords(${s.site},${input.id},${key},${JSON.stringify(input)}::jsonb,${allow}) AS decision`,
  )
  const decision = z.enum(['denied', 'conflict', 'queued']).parse(result.rows[0]?.decision)
  if (decision === 'queued')
    await enqueue(
      tx,
      queue,
      KeywordDelivery.parse({
        v: 1,
        id: input.id,
        workspaceId: s.site,
        organizationId: s.org,
      }),
    )
  return decision
}

export async function enqueue(tx: Tx, queue: Database['queue'], message: KeywordDelivery) {
  const queued = await queue.send(keywordQueue, message, { id: message.id, db: fromDrizzle(tx, sql) })
  if (queued !== message.id) throw new Error('Keyword delivery was not recorded')
}
