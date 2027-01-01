import { sql } from 'drizzle-orm'
import type { Client } from 'pg'
import { z } from 'zod'
import { purchaseProducts, SupplierAgreement } from '@crawlfoundry/contracts/supplier-contract'
import type { Tx } from './connection.ts'

const hash = z.string().regex(/^[0-9a-f]{64}$/)
const channel = z.enum(['selfhost', 'cloud', 'connect'])
const supplier = z.enum(['dataforseo', 'seranking', 'openrouter'])
export { purchaseProducts, SupplierAgreement }

// Only the digest of the signed document enters the database, never the file.
export async function recordAgreement(db: Client, input: SupplierAgreement, evidence: string) {
  const a = SupplierAgreement.parse(input)
  // Connect publishes signed rights in recording order. An entry cannot wait for a future date.
  const result = await db.query<{ id: string }>(
    `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,
       evidence_hash,starts_at,ends_at,created_at)
     SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1
     WHERE $2 <> 'connect' OR $9 <= billing.now_ms() RETURNING id`,
    [
      a.epoch,
      a.channel,
      a.supplier,
      a.accountHash,
      a.products,
      a.uses,
      a.reference,
      hash.parse(evidence),
      a.startsAt,
      a.endsAt,
    ],
  )
  if (!result.rows.length) throw new Error('Record a Connect agreement only after it starts')
  return z.uuid().parse(result.rows[0]?.id)
}

export async function revokeAgreement(db: Client, epoch: string, id: string) {
  const result = await db.query(
    `UPDATE billing.supplier_agreement SET revoked_at=created_at
     WHERE epoch=$1 AND id=$2 AND revoked_at IS NULL`,
    [z.uuid().parse(epoch), z.uuid().parse(id)],
  )
  return result.rowCount === 1
}

// The operator's own purchases for Connect in one month. Without it nothing is sold.
export async function limitConnect(db: Client, cents: number, by: string) {
  await db.query('SELECT billing.set_connect_supply_limit($1,$2)', [cents, by])
}

// True when the switch changed. Closing stops every sale that was not sent yet.
export async function setPurchaseChannel(
  db: Client,
  input: { channel: 'cloud' | 'connect'; supplier: z.infer<typeof supplier>; open: boolean; by: string },
) {
  const result = await db.query<{ changed: boolean }>(
    'SELECT billing.set_purchase_channel($1,$2,$3,$4) AS changed',
    [channel.parse(input.channel), supplier.parse(input.supplier), input.open, input.by],
  )
  return result.rows[0]?.changed === true
}

const AgreementWarning = z.object({
  id: z.uuid(),
  channel,
  supplier,
  reference: z.string(),
  endsAt: z.coerce.number().int(),
  days: z.int(),
  operator: z.string().nullable(),
})
export type AgreementWarning = z.infer<typeof AgreementWarning>

// Contracts that reached the next warning step. Each step is returned once.
export async function agreementWarnings(tx: Tx) {
  const result = await tx.execute(
    sql`SELECT id,channel,supplier,reference,ends_at AS "endsAt",days,operator FROM billing.agreement_warnings()`,
  )
  return z.array(AgreementWarning).parse(result.rows)
}

const SupplyWarning = z.object({
  percent: z.union([z.literal(0), z.literal(80), z.literal(100)]),
  used: z.coerce.number().int(),
  limit: z.coerce.number().int(),
  month: z.coerce.number().int(),
  operator: z.string().nullable(),
})
export type SupplyWarning = z.infer<typeof SupplyWarning>

// Our purchase limit for Connect: missing (0), at 80 percent and at the first refused sale.
export async function supplyWarnings(tx: Tx) {
  const result = await tx.execute(
    sql`SELECT percent,used_cents AS used,limit_cents AS "limit",month,operator
      FROM billing.connect_supply_warnings()`,
  )
  return z.array(SupplyWarning).parse(result.rows)
}

export async function connectPriceWarning(tx: Tx) {
  const result = await tx.execute(sql`SELECT day,operator FROM billing.connect_price_warning()`)
  return z.object({ day: z.string(), operator: z.string().nullable() }).optional().parse(result.rows[0])
}
