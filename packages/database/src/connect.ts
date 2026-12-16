import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { Consent, RelayRequest } from '@crawlfoundry/contracts/connect'
import { sqlState, StorageError, type Tx } from './connection.ts'

export async function cleanup(tx: Tx) {
  await tx.execute(sql`SELECT billing.connect_cleanup()`)
}

export function relayError(error: unknown): never {
  if (sqlState(error) === '42501') throw new StorageError('forbidden')
  throw error
}

export async function active(tx: Tx, team: OrganizationId, grant: string) {
  const result = await tx.execute(sql`SELECT billing.connect_enabled(${team},${grant}) AS ok`)
  return result.rows[0]?.ok === true
}

export async function manage(
  tx: Tx,
  team: OrganizationId,
  stamp: string,
  revision: number,
  side: 'local' | 'cloud',
  action: string,
  terms: Consent | { id: string },
) {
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

export async function start(
  tx: Tx,
  request: RelayRequest,
  keyHash: string,
  fingerprint: string,
  price: number,
  exposure: number,
) {
  if (request.call.action !== 'metrics') throw new Error('Expected metrics')
  const result = await tx.execute(
    sql`SELECT billing.connect_start(${request.grant},${request.installation},${keyHash},${request.call.operation},${fingerprint},${price},${exposure}) AS sale`,
  )
  return z.uuid().nullable().parse(result.rows[0]?.sale)
}

export async function finish(tx: Tx, sale: string, values: unknown) {
  await tx.execute(sql`SELECT billing.connect_finish(${sale},${JSON.stringify(values)}::jsonb)`)
}
