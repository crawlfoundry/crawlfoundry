import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { Keyword, KeywordId } from '@crawlfoundry/contracts/keywords'
import {
  KeywordDelivery,
  OrderPlan,
  OrderState,
  type RateCard,
} from '@crawlfoundry/contracts/keyword-orders'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import type { ConnectProof } from '@crawlfoundry/contracts/connect'
import type { Database } from './connection.ts'

const Subject = z.strictObject({ id: KeywordId, tag: z.string().regex(/^[a-f0-9]{64}$/) })
export type Subject = z.infer<typeof Subject>
const time = z.int().positive()
const Claim = z.strictObject({
  plan: OrderPlan,
  generation: z.int().positive(),
  allowed: z.boolean(),
  now: time,
  checks: z.int().nonnegative(),
  sentAt: time.nullable(),
  tags: z.array(Subject).max(100).nullable(),
  targets: z.array(Keyword).max(100),
  domain: WebsiteDomain.nullable(),
  result: z.unknown(),
  receipt: z.unknown(),
})
export type Claim = z.infer<typeof Claim>
export type Update = {
  action: 'ready' | 'waiting' | 'blocked' | 'acceptance_unknown'
  proof: unknown
  progress: unknown
  readings: unknown[]
}

const identity = (job: KeywordDelivery) => sql`${job.id},${job.workspaceId},${job.organizationId}`
export function claim(db: Database, job: KeywordDelivery, rates?: RateCard) {
  return db.process(async (tx) => {
    const r = await tx.execute(
      sql`SELECT jobs.claim_keyword_order(${identity(job)},${asJson(rates ?? null)}::jsonb) AS value`,
    )
    return Claim.nullable().parse(r.rows[0]?.value)
  })
}

export function dispatch(
  db: Database,
  job: KeywordDelivery,
  generation: number,
  rates: RateCard,
  tags: Subject[],
) {
  return db.process(async (tx) => {
    const r = await tx.execute(sql`SELECT jobs.dispatch_keyword_order(${identity(job)},${generation},
     ${JSON.stringify(rates)}::jsonb,${JSON.stringify(tags)}::jsonb)::float8 AS value`)
    return time.nullable().parse(r.rows[0]?.value)
  })
}
export function canPoll(db: Database, job: KeywordDelivery, generation: number) {
  return db.process(async (tx) => {
    const r = await tx.execute(
      sql`SELECT jobs.keyword_poll_allowed(${identity(job)},${generation}) AS ok`,
    )
    return r.rows[0]?.ok === true
  })
}
const asJson = (v: unknown) => (v === null ? null : JSON.stringify(v))
export function save(
  db: Database,
  job: KeywordDelivery,
  generation: number,
  { action, proof, progress, readings }: Update,
  remote?: ConnectProof,
) {
  return db.process(async (tx) => {
    if (remote) {
      const recorded = await tx.execute(
        sql`SELECT billing.connect_record(${identity(job)},${generation},${JSON.stringify(remote)}::jsonb) AS ok`,
      )
      if (recorded.rows[0]?.ok !== true) return null
    }
    const r =
      await tx.execute(sql`SELECT jobs.save_keyword_order(${identity(job)},${generation},${action},
    ${asJson(proof)}::jsonb,${asJson(progress)}::jsonb,${asJson(readings)}::jsonb) AS state`)
    if (remote && !r.rows[0]?.state) throw new Error('Expired Connect receipt fence')
    return OrderState.nullable().parse(r.rows[0]?.state)
  })
}
export function due(db: Database, rates?: RateCard) {
  return db.process(async (tx) => {
    const r = await tx.execute(
      sql`SELECT jobs.due_keyword_orders(${asJson(rates ?? null)}::jsonb) AS items`,
    )
    return z.array(KeywordDelivery).max(10).parse(r.rows[0]?.items)
  })
}

// Terminal direct orders have a separate, read-only delivery lease. Never
// hand this claim to dispatch() or the payment settlement path.
const Redelivery = Claim.pick({
  plan: true,
  generation: true,
  now: true,
  targets: true,
  receipt: true,
}).extend({
  sentAt: time,
  tags: z.array(Subject).min(1).max(100),
  domain: WebsiteDomain,
  missing: z.array(KeywordId).max(100),
  adjusted: z.record(z.uuid(), DecimalAmount),
})
export type Redelivery = z.infer<typeof Redelivery>

export function redelivery(db: Database, job: KeywordDelivery, profile: string, rates: RateCard) {
  const access = sql`${identity(job)},${profile},${JSON.stringify(rates)}::jsonb`
  return {
    claim: (review = false) =>
      db.process(async (tx) => {
        const r = await tx.execute(sql`SELECT jobs.claim_redelivery(${access},${review}) AS value`)
        return Redelivery.nullable().parse(r.rows[0]?.value)
      }),
    allowed: (generation: number) =>
      db.process(async (tx) => {
        const r = await tx.execute(sql`SELECT jobs.redelivery_allowed(${access},${generation}) AS ok`)
        return r.rows[0]?.ok === true
      }),
    save: (generation: number, items: unknown[], proof: unknown[] = []) =>
      db.process(async (tx) => {
        const r = await tx.execute(
          sql`SELECT jobs.save_redelivery(${access},${generation},${JSON.stringify(items)}::jsonb,${JSON.stringify(proof)}::jsonb) AS counts`,
        )
        const count = z.int().min(0).max(100)
        return z
          .strictObject({ saved: count, partial: count, adjusted: count })
          .nullable()
          .parse(r.rows[0]?.counts)
      }),
  }
}
