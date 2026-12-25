import { z } from 'zod'
import { Cents, OrganizationId, Revision } from './access.ts'
import { CheckoutId } from './checkout.ts'
import { InvoiceBlock, SellerDetails, SellerSettings } from './customer-invoice.ts'

// Payment providers the operator can switch on, each with separate accounts for
// trial purchases and real sales.
export const PaymentProviderKind = z.enum(['polar', 'stripe'])
export type PaymentProviderKind = z.infer<typeof PaymentProviderKind>
export const PaymentMode = z.enum(['test', 'live'])
export type PaymentMode = z.infer<typeof PaymentMode>
// Who sells to the customer. Only for 'operator' this installation writes the invoice.
export const Seller = z.enum(['operator', 'polar', 'stripe'])
export type Seller = z.infer<typeof Seller>
export const packages = [1000, 2000, 5000, 10000, 20000] as const
export const PackageCents = z.literal(packages)
export type PackageCents = z.infer<typeof PackageCents>

const instant = z.int().positive()
const PaymentSource = z.enum(['polar', 'stripe', 'bank'])
const PurchaseItem = z.strictObject({
  id: CheckoutId,
  version: Revision,
  provider: PaymentSource,
  mode: PaymentMode,
  seller: Seller,
  createdAt: instant,
  paidAt: instant.nullable(),
  netCents: Cents,
  // A selling provider fixes tax and total with the payment.
  taxCents: Cents.nullable(),
  grossCents: Cents.nullable(),
  refundedNetCents: Cents,
  pendingCents: Cents,
  refundableCents: Cents,
  dispute: z.enum(['none', 'open', 'won', 'lost']),
  review: z.boolean(),
})
export type PurchaseItem = z.infer<typeof PurchaseItem>
export const PaymentView = z.strictObject({
  organizationId: OrganizationId,
  asOf: instant,
  accounts: z.array(
    z.strictObject({ id: z.uuid(), provider: PaymentProviderKind, mode: PaymentMode, seller: Seller }),
  ),
  // Totals of our own sales. A selling provider adds the tax on its page.
  quotes: z.array(z.strictObject({ netCents: PackageCents, taxCents: Cents, grossCents: Cents })),
  // Why our own sales have no totals for this organization, with what is missing.
  quoteBlock: InvoiceBlock.nullable(),
  // The stored invoice details belong to a private person.
  privateBuyer: z.boolean(),
  // This person has confirmed a business purchase before.
  confirmed: z.boolean(),
  availableCents: Cents,
  debtCents: Cents,
  items: z.array(PurchaseItem).max(25),
  total: z.int().nonnegative(),
})
export type PaymentView = z.infer<typeof PaymentView>

export const StartPayment = z.strictObject({
  requestId: z.uuid().toLowerCase(),
  accountId: z.uuid(),
  netCents: PackageCents,
  // Only for our own sales: the total the buyer has seen.
  grossCents: Cents.nullable(),
  business: z.boolean(),
  locale: z.enum(['de', 'en']),
})
export type StartPayment = z.infer<typeof StartPayment>
export const PaymentBlock = z.enum([
  'unavailable',
  'business_only',
  'details_missing',
  'blocked',
  'price_changed',
  'conflict',
  'limit_reached',
])
export type PaymentBlock = z.infer<typeof PaymentBlock>
export const StartedPayment = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), id: CheckoutId, url: z.url({ protocol: /^https?$/ }) }),
  z.strictObject({ ok: z.literal(false), reason: PaymentBlock }),
])
export type StartedPayment = z.infer<typeof StartedPayment>
export const PaymentStatus = z.strictObject({
  id: CheckoutId,
  provider: PaymentSource,
  mode: PaymentMode,
  netCents: Cents,
  // A trial purchase in a real installation never becomes spendable.
  usable: z.boolean(),
  state: z.enum(['checking', 'paid', 'review']),
})
export type PaymentStatus = z.infer<typeof PaymentStatus>
export const RefundRequest = z.strictObject({ version: Revision, netCents: z.int().min(1).max(20000) })
export type RefundRequest = z.infer<typeof RefundRequest>
export const RefundAnswer = z.strictObject({
  result: z.enum(['ok', 'conflict', 'unavailable', 'not_found']),
})
export type RefundAnswer = z.infer<typeof RefundAnswer>
export const PaymentDocument = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('ready'), url: z.url({ protocol: /^https$/ }) }),
  // The provider is writing the document. Asking again shortly returns it.
  z.strictObject({ state: z.enum(['pending', 'none']) }),
])
export type PaymentDocument = z.infer<typeof PaymentDocument>

