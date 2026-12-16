import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OperationId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { PublicSchedule } from '@crawlfoundry/contracts/audit'
import { Ticket } from './daily.ts'
import type { Database, Tx } from './connection.ts'
import { enqueue } from './queue.ts'

export async function schedule(tx: Tx, site: WorkspaceId, input: PublicSchedule) {
  const result = await tx.execute(
    sql`SELECT app.schedule_public_https(${site},${JSON.stringify(input)}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}
const Pending = z
  .union([
    z.strictObject({
      ticket: Ticket.extend({ feature: z.literal('googleSearch'), provider: z.literal('gsc') }),
    }),
    z.strictObject({ operationId: OperationId }),
  ])
  .nullable()

// The deferred database guard requires the audit, reservation and delivery
// to commit together. No lease is reused after a failed ownership check.
export function next(db: Database) {
  return db.entry(async (tx) => {
    const result = await tx.execute(sql`SELECT jobs.next_public_slot() AS value`)
    const value = Pending.parse(result.rows[0]?.value)
    if (value && 'ticket' in value) return value.ticket
    if (value) await enqueue(tx, db.queue, value.operationId, true)
    return null
  })
}
export function active(db: Database, ticket: Ticket) {
  return db.entry(async (tx) => {
    const result = await tx.execute(
      sql`SELECT jobs.permits_slot_proof(${ticket.version},${ticket.lease}) AS ok`,
    )
    return result.rows[0]?.ok === true
  })
}
export function finish(db: Database, ticket: Ticket, outcome: 'verified' | 'denied' | 'unavailable') {
  return db.entry(async (tx) => {
    await tx.execute(sql`SELECT jobs.finish_slot_proof(${ticket.version},${ticket.lease},${outcome})`)
  })
}
