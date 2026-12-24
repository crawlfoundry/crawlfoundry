import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { Cancellation, type CancelKind } from '@crawlfoundry/contracts/cancellation'
import { ConflictReason } from '@crawlfoundry/contracts/errors'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Stops a paid fetch of the website (paid_cancel.sql). The database checks who
// may stop it and settles it under the locks of the worker. A refusal comes
// back as its error code, an order of another website or organization as not_found.
// A market or keyword purchase already sent to the supplier is a conflict with
// the reason already_sent (compute_price.sql).
const refusal = z.strictObject({
  error: z.enum(['not_found', 'forbidden', 'conflict']),
  reason: ConflictReason.optional(),
})
const functions = {
  market: sql`jobs.cancel_market`,
  keywords: sql`jobs.cancel_keyword_order`,
  discovery: sql`data.cancel_discovery`,
  localVolume: sql`jobs.cancel_local_volume`,
} as const satisfies Record<CancelKind, unknown>

export async function cancel(tx: Tx, s: Scope, kind: CancelKind, id: string) {
  const result = await tx.execute(sql`SELECT ${functions[kind]}(${s.site},${id}::uuid) AS value`)
  const value: unknown = result.rows[0]?.value
  const refused = refusal.safeParse(value)
  if (refused.success) return refused.data
  const answer = value as { state?: string }
  // A market order names its delivered state complete.
  return Cancellation.parse(answer.state === 'complete' ? { ...answer, state: 'completed' } : answer)
}
