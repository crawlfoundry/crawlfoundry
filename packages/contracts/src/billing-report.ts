import { z } from 'zod'
import { OrganizationId, Cents } from './access.ts'
import { type Organization, OrgView } from './organization.ts'
import { Measurement } from './keyword-orders.ts'

export function canBillCustomer(org: Organization) {
  return (
    org.billing &&
    org.level !== 'customer' &&
    (org.role !== 'member' || org.scope === 'all' || org.scope === 'customer')
  )
}

export const BillingRequest = z.strictObject({
  customerId: z.uuid().toLowerCase(),
  month: z.string().regex(/^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/),
  markupBps: z.int().nonnegative().max(2147483647).optional(),
})
export type BillingRequest = z.infer<typeof BillingRequest>

// A direct supplier charge may be below one cent. Keep both original decimal
// places (price and exchange rate) until the whole month has been summed.
const line = z
  .strictObject({
    date: z.iso.date(),
    service: z.enum([
      'audit',
      'market',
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
      ...Measurement.options,
    ]),
    // undelivered: the supplier billed an answer that never arrived as data. The
    // organization carries it, it never reaches the customer amount.
    basis: z.enum(['platform', 'direct', 'undelivered', 'unpriced']),
    priceVersion: z.int().positive(),
    count: z.int().positive(),
    costEur: z
      .string()
      .regex(/^\d+(?:\.\d{1,36})?$/)
      .nullable(),
  })
  .refine((item) => (item.basis === 'unpriced') === (item.costEur === null))

export const MonthlyUsage = z.strictObject({
  organizationId: OrganizationId,
  customer: OrgView.shape.customers.element,
  lines: z.array(line),
})
export type MonthlyUsage = z.infer<typeof MonthlyUsage>

export const BillingReport = MonthlyUsage.extend({
  month: BillingRequest.shape.month,
  markupBps: BillingRequest.shape.markupBps.unwrap(),
  baseCents: Cents,
  totalCents: Cents,
  undeliveredCents: Cents,
}).refine(
  (report) =>
    report.totalCents >= report.baseCents &&
    report.lines.every((item) => item.date.startsWith(report.month + '-')),
)
export type BillingReport = z.infer<typeof BillingReport>
