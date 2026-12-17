import { z } from 'zod'
import { Cents, OperationId, OrganizationId } from './access.ts'
import { WebsiteDomain } from './settings.ts'

const time = z.int().positive()
const count = z.int().nonnegative()
export const AvailableBalance = z.strictObject({
  organizationId: OrganizationId,
  availableCents: Cents.nullable(),
})
const Wallet = z
  .strictObject({
    balanceCents: Cents,
    reservedCents: Cents,
    availableCents: Cents.optional(),
  })
  .refine((value) => value.balanceCents >= value.reservedCents + (value.availableCents ?? 0))

const Booking = z.strictObject({
  reference: OperationId,
  purpose: z.enum(['keywords', 'market']).optional(),
  entry: z.enum(['reserve', 'capture', 'release']),
  at: time,
  amountCents: Cents,
  priceVersion: count,
  domain: WebsiteDomain.nullable(),
})
const Limit = z.strictObject({
  domain: WebsiteDomain.nullable(),
  unit: z.enum(['jobs', 'pages', 'cents']),
  period: z.enum(['daily', 'monthly', 'lifetime', 'parallel']),
  maximum: count,
  reserved: count,
  consumed: count,
})

export const Funds = z
  .strictObject({
    organizationId: OrganizationId,
    asOf: time,
    wallet: Wallet.nullable(),
    usage: z.strictObject({
      from: time,
      reservations: count,
      captures: count,
      releases: count,
      chargedCents: Cents,
    }),
    limits: z.array(Limit),
    bookings: z.array(Booking).max(500),
    more: z.boolean(),
  })
  .refine((data) => data.usage.from <= data.asOf && data.bookings.every((row) => row.at <= data.asOf))
export type Funds = z.infer<typeof Funds>
