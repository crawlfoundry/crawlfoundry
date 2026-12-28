import type {
  PaymentCheck,
  PaymentFailure,
  PaymentMode,
  PaymentProviderKind,
  PaymentTestOutcome,
  RefundFailure,
  Seller,
} from '@crawlfoundry/contracts/payments'

import { ProviderError } from '../fault.ts'
import { ProviderResponse } from '../providers/provider-http.ts'

export type Inspection = {
  reference: string | null
  defaultCurrency?: string | undefined
  reason: PaymentFailure | null
  products: PaymentCheck['products']
}
export function outcome(reason: PaymentFailure | null): PaymentTestOutcome {
  if (!reason) return 'ok'
  if (reason === 'unavailable') return 'unavailable'
  return reason === 'invalid_key' || reason.startsWith('missing_') ? 'auth' : 'invalid'
}

export type ReadRight = Extract<PaymentFailure, `missing_${string}_read`>
type AccessRight = Extract<PaymentFailure, `missing_${string}`>
export function failure(error: unknown, right: AccessRight): PaymentFailure {
  if (error instanceof ProviderResponse) {
    if (error.status === 403) return right
    if (error.status === 401) return 'invalid_key'
  }
  if (error instanceof ProviderError) {
    if (error.issue === 'access') return 'invalid_key'
    if (error.issue === 'invalid') return 'invalid_response'
  }
  return 'unavailable'
}

// One contract for every payment provider. A provider only reports its current
// state. Posting always goes through the same derivation (events) and the same
// state machine in the database, whatever arrived twice, late or out of order.
export type Account = {
  id: string
  provider: PaymentProviderKind
  mode: PaymentMode
  // The account at the provider. It never changes, a move is a new account.
  reference: string
  // Polar only: the one-time product that carries the price of a package.
  product: string | null
  seller: Seller
  secret: string
  signal?: AbortSignal
}
// Fixed at the order. If we sell, tax and total are known already.
export type Order = {
  checkoutId: string
  business: boolean
  netCents: number
  tax: { cents: number; version: string } | null
  locale: 'de' | 'en'
  successUrl: string
  cancelUrl: string
  buyer: {
    email: string
    name?: string
    street?: string
    postal?: string
    city?: string
    country?: string
    vatId?: string
  }
}
export type Session = { reference: string; url: string }
export type Money = { netCents: number; taxCents: number; grossCents: number }
// The complete state of one purchase, read fresh at the provider.
export type Snapshot = {
  checkoutId: string
  taxVersion: string
  state: 'open' | 'processing' | 'paid' | 'failed' | 'expired'
  payment: null | {
    id: string
    at: number
    money: Money
    currency: string
    // May be missing at first.
    feeCents: number | null
    // As the provider writes it, for example card.
    method: string | null
  }
  // Successful refunds, oldest first. netCents is missing when only gross is known.
  refunds: { id: string; at: number; grossCents: number; netCents?: number; requestId?: string }[]
  // Refunds that failed for good, also weeks after they had succeeded.
  failedRefunds: { id: string; at: number; requestId?: string }[]
  disputes: {
    id: string
    at: number
    closedAt: number | null
    grossCents: number
    // An inquiry or early warning moves no money.
    state: 'inquiry' | 'open' | 'won' | 'lost'
  }[]
}
// What stays of a verified webhook. The raw message is never stored.
export type Delivery = { key: string; kind: string; object: string; digest: string }
export type Headers = { get: (name: string) => string | null | undefined }
// created: this write succeeded. found: a prior refund exists.
// skipped: the provider did not run this order. refused: it
// surely did not refund. absent: nothing was ordered, and no refund was found.
type WriteFailure = Exclude<RefundFailure, 'missing_refunds_read'>
export type RefundAnswer = 'created' | 'found' | 'skipped' | 'refused' | 'absent' | WriteFailure
// Only the write itself can prove that the key lacks this right.
export function refundFailure(error: unknown): WriteFailure {
  if (error instanceof ProviderResponse) {
    if (error.status === 401) return 'invalid_key'
    if (error.status === 403) return 'missing_refunds_write'
  }
  throw error
}
export type Document = { state: 'ready'; url: string } | { state: 'pending' | 'none' }

type Provisioned = { value: string; reason: null } | { value: null; reason: PaymentFailure }

export interface PaymentProvider {
  // The account behind a key, so nobody has to look it up. Checks nothing else.
  identify: (account: Omit<Account, 'reference'>) => Promise<string>
  inspect: (account: Omit<Account, 'reference'> & { reference?: string }) => Promise<Inspection>
  ensureProduct?: (account: Account, name: string, currency?: string) => Promise<Provisioned>
  ensureHook: (account: Account, url: string, events: string[]) => Promise<Provisioned>
  // Checks key, account and every right the later steps read with. Creates nothing.
  probe: (account: Account) => Promise<PaymentTestOutcome>
  open: (account: Account, order: Order) => Promise<Session>
  // The payment page of a session that is still open.
  resume: (account: Account, session: string) => Promise<string | undefined>
  // Signature and time window over the unchanged body. 'refused' is not from the
  // provider, 'other' is genuine but nothing we act on.
  verify: (secret: string, headers: Headers, body: string, now: number) => Delivery | 'refused' | 'other'
  // undefined: not created by us, for example an order of another tool that uses
  // the same account. Never an error.
  read: (account: Account, object: string) => Promise<Snapshot | undefined>
  // Whether a refund with the marker of one of these requests exists, in any state.
  refunded: (account: Account, paymentId: string, requestIds: string[]) => Promise<boolean>
  // Repeating a request with the same requestId never refunds twice. A provider that
  // keeps its answers calls send right before the order and uses the round it returns.
  // Without a round it only reads. An error means that the outcome is unknown.
  refund: (
    account: Account,
    request: { requestId: string; paymentId: string; netCents: number; grossCents: number },
    send: () => Promise<number | null>,
  ) => Promise<RefundAnswer>
  document: (account: Account, paymentId: string) => Promise<Document>
}
