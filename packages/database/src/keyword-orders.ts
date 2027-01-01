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
import { StorageError, type Tx, type Database } from './connection.ts'
import type { Scope } from './access.ts'
import { keywordQueue } from './queue.ts'

// Both the payer and the license recipient come from the bound workspace.
// The supplied card is the server's current tariff for this installation.
export async function cloudEnabled(
  tx: Tx,
  scope: Scope,
  rates: RateCard,
  profile: string,
  product: 'keywordMetrics' | 'organic' | 'area' | 'areaMaps',
) {
  if (
    rates.channel !== 'cloud' ||
    rates.simulated ||
    rates.connectTest ||
    rates.direct ||
    rates.priceVersion < 2 ||
    rates.validUntil <= Date.now()
  )
    return false
  const result = await tx.execute(sql`SELECT billing.cloud_keyword_enabled(
    ${scope.site},${scope.org},${rates.accountId},${rates.priceVersion},${profile},${product}) AS ok`)
  return result.rows[0]?.ok === true
}

// Check the authenticated offer without disclosing the payer's balance
// to a keyword manager lacking billing permissions.
export async function cloudAffordable(tx: Tx, scope: Scope, id: OrderId, maximumCents: number) {
  const result = await tx.execute(sql`SELECT billing.cloud_metrics_affordable(
    ${scope.site},${scope.org},${id},${maximumCents}) AS ok`)
  return result.rows[0]?.ok === true
}

// Unlike work.canPoll, this only authorizes an invoice lookup for a
// previously dispatched operation. It grants no right to submit or publish.
export function cloudReview(
  db: Database,
  job: KeywordDelivery,
  generation: number,
  profile: string,
): Promise<'receipt_only' | 'denied'> {
  return db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT jobs.cloud_metrics_review(
      ${job.id},${job.workspaceId},${job.organizationId},${generation},${profile}) AS ok`)
    return result.rows[0]?.ok === true ? 'receipt_only' : 'denied'
  })
}

// Bind only transactions on the keyword routes. A pooled connection never
// carries the previous request's account to a different profile or workspace.
export function withProfile(
  db: Database,
  scope: string,
  channel: RateCard['channel'],
  grant?: string,
  authorize?: () => Promise<{ deadline: number; online: boolean; valid: () => boolean } | undefined>,
): Database {
  const active = grant
    ? sql`CASE WHEN billing.connect_enabled(NULL,${grant}) THEN ${scope} ELSE '' END`
    : sql`${scope}`
  // Authorize once before opening a connection, including when a transaction
  // is retried. PostgreSQL rechecks the deadline on use.
  const prepare = async () => {
    const proof = await authorize?.()
    const access =
      proof && grant
        ? JSON.stringify({ deadline: proof.deadline, online: proof.online, grant_id: grant })
        : '{}'
    return async <T>(tx: Tx, run: (tx: Tx) => Promise<T>) => {
      await tx.execute(sql`SELECT set_config('cf.keyword_scope',${active},true),
      set_config('cf.keyword_channel',${channel},true),
      set_config('cf.connect_access',${access},true)`)
      const value = await run(tx)
      if (proof && !proof.valid()) throw new StorageError('forbidden')
      return value
    }
  }
  const prepareRead = async (): Promise<Database['read']> => {
    const execute = await prepare()
    return (actor, run) => db.read(actor, (tx) => execute(tx, run))
  }
  return {
    ...db,
    ...(authorize ? { prepareRead } : {}),
    read: async (actor, run) => (await prepareRead())(actor, run),
    write: async (actor, run) => {
      if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new StorageError('forbidden')
      const execute = await prepare()
      return db.write(actor, (tx, queue) => execute(tx, () => run(tx, queue)))
    },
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
    .array(
      z.strictObject({ id: KeywordId, at: z.int().positive(), fetchedAt: z.int().positive().nullish() }),
    )
    .max(100)
    .parse(result.rows[0]?.items)
  const pending = z
    .array(z.string().regex(/^[0-9a-f]{64}$/))
    .max(100)
    .parse(result.rows[0]?.pending)
  return { measured: new Map(items.map((item) => [item.id, item])), pending: new Set(pending) }
}
// The orders behind keyword_pending, so that somebody who waits can follow them.
export async function pendingOrders(tx: Tx, s: Scope, scope: string, metrics: boolean, keys: string[]) {
  const result = await tx.execute(
    sql`SELECT jobs.keyword_pending_orders(${s.site},${scope},${metrics},${sql.param(keys)}::text[]) AS ids`,
  )
  return z.array(OrderId).max(50).parse(result.rows[0]?.ids)
}
// Keywords whose known position a measurement of this depth could miss. Only
// these can cause a second measurement. A keyword with an open doubt cannot.
export async function vulnerable(
  tx: Tx,
  site: string,
  ids: readonly string[],
  scope: string,
  channel: RateCard['channel'],
  depth: number,
): Promise<ReadonlySet<KeywordId>> {
  if (!ids.length) return new Set()
  const result = await tx.execute(
    sql`SELECT data.rank_recheck_candidates(${site},${sql.param(ids)}::uuid[],${scope},${channel},${depth}) AS id`,
  )
  return new Set(result.rows.map((row) => KeywordId.parse(row.id)))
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

export async function enqueue(
  tx: Tx,
  queue: Database['queue'],
  message: KeywordDelivery,
  delaySeconds?: number,
) {
  const queued = await queue.send(keywordQueue, message, {
    id: message.id,
    db: fromDrizzle(tx, sql),
    ...(delaySeconds ? { startAfter: delaySeconds } : {}),
  })
  if (queued !== message.id) throw new Error('Keyword delivery was not recorded')
}
