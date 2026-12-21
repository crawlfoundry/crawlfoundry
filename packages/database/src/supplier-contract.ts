import type { SupplierScope } from '@crawlfoundry/contracts/supplier-contract'
import type { Client } from 'pg'
import { z } from 'zod'

// Only the operator's scope and the locally calculated proof digest enter SQL.
export async function recordSupplierContract(
  db: Client,
  a: z.infer<typeof SupplierScope>,
  proof: string,
) {
  const result = await db.query<{ id: string }>(
    `
    INSERT INTO billing.supplier_contract(epoch,mode,organization_id,workspace_id,supplier,
      account_hash,channel,product,recipient,reference,evidence_hash,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [
      a.epoch,
      a.mode,
      a.organizationId,
      a.workspaceId,
      a.supplier,
      a.accountHash,
      a.channel,
      a.product,
      a.recipient,
      a.reference,
      proof,
      a.expiresAt,
    ],
  )
  return z.uuid().parse(result.rows[0]?.id)
}

export async function revokeSupplierContract(db: Client, epoch: string, id: string) {
  const result = await db.query(
    `UPDATE billing.supplier_contract
    SET revoked_at=floor(extract(epoch FROM clock_timestamp())*1000)
    WHERE epoch=$1 AND id=$2 AND revoked_at IS NULL`,
    [z.uuid().parse(epoch), z.uuid().parse(id)],
  )
  return result.rowCount === 1
}
