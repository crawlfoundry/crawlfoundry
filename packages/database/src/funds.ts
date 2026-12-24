import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { AvailableBalance, Funds } from '@crawlfoundry/contracts/funds'
import type { Scope } from './access.ts'
import { StorageError, type Tx } from './connection.ts'

export async function readBalance(tx: Tx, id: OrganizationId) {
  const result = await tx.execute(sql`SELECT billing.available(${id}) AS value`)
  const value = result.rows[0]?.value
  if (value == null) throw new StorageError('forbidden')
  const balance = AvailableBalance.parse(value)
  if (balance.organizationId !== id) throw new StorageError('forbidden')
  return balance
}

const Cover = z.strictObject({
  // Nothing was ever paid into this organization.
  opened: z.boolean(),
  // Null for people who may buy but do not see the billing.
  availableCents: z.int().nonnegative().nullable(),
  coveredCents: z.int().nonnegative(),
})
// How much of a price the organization's balance covers, for whoever may buy.
export async function purchaseCover(tx: Tx, s: Scope, neededCents: number) {
  const result = await tx.execute(
    sql`SELECT billing.purchase_cover(${s.site},${neededCents}::bigint) AS value`,
  )
  return Cover.parse(result.rows[0]?.value)
}

// The provider account belongs to the operator. Only people with billing access
// in an organization the operator runs may see what is left on it.
export async function supplierBalanceVisible(tx: Tx, id: OrganizationId) {
  const result = await tx.execute(sql`SELECT billing.supplier_balance_visible(${id}) AS value`)
  return result.rows[0]?.value === true
}

export async function readFunds(tx: Tx, id: OrganizationId): Promise<Funds> {
  const result = await tx.execute(sql`SELECT billing.funds(${id}) AS value`)
  const value = result.rows[0]?.value
  if (value == null) throw new StorageError('forbidden')
  const funds = Funds.parse(value)
  if (funds.organizationId !== id) throw new StorageError('forbidden')
  return funds
}
