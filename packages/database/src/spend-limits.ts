import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { DiscoveryLimit } from '@crawlfoundry/contracts/keyword-discovery'
import { PurchaseLimit } from '@crawlfoundry/contracts/order-money'
import type { Scope } from './access.ts'
import { StorageError, type Tx, type Database } from './connection.ts'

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

export const PurchaseRoom = z.strictObject({
  limit: PurchaseLimit.nullable(),
  limits: z.array(DiscoveryLimit),
  blocked: z.boolean(),
})

export async function purchase(tx: Tx, s: Scope, price: number, feature = '') {
  const result = await tx.execute(
    sql`SELECT billing.purchase_limits(${s.site},${feature},${price}::integer) AS value`,
  )
  const value = result.rows[0]?.value
  if (value == null) throw new StorageError('forbidden')
  return PurchaseRoom.parse(value)
}
