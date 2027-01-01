import { sql } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  LocalVolumeFailure,
  localVolumeLimit,
  LocalVolumeOrder,
  type ConfirmLocalVolume,
  type LocalVolumeRow,
} from '@crawlfoundry/contracts/local-volume'
import { DecimalAmount, WalletTerms } from '@crawlfoundry/contracts/order-money'
import { Preferences } from '@crawlfoundry/contracts/settings'
import type { Database, Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { localVolumeQueue } from './queue.ts'

export { townOf } from './keyword-local.ts'

// What an order froze about its price (jobs.local_volume_order.plan). Never keywords or places.
export const Plan = z.strictObject({
  linked: z.literal(true).optional(),
  channel: z.enum(['selfhost', 'cloud', 'connect']),
  simulated: z.boolean(),
  grantId: z.uuid(),
  scope: z.string().regex(/^[a-f0-9]{64}$/),
  priceVersion: z.int().positive(),
  maximumCents: z.int().positive(),
  dailyBudgetCents: z.int().positive(),
  validUntil: z.int().positive(),
  pricing: z.strictObject({ externalUsd: DecimalAmount, eurPerUsd: DecimalAmount }),
  wallet: WalletTerms.optional(),
})
export type Plan = z.infer<typeof Plan>
const Item = z.strictObject({ key: z.string(), phrase: z.string() })

const Offer = z.strictObject({
  id: z.uuid().nullable(),
  ordered: z.int().nonnegative(),
  stored: z.int().nonnegative(),
  storedSince: z.int().positive().nullable(),
  waiting: z.int().nonnegative(),
  waitingPhrases: z.array(z.string()),
  rest: z.int().nonnegative(),
  maximumCents: z.int().nonnegative(),
  availableCents: z.int().nonnegative().nullable(),
  short: z.enum(['balance', 'limit']).nullable(),
  busy: z.boolean(),
  expiresAt: z.int().positive(),
})
export async function closed(tx: Tx, plan: Plan) {
  const { rows } = await tx.execute(
    sql`SELECT jobs.local_volume_closed(${JSON.stringify(plan)}::jsonb) AS closed`,
  )
  return rows[0]?.closed !== false
}
type Target = { market: string; language: string; place: number }
// phrases: the most searched one first, each key once. The first 1000 that are still open are offered.
export async function offer(
  tx: Tx,
  s: Scope,
  terms: Target & { plan: Plan; refresh: boolean; phrases: z.infer<typeof Item>[] },
) {
  const result = await tx.execute(
    sql`SELECT jobs.offer_local_volume(${s.site},${JSON.stringify(terms)}::jsonb) AS value`,
  )
  const value = result.rows[0]?.value
  const refused = z.strictObject({ error: z.enum(['place', 'closed', 'quotes_open']) }).safeParse(value)
  return refused.success ? refused.data : Offer.parse(value)
}
export async function request(tx: Tx, s: Scope, id: string, hash: string) {
  const result = await tx.execute(
    sql`SELECT jobs.lock_local_volume_request(${s.site},${id},${hash}) AS value`,
  )
  return z
    .strictObject({ plan: Plan, replay: z.boolean(), denied: z.boolean() })
    .nullable()
    .parse(result.rows[0]?.value ?? null)
}
export async function accept(tx: Tx, s: Scope, consent: ConfirmLocalVolume) {
  const result = await tx.execute(
    sql`SELECT jobs.accept_local_volume(${s.site},${JSON.stringify(consent)}::jsonb) AS value`,
  )
  return z.enum(['accepted', 'conflict', 'denied']).parse(result.rows[0]?.value)
}
export const Message = z.strictObject({
  v: z.literal(1),
  id: z.uuid(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
})
export type Identity = Pick<z.infer<typeof Message>, 'workspaceId' | 'organizationId'>
export async function enqueue(tx: Tx, queue: Database['queue'], s: Scope, id: string) {
  const message = Message.parse({ v: 1, id, workspaceId: s.site, organizationId: s.org })
  if ((await queue.send(localVolumeQueue, message, { id, db: fromDrizzle(tx, sql) })) !== id)
    throw new Error('Missing local volume delivery')
}

const Stored = LocalVolumeOrder.omit({ place: true }).extend({
  place: z.strictObject({
    code: z.int(),
    name: z.string(),
    kind: z.string(),
    label: z.string().nullable(),
  }),
})
export async function orders(tx: Tx, s: Scope, id?: string) {
  const { rows } = await tx.execute(
    sql`SELECT value FROM jobs.local_volume_orders(${s.site},${id ?? null}) value`,
  )
  return rows.map((row) => Stored.parse(row.value))
}

// The worker. scope is the supplier account, only as a hash. Without one, only orders
// whose time is up are ended, nothing is sent and no receipt is looked for.
export async function due(db: Database, scope: string | undefined) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(sql`SELECT id FROM jobs.local_volume_due(${scope ?? null})`)
    return rows.map((row) => z.uuid().parse(row.id))
  })
}
const Claim = z.strictObject({
  id: z.uuid(),
  generation: z.int().positive(),
  workspaceId: WorkspaceId,
  organizationId: OrganizationId,
  plan: Plan,
  market: Preferences.shape.market,
  language: z.string(),
  place: z.int().positive(),
  ordered: z.int().positive().max(localVolumeLimit),
  // Set: it left before, so only a receipt can tell what happened.
  sentAt: z.int().positive().nullable(),
  phrases: z.array(Item),
})
export type Claim = z.infer<typeof Claim>
export async function claim(db: Database, id: string, scope: string | undefined) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT jobs.claim_local_volume(${id},${scope ?? null}) AS value`,
    )
    return Claim.nullable().parse(rows[0]?.value ?? null)
  })
}
type Held = Pick<Claim, 'id' | 'generation'>
// True once, right before the call leaves.
export async function dispatch(db: Database, { id, generation }: Held) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(sql`SELECT jobs.dispatch_local_volume(${id},${generation}) AS ok`)
    return rows[0]?.ok === true
  })
}
export type Receipt = { taskId: string; externalUsd: string }
export async function save(
  db: Database,
  { id, generation }: Held,
  receipt: Receipt,
  values: LocalVolumeRow[],
) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT jobs.save_local_volume(${id},${generation},${JSON.stringify(receipt)}::jsonb,${JSON.stringify(values)}::jsonb) AS ok`,
    )
    return rows[0]?.ok === true
  })
}
export type Settlement =
  | { outcome: 'waiting'; answer?: string }
  | { outcome: 'refused'; reason: LocalVolumeFailure }
  | { outcome: 'lost'; receipt: Receipt; answer?: string }
