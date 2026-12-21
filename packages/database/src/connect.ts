import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  ConnectOverview,
  type Challenge,
  type Consent,
  type RelayRequest,
} from '@crawlfoundry/contracts/connect'
import { sqlState, StorageError, type Tx } from './connection.ts'

export async function cleanup(tx: Tx) {
  await tx.execute(sql`SELECT billing.connect_cleanup()`)
}

export function relayError(error: unknown): never {
  if (sqlState(error) === '42501') throw new StorageError('forbidden')
  throw error
}

export async function active(tx: Tx, team: OrganizationId, grant: string) {
  const result = await tx.execute(sql`SELECT billing.connect_enabled(${team},${grant})
    AND billing.connect_access(${grant},true) AS ok`)
  return result.rows[0]?.ok === true
}

const projection = ConnectOverview.omit({
  kind: true,
  cloudBalance: true,
  service: true,
  disclosure: true,
})
export async function overview(
  tx: Tx,
  team: OrganizationId,
  stamp: string,
  grant: string | null,
  priceVersion: number,
  permit: { reference: string; validUntil: number; accountHash?: string },
) {
  const result = await tx.execute(sql`SELECT billing.connect_overview(
    ${team},${stamp},${grant},${priceVersion},${JSON.stringify(permit)}::jsonb) AS view`)
  return projection.nullable().parse(result.rows[0]?.view)
}

export async function allocate(
  tx: Tx,
  team: OrganizationId,
  stamp: string,
  revision: number,
  grant: string,
  limit: number | null,
) {
  const result = await tx.execute(
    sql`SELECT billing.connect_allocate(${team},${stamp},${revision},${grant},${limit}) AS ok`,
  )
  return result.rows[0]?.ok === true
}

export async function manage(
  tx: Tx,
  team: OrganizationId,
  stamp: string,
  revision: number,
  side: 'local' | 'cloud',
  action: string,
  terms: Challenge | Consent | { id: string },
) {
  if (action === 'issue') {
    const result = await tx.execute(
      sql`SELECT billing.connect_issue(${team},${stamp},${revision},${JSON.stringify(terms)}::jsonb)::float8 AS issued`,
    )
    return z.int().positive().nullable().parse(result.rows[0]?.issued)
  }
  const result = await tx.execute(
    sql`SELECT billing.connect_manage(${team},${stamp},${revision},${side},${action},${JSON.stringify(terms)}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}

export async function control(tx: Tx, request: RelayRequest, keyHash: string) {
  const result = await tx.execute(
    sql`SELECT billing.connect_control(${request.grant},${request.installation},${keyHash},${JSON.stringify(request.call)}::jsonb) AS reply`,
  )
  return result.rows[0]?.reply
}

export async function balanceStatus(
  tx: Tx,
  request: RelayRequest,
  keyHash: string,
  profile: {
    payer: string
    priceVersion: number
    agreement: { reference: string }
    approvedLoginHash: string
  },
) {
  const result = await tx.execute(sql`SELECT billing.connect_balance_status(
    ${request.grant},${request.installation},${keyHash},${profile.payer},${profile.priceVersion},
    ${profile.agreement.reference},${profile.approvedLoginHash}) AS reply`)
  return result.rows[0]?.reply
}

export async function start(
  tx: Tx,
  request: RelayRequest,
  keyHash: string,
  fingerprint: string,
  price: number,
  exposure: number,
  live?: { payer: string; riskLimit: number; accountHash: string },
) {
  if (request.call.action !== 'metrics') throw new Error('Expected metrics')
  const sale = sql`${request.grant},${request.installation},${keyHash},${request.call.operation},${fingerprint},${price},${exposure}`
  const result = await tx.execute(
    live
      ? sql`SELECT billing.connect_remote(${sale},${request.call.priceVersion},${live.payer},${live.riskLimit},${live.accountHash}) AS sale`
      : sql`SELECT billing.connect_start(${sale}) AS sale`,
  )
  return z.uuid().nullable().parse(result.rows[0]?.sale)
}

export async function allowed(tx: Tx, sale: string, grant: string) {
  const result = await tx.execute(sql`SELECT billing.connect_dispatch(${sale},${grant}) AS allowed`)
  return result.rows[0]?.allowed === true
}

export async function finish(tx: Tx, sale: string, values: unknown) {
  await tx.execute(sql`SELECT billing.connect_finish(${sale},${JSON.stringify(values)}::jsonb)`)
}

export async function mark(
  tx: Tx,
  sale: string,
  grant: string,
  tag: string,
  metadata: string,
  charges: number[],
) {
  const result = await tx.execute(
    sql`SELECT billing.connect_mark(${sale},${grant},${tag},${metadata},${JSON.stringify(charges)}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}

const pending = z.strictObject({
  sale: z.uuid(),
  tag: z.string(),
  metadata: z.string(),
  sentAt: z.int().positive(),
})
export type Pending = z.infer<typeof pending>
export async function review(
  tx: Tx,
  payer: string,
  agreement: string,
  account: string,
  version: number,
) {
  const result = await tx.execute(
    sql`SELECT billing.connect_review_next(${payer},${agreement},${account},${version}) AS line`,
  )
  return pending.nullable().parse(result.rows[0]?.line)
}