// ---------- Operator ----------
export const PaymentTestOutcome = z.enum(['ok', 'auth', 'unavailable', 'invalid'])
export type PaymentTestOutcome = z.infer<typeof PaymentTestOutcome>
const Note = z.string().trim().min(1).max(500)
// The person has opened the payment at the provider and found no refund there.
const Checked = z.boolean().optional()
// Only its digest is stored. The same reference never books twice.
const BankReference = z.string().trim().min(3).max(200)
export const PaymentAccount = z.strictObject({
  id: z.uuid(),
  provider: PaymentProviderKind,
  mode: PaymentMode,
  reference: z.string().min(1).max(200),
  product: z.string().nullable(),
  seller: Seller,
  hint: z.string().max(4).nullable(),
  hook: z.uuid(),
  hookSet: z.boolean(),
  enabled: z.boolean(),
  approvedAt: instant.nullable(),
  approval: z.string().nullable(),
  retiredAt: instant.nullable(),
  version: z.int().positive(),
  testedAt: instant.nullable(),
  testOutcome: PaymentTestOutcome.nullable(),
  // False after restoring a copy, until the operator saves the account again.
  current: z.boolean(),
  openCount: z.int().nonnegative(),
  reviewCount: z.int().nonnegative(),
})
export type PaymentAccount = z.infer<typeof PaymentAccount>
export const PaymentBoard = z.strictObject({
  accounts: z.array(PaymentAccount),
  // Webhook addresses are this prefix followed by the hook of an account. NULL while
  // the installation has no public address a provider could reach.
  hookPrefix: z.url().nullable(),
  saleApproval: z.string().nullable(),
  // Who writes the invoices of our own sales.
  ...SellerSettings.shape,
  refunds: z.array(
    z.strictObject({
      id: CheckoutId,
      version: Revision,
      organization: z.string(),
      provider: PaymentSource,
      mode: PaymentMode,
      seller: Seller,
      paidAt: instant,
      netCents: Cents,
      grossCents: Cents,
      // Approved before, but the provider did not take it.
      failed: z.boolean(),
      // waiting: an order has left and nobody knows its outcome, so nothing can be
      // decided. confirm: no refund was found, a person has to look as well.
      proof: z.enum(['none', 'waiting', 'confirm']),
      // While waiting: from when on a decision is possible without an answer.
      decideAt: instant.nullable(),
      paymentId: z.string(),
    }),
  ),
  reviews: z.array(
    z.strictObject({
      id: z.uuid(),
      organization: z.string().nullable(),
      provider: PaymentSource,
      mode: PaymentMode,
      at: instant,
      grossCents: Cents.nullable(),
      credited: z.boolean(),
    }),
  ),
  recent: z.array(
    z.strictObject({
      id: CheckoutId,
      organization: z.string(),
      provider: PaymentSource,
      mode: PaymentMode,
      paidAt: instant,
      netCents: Cents,
      grossCents: Cents,
      usable: z.boolean(),
    }),
  ),
})
export type PaymentBoard = z.infer<typeof PaymentBoard>

const secret = z
  .string()
  .trim()
  .min(8)
  .max(1024)
  .regex(/^[!-~]+$/)
export const SavePaymentAccount = z.strictObject({
  provider: PaymentProviderKind,
  mode: PaymentMode,
  // 0 for a new account, otherwise the version that was shown.
  version: z.int().min(0),
  id: z.uuid(),
  // Omitted keeps the stored value. Neither secret is ever returned.
  key: secret.optional(),
  hookSecret: secret.optional(),
  product: z.uuid().optional(),
  // Dated note that the provider accepts this kind of sale.
  approval: Note.optional(),
  enable: z.boolean(),
})
export type SavePaymentAccount = z.infer<typeof SavePaymentAccount>
export const PaymentAccountResult = z.strictObject({
  // 'auth', 'unavailable' and 'invalid' report the check at the provider. The
  // account is stored in these cases, but stays off.
  result: z.enum([
    'ok',
    'conflict',
    'secret_required',
    'not_ready',
    // Our own sales need complete seller details first.
    'seller_missing',
    'in_use',
    'bank_used',
    // Whether the provider has refunded is open, or a person has to look first.
    'unresolved',
    'unconfirmed',
    'refund_found',
    'not_found',
    'auth',
    'unavailable',
    'invalid',
  ]),
  board: PaymentBoard,
})
export type PaymentAccountResult = z.infer<typeof PaymentAccountResult>
export const PaymentCommand = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.enum(['disable', 'retire', 'forget']),
    id: z.uuid(),
    version: z.int().positive(),
  }),
  // NULL takes the note back and stops real sales at once.
  z.strictObject({ action: z.literal('approveSales'), note: Note.nullable() }),
  // Every change is a new version. Issued invoices keep the one they were written with.
  z.strictObject({
    action: z.literal('saveSeller'),
    version: z.int().nonnegative(),
    details: SellerDetails,
    retentionPaused: z.boolean(),
  }),
  z.strictObject({
    action: z.literal('decideRefund'),
    id: CheckoutId,
    version: Revision,
    approve: z.boolean(),
    note: Note,
    checked: Checked,
  }),
  // Only for our own sales: the operator has sent the money back by bank transfer.
  z.strictObject({
    action: z.literal('refundByTransfer'),
    id: CheckoutId,
    version: Revision,
    reference: BankReference,
    note: Note,
    checked: Checked,
  }),
])
export type PaymentCommand = z.infer<typeof PaymentCommand>
export const TransferQuote = z.strictObject({ organizationId: OrganizationId, netCents: PackageCents })
export const TransferPrice = z.union([
  z.strictObject({ grossCents: Cents }),
  z.strictObject({
    error: z.enum(['unavailable', 'seller_missing', 'business_only', 'details_missing', 'blocked']),
    reason: InvoiceBlock.shape.blocked.optional(),
  }),
])
export type TransferPrice = z.infer<typeof TransferPrice>
export const BankTransfer = z.strictObject({
  organizationId: OrganizationId,
  requestId: z.uuid().toLowerCase(),
  netCents: PackageCents,
  grossCents: Cents,
  reference: BankReference,
  paidAt: instant,
  note: Note,
})
export type BankTransfer = z.infer<typeof BankTransfer>
export const TransferResult = z.strictObject({
  result: z.enum([
    'ok',
    'not_found',
    'conflict',
    'amount',
    'unavailable',
    'seller_missing',
    'business_only',
    'details_missing',
    'blocked',
  ]),
  board: PaymentBoard,
})
export type TransferResult = z.infer<typeof TransferResult>