// late: the receipt reached an order that was already settled without one.
export async function settle(db: Database, { id, generation }: Held, result: Settlement) {
  const reason = result.outcome === 'refused' ? LocalVolumeFailure.parse(result.reason) : null
  const receipt = result.outcome === 'lost' ? JSON.stringify(result.receipt) : null
  const answer = result.outcome === 'refused' ? null : (result.answer ?? null)
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT jobs.settle_local_volume(${id},${generation},${result.outcome},${reason},${receipt}::jsonb,${answer}) AS value`,
    )
    return z
      .enum(['done', 'late'])
      .nullable()
      .parse(rows[0]?.value ?? null)
  })
}

// Paid answers we could not read. Each is tried once after every start.
const Kept = Claim.pick({ id: true, language: true, place: true, phrases: true })
  .extend({ answer: z.string(), sentAt: Claim.shape.sentAt.unwrap() })
  .nullable()
export async function keptAnswer(db: Database, before: number) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(sql`SELECT jobs.local_volume_answer_due(${before}) AS value`)
    return Kept.parse(rows[0]?.value ?? null)
  })
}
export async function deliverAnswer(
  db: Database,
  id: string,
  receipt: Receipt,
  values: LocalVolumeRow[],
) {
  return db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT jobs.deliver_local_volume_answer(${id},${JSON.stringify(receipt)}::jsonb,${JSON.stringify(values)}::jsonb) AS ok`,
    )
    return rows[0]?.ok === true
  })
}

const Notice = z
  .strictObject({ reason: z.string(), day: z.iso.date(), operator: z.string().nullable() })
  .nullable()
export async function notice(tx: Tx, id: string, reason: string) {
  const { rows } = await tx.execute(sql`SELECT jobs.local_volume_notice(${id},${reason}) AS value`)
  return Notice.parse(rows[0]?.value ?? null)
}
