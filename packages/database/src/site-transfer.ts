import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Organization } from '@crawlfoundry/contracts/organization'
import {
  SiteTransfers,
  SiteTransferResult,
  type SiteTransferChange,
} from '@crawlfoundry/contracts/site-transfer'
import type { Tx } from './connection.ts'

export async function list(tx: Tx, org: Organization) {
  const result = await tx.execute(
    sql`SELECT app.site_transfers(${org.organizationId},${org.accessRevision}) AS value`,
  )
  return SiteTransfers.parse(result.rows[0]?.value)
}

const Outcome = z.union([
  SiteTransfers.shape.ticket.unwrap().extend({ action: z.literal('issue') }),
  SiteTransferResult,
  z.strictObject({ error: z.enum(['not_found', 'conflict', 'limit_reached']) }),
])

export async function change(
  tx: Tx,
  org: Organization,
  command: Omit<SiteTransferChange, 'code'> & { code?: never },
  hash: string | null,
) {
  const result = await tx.execute(sql`SELECT app.site_transfer_change(${org.organizationId},
    ${org.accessRevision},${org.revision},${JSON.stringify(command)}::jsonb,${hash}) AS value`)
  return Outcome.parse(result.rows[0]?.value)
}
