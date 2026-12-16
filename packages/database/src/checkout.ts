import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { CheckoutId, Pack, type CheckoutCommand } from '@crawlfoundry/contracts/checkout'
import type { Tx } from './connection.ts'

const key = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/)
const Intent = z.strictObject({
  provider: z.literal('sample'),
  mode: z.literal('test'),
  account: z.literal('sample-eu'),
  checkoutId: CheckoutId,
  paymentId: key,
  pack: Pack,
  occurredAt: z.int().positive(),
  refundId: z.uuid().nullable(),
  refundedGrossCents: z.int().nonnegative(),
  action: z.enum(['pay', 'refund', 'cancelRefund', 'dispute', 'lose', 'win']),
})
export const PaymentEvent = Intent.extend({ eventId: key, feeCents: z.int().nonnegative().nullable() })
export type PaymentEvent = z.infer<typeof PaymentEvent>
const outcome = z.strictObject({ id: CheckoutId, intent: Intent.optional() }).nullable()
const status = z.enum(['applied', 'ignored', 'waiting', 'quarantined'])

export async function list(tx: Tx, team: OrganizationId, page: number) {
  const result = await tx.execute(sql`SELECT billing.checkout_list(${team},${page}) AS data`)
  return z.record(z.string(), z.unknown()).parse(result.rows[0]?.data)
}

export async function prepare(tx: Tx, team: OrganizationId, command: CheckoutCommand) {
  const result = await tx.execute(
    sql`SELECT billing.sample_checkout(${team},${JSON.stringify(command)}::jsonb) AS data`,
  )
  return outcome.parse(result.rows[0]?.data)
}

export async function receive(tx: Tx, event: PaymentEvent, hash: string) {
  const result = await tx.execute(
    sql`SELECT billing.receive_checkout(${JSON.stringify(event)}::jsonb,${hash}) AS result`,
  )
  return status.parse(result.rows[0]?.result)
}
