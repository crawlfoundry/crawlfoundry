import { z } from 'zod'
import { Cents, OrganizationId, Revision } from './access.ts'

export const CheckoutId = z.uuid().toLowerCase().brand<'Checkout'>()
export type CheckoutId = z.infer<typeof CheckoutId>
export const Pack = z
  .strictObject({
    currency: z.literal('EUR'),
    priceVersion: z.int().positive(),
    taxVersion: z.string().min(1).max(64),
    netCents: Cents,
    grossCents: Cents,
    taxCents: Cents,
  })
  .refine((p) => p.netCents > 0 && p.netCents + p.taxCents === p.grossCents)
export type Pack = z.infer<typeof Pack>

const instant = z.int().positive()
export const Checkout = z
  .strictObject({
    id: CheckoutId,
    version: Revision,
    pack: Pack,
    createdAt: instant,
    expiresAt: instant,
    paidAt: instant.nullable(),
    feeCents: Cents.nullable(),
    myPurchase: z.boolean(),
    refundedGrossCents: Cents,
    reversedCents: Cents,
    refundableCents: Cents,
    pendingCents: Cents,
    blockedCents: Cents,
    dispute: z.enum(['none', 'open', 'won', 'lost']),
    waiting: z.int().nonnegative(),
    review: z.boolean(),
  })
  .refine(
    (c) =>
      c.expiresAt > c.createdAt &&
      c.refundedGrossCents <= c.pack.grossCents &&
      c.reversedCents + c.refundableCents + c.blockedCents <= c.pack.netCents &&
      c.blockedCents >= c.pendingCents,
  )
export type Checkout = z.infer<typeof Checkout>

export const CheckoutBook = z.strictObject({
  organizationId: OrganizationId,
  simulated: z.literal(true),
  asOf: instant,
  owner: z.boolean(),
  packs: z.array(Pack).min(1).max(10),
  items: z.array(Checkout).max(25),
  total: z.int().nonnegative(),
  reconciliation: z.strictObject({
    balanceCents: Cents,
    reservedCents: Cents,
    blockedCents: Cents,
    debtCents: Cents,
    openingCents: Cents,
    paidCents: Cents,
    giftCents: Cents,
    ledgerBalanceCents: Cents,
    ledgerReservedCents: Cents,
    availableCents: Cents,
    matched: z.boolean(),
  }),
})
export type CheckoutBook = z.infer<typeof CheckoutBook>
export const BillingProfile = z.strictObject({
  organizationId: OrganizationId,
  sampleCheckout: z.boolean(),
})
const target = z.strictObject({ id: CheckoutId, version: Revision, confirmed: z.literal(true) })
export const CheckoutCommand = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create'),
    requestId: z.uuid().toLowerCase(),
    pack: Pack,
    confirmed: z.literal(true),
  }),
  target.extend({ action: z.literal('requestRefund'), netCents: z.int().min(1).max(20000) }),
  target.extend({ action: z.enum(['pay', 'refund', 'cancelRefund', 'dispute', 'lose', 'win']) }),
])
export type CheckoutCommand = z.infer<typeof CheckoutCommand>
export const CheckoutResult = z.strictObject({ organizationId: OrganizationId, id: CheckoutId })
export type CheckoutResult = z.infer<typeof CheckoutResult>
