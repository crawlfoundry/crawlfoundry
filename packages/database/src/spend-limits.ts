import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Database } from './connection.ts'

// Closes ended calendar months of monthly money limits. Idempotent and safe to
// run from several workers: each budget is rolled under its row lock.
export async function rollPeriods(db: Database) {
  return db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT billing.roll_periods() AS rolled`)
    return z.coerce
      .number()
      .int()
      .parse(result.rows[0]?.rolled ?? 0)
  })
}
