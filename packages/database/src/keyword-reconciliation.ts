import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { Measurement, OrderId, type RateCard } from '@crawlfoundry/contracts/keyword-orders'
import type { Database } from './connection.ts'

const claim = z.strictObject({
  id: OrderId,
  kind: Measurement,
  generation: z.int().positive(),
  sentAt: z.int().positive(),
  tags: z
    .array(z.string().regex(/^[a-f0-9]{64}$/))
    .min(1)
    .max(100),
})
type Claim = z.infer<typeof claim>
type Entry = { id: string; tag: string; costUsd: string; status: string }

export function keywordReview(db: Database, scope: string, rates: RateCard) {
  const identity = sql`${scope},${JSON.stringify(rates)}::jsonb`
  const fence = (row: Claim) => sql`${row.id},${row.generation},${identity}`
  return {
    next: () =>
      db.process(async (tx) => {
        const r = await tx.execute(sql`SELECT jobs.claim_keyword_review(${identity}) AS value`)
        return claim.nullable().parse(r.rows[0]?.value)
      }),
    allowed: (row: Claim) =>
      db.process(async (tx) => {
        const r = await tx.execute(sql`SELECT jobs.keyword_review_allowed(${fence(row)}) AS ok`)
        return r.rows[0]?.ok === true
      }),
    apply: (row: Claim, entries: Entry[]) =>
      db.process(async (tx) => {
        const r = await tx.execute(
          sql`SELECT jobs.reconcile_keywords(${fence(row)},${JSON.stringify(entries)}::jsonb) AS ok`,
        )
        return r.rows[0]?.ok === true
      }),
  }
}
