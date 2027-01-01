import { z } from 'zod'
import { Cents, OperationId, OrganizationId } from './access.ts'
import { DecimalAmount } from './order-money.ts'
import { WebsiteDomain } from './settings.ts'

const time = z.int().positive()
const count = z.int().nonnegative()
export const AvailableBalance = z.strictObject({
  organizationId: OrganizationId,
  availableCents: Cents.nullable(),
})
// The balance in the header. Each source keeps its own payer and currency:
// wallet: prepaid with this installation. connect: prepaid with the paired cloud.
// supplier: the operator's own prepaid account at the data provider, in US dollars, with the
// rate the operator set for it. Without one the page shows no amount in euros.
// An unknown balance is never sent as zero.
export const HeaderBalance = z.strictObject({
  organizationId: OrganizationId,
  balance: z.discriminatedUnion('source', [
    z.strictObject({ source: z.literal('wallet'), availableCents: Cents }),
    z.strictObject({ source: z.literal('connect'), availableCents: Cents, checkedAt: time }),
    z.strictObject({
      source: z.literal('supplier'),
      amountUsd: DecimalAmount,
      eurPerUsd: DecimalAmount.nullable(),
      checkedAt: time,
    }),
    // setup: no provider account yet. unavailable: could not be read right now.
    // none: there is no balance this person may see.
    z.strictObject({
      source: z.literal('unknown'),
      reason: z.enum(['setup', 'unavailable', 'none']),
    }),
  ]),
})
export type HeaderBalance = z.infer<typeof HeaderBalance>
const Wallet = z
  .strictObject({
    balanceCents: Cents,
    reservedCents: Cents,
    availableCents: Cents.optional(),
  })
  .refine((value) => value.balanceCents >= value.reservedCents + (value.availableCents ?? 0))

const Booking = z.strictObject({
  reference: OperationId,
  // What was bought. check: a check of any domain, which can have no website. Only
  // administrators read the purpose of a booking without a website they may open.
  purpose: z
    .enum([
      'keywords',
      'market',
      'check',
      'visibility',
      'agent',
      'discovery',
      'area',
      'brief',
      'chat',
      'review_answer',
      'website_analysis',
      'answer_lab',
      'comparison',
      'local_volume',
      'connect',
    ])
    .optional(),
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

// Keyword and market orders and domain checks on the operator's own account since
// usage.from, at the amount the supplier billed. Never part of what a customer pays.
const SupplierSpend = z.strictObject({
  billedUsd: DecimalAmount,
  undeliveredUsd: DecimalAmount,
  undelivered: count,
  unclear: count,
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
    supplier: SupplierSpend.optional(),
    limits: z.array(Limit),
    customerLimits: z
      .array(Limit.omit({ domain: true }).extend({ customer: z.uuid(), name: z.string() }))
      .optional(),
    bookings: z.array(Booking).max(500),
    more: z.boolean(),
  })
  .refine((data) => data.usage.from <= data.asOf && data.bookings.every((row) => row.at <= data.asOf))
export type Funds = z.infer<typeof Funds>
