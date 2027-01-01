import { sql } from 'drizzle-orm'
import { MonthlyUsage, BillingRequest } from '@crawlfoundry/contracts/billing-report'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { StorageError, type Tx } from './connection.ts'

const Usage = MonthlyUsage.extend({ markupBps: BillingRequest.shape.markupBps })

export async function monthlyUsage(tx: Tx, id: OrganizationId, { customerId, month }: BillingRequest) {
  const result = await tx.execute(
    sql`SELECT billing.monthly_usage(${id},${customerId},${month}) AS value`,
  )
  const value = result.rows[0]?.value
  if (value == null) throw new StorageError('forbidden')
  const usage = Usage.parse(value)
  if (usage.organizationId !== id || usage.customer.id !== customerId)
    throw new StorageError('forbidden')
  return usage
}
