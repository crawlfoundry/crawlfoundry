import { sql } from 'drizzle-orm'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { AvailableBalance, Funds } from '@crawlfoundry/contracts/funds'
import { StorageError, type Tx } from './connection.ts'

export async function readBalance(tx: Tx, id: OrganizationId) {
  const result = await tx.execute(sql`SELECT billing.available(${id}) AS value`)
  const value = result.rows[0]?.value
  if (value == null) throw new StorageError('forbidden')
  const balance = AvailableBalance.parse(value)
  if (balance.organizationId !== id) throw new StorageError('forbidden')
  return balance
}

export async function readFunds(tx: Tx, id: OrganizationId): Promise<Funds> {
  const result = await tx.execute(sql`SELECT billing.funds(${id}) AS value`)
  const value = result.rows[0]?.value
  if (value == null) throw new StorageError('forbidden')
  const funds = Funds.parse(value)
  if (funds.organizationId !== id) throw new StorageError('forbidden')
  return funds
}
