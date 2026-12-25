import { z } from 'zod'
import { OrganizationId, Revision } from './access.ts'

const instant = z.int().positive()
const cents = z.int().safe()
// The Latin letters of the EU and common signs. The invoice font prints nothing else.
export const printable =
  /^[\u0020-\u007E\u00A0-\u00AC\u00AE-\u0113\u0116-\u012B\u012E-\u0137\u0139-\u013E\u0141-\u0148\u014A-\u014D\u0150-\u017E\u0218-\u021B\u1E9E\u2013\u2014\u2018-\u201A\u201C-\u201E\u2022\u2026\u20AC]+$/
const line = (max: number) => z.string().trim().min(1).max(max).regex(printable)
const Country = z.string().regex(/^[A-Z]{2}$/)
const TaxCase = z.enum(['domestic', 'eu_business', 'small_business'])

export const InvoiceId = z.uuid().toLowerCase().brand<'Invoice'>()
export type InvoiceId = z.infer<typeof InvoiceId>
export const invoiceYear = z.int().min(2020).max(2200)

// What a person can enter. Only companies can buy. The confirmation of the VAT number is never part of it.
export const InvoiceDetails = z.strictObject({
  kind: z.literal('business'),
  country: Country,
  name: line(200),
  street: line(200),
  postal: line(20),
  city: line(120),
  vatId: z
    .string()
    .transform((x) => x.replace(/[\s.-]/g, '').toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2}[0-9A-Z+*]{2,14}$/))
    .nullable(),
  email: z.email().max(254).nullable(),
  reference: line(100).nullable(),
  locale: z.enum(['de', 'en']),
})
export type InvoiceDetails = z.infer<typeof InvoiceDetails>

// Why no invoice of ours can be written, and which details are missing for it.
export const InvoiceBlock = z.strictObject({
  blocked: z.enum(['seller', 'profile', 'business', 'outside', 'abroad', 'vat']),
  missing: z.array(z.enum(['country', 'name', 'street', 'postal', 'city'])).optional(),
})
export type InvoiceBlock = z.infer<typeof InvoiceBlock>
export const InvoiceQuote = z.union([
  z
    .strictObject({
      case: TaxCase,
      rate: z.int().min(0).max(30),
      netCents: cents,
      taxCents: cents,
      grossCents: cents,
      taxVersion: z.string().max(64),
    })
    .refine((q) => q.netCents + q.taxCents === q.grossCents),
  InvoiceBlock,
])
export type InvoiceQuote = z.infer<typeof InvoiceQuote>

export const Invoice = z
  .strictObject({
    id: InvoiceId,
    number: z.string().max(40),
    kind: z.enum(['invoice', 'correction', 'amendment']),
    reason: z.enum(['refund', 'refund_failed', 'dispute_lost', 'dispute_won', 'details']).nullable(),
    issuedAt: instant,
    method: z.enum(['online', 'bank', 'sample']),
    netCents: cents,
    taxCents: cents,
    grossCents: cents,
    test: z.boolean(),
    parentNumber: z.string().max(40).nullable(),
    ready: z.boolean(),
  })
  .refine(
    (i) =>
      i.netCents + i.taxCents === i.grossCents && (i.kind === 'invoice') === (i.parentNumber === null),
  )
export type Invoice = z.infer<typeof Invoice>

// Sold by the payment provider as merchant. The document stays there, so there is no number of ours.
export const MerchantSale = z.strictObject({
  id: z.uuid(),
  kind: z.literal('merchant'),
  merchant: z.enum(['polar', 'stripe']),
  issuedAt: instant,
  netCents: cents,
  taxCents: cents,
  grossCents: cents,
  refundedGrossCents: cents,
  test: z.boolean(),
})
export type MerchantSale = z.infer<typeof MerchantSale>

export const InvoicePage = z.strictObject({
  organizationId: OrganizationId,
  asOf: instant,
  selling: z.boolean(),
  profile: z
    .strictObject({
      version: Revision,
      ...InvoiceDetails.shape,
      vatId: z.string().nullable(),
      vatValid: z.boolean().nullable(),
      vatCheckedAt: instant.nullable(),
    })
    .nullable(),
  total: z.int().nonnegative(),
  years: z.array(invoiceYear),
  items: z.array(z.union([Invoice, MerchantSale])).max(8),
})
export type InvoicePage = z.infer<typeof InvoicePage>
// With the reason why the stored details allow no purchase yet.
export const InvoiceView = InvoicePage.extend({ block: InvoiceBlock.nullable() })
export type InvoiceView = z.infer<typeof InvoiceView>

export const InvoiceCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('save'), version: z.int().nonnegative(), details: InvoiceDetails }),
  z.strictObject({ action: z.literal('amend'), id: InvoiceId, requestId: z.uuid() }),
  z.strictObject({ action: z.literal('resend'), id: InvoiceId }),
])
export type InvoiceCommand = z.infer<typeof InvoiceCommand>
export const InvoiceAnswer = z.strictObject({
  result: z.enum(['ok', 'conflict', 'not_found', 'unavailable']),
})
export type InvoiceAnswer = z.infer<typeof InvoiceAnswer>

export const SellerDetails = z
  .strictObject({
    active: z.boolean(),
    name: line(200),
    street: line(200),
    postal: line(20),
    city: line(120),
    country: z.literal('DE'),
    email: z.email().max(254),
    register: line(200).nullable(),
    taxNumber: line(40).min(5).nullable(),
    vatId: z
      .string()
      .regex(/^DE\d{9}$/)
      .nullable(),
    taxation: z.enum(['regular', 'small']),
    rate: z.int().min(0).max(30),
    prefix: z
      .string()
      .regex(/^[A-Z][A-Z0-9]{0,7}$/)
      .refine((x) => x !== 'TEST'),
  })
  .refine((s) => s.taxNumber !== null || s.vatId !== null, { path: ['taxNumber'] })
  .refine((s) => (s.taxation === 'small') === (s.rate === 0), { path: ['rate'] })
export type SellerDetails = z.infer<typeof SellerDetails>
export const SellerSettings = z.strictObject({
  // NULL until the operator has entered the details once.
  seller: z.strictObject({ version: Revision, ...SellerDetails.shape }).nullable(),
  retentionPaused: z.boolean(),
})
export type SellerSettings = z.infer<typeof SellerSettings>
