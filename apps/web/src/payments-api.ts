import { hc } from 'hono/client'
import type { PaymentApi } from '@crawlfoundry/server/payments'
import type { Organization } from '@crawlfoundry/contracts/organization'
import {
  PaymentAccountResult,
  PaymentBoard,
  PaymentDocument,
  PaymentSetups,
  PaymentStatus,
  PaymentView,
  RefundAnswer,
  StartedPayment,
  TransferPrice,
  TransferResult,
  type BankTransfer,
  type CheckPaymentAccount,
  type PaymentCommand,
  type RefundRequest,
  type SavePaymentAccount,
  type StartPayment,
} from '@crawlfoundry/contracts/payments'
import type { output } from 'zod'
import type { TransferQuote } from '@crawlfoundry/contracts/payments'
import { read } from './api.ts'

const api = hc<PaymentApi>('/').api.v1
export function paymentApi(session: string, org: Organization) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': org.accessRevision }
  const team = { organizationId: org.organizationId }
  const payments = api.organizations[':organizationId'].payments
  const purchase = payments[':id']
  return {
    page: (page: number, signal: AbortSignal) =>
      read(
        payments.page[':page'].$get(
          { param: { ...team, page: String(page) } },
          { headers, init: { signal } },
        ),
        PaymentView,
      ),
    start: (json: StartPayment) =>
      read(payments.$post({ param: team, json }, { headers }), StartedPayment),
    // Only a visible page claims the celebration, the server gives it out once.
    check: (id: string, claimCelebration: boolean, signal: AbortSignal) =>
      read(
        purchase.check.$post(
          { param: { ...team, id }, json: claimCelebration ? { claimCelebration } : {} },
          { headers, init: { signal } },
        ),
        PaymentStatus,
      ),
    document: (id: string) =>
      read(purchase.document.$post({ param: { ...team, id }, json: {} }, { headers }), PaymentDocument),
    refund: (id: string, json: RefundRequest) =>
      read(purchase.refund.$post({ param: { ...team, id }, json }, { headers }), RefundAnswer),
  }
}
export function operatorPayments(session: string) {
  const headers = { 'X-Crawl-Session': session }
  const payments = api.operator.payments
  return {
    board: (signal: AbortSignal) => read(payments.$get({}, { headers, init: { signal } }), PaymentBoard),
    // The steps of every access, as far as the server has confirmed them.
    setups: () => read(payments.setup.$get({}, { headers }), PaymentSetups),
    // Free. Without a key it looks at the stored access again.
    check: (json: CheckPaymentAccount) =>
      read(payments.check.$post({ json }, { headers }), PaymentAccountResult),
    save: (json: SavePaymentAccount) =>
      read(payments.account.$post({ json }, { headers }), PaymentAccountResult),
    command: (json: PaymentCommand) =>
      read(payments.command.$post({ json }, { headers }), PaymentAccountResult),
    transferQuote: (json: output<typeof TransferQuote>) =>
      read(payments['transfer-quote'].$post({ json }, { headers }), TransferPrice),
    transfer: (json: BankTransfer) =>
      read(payments.transfer.$post({ json }, { headers }), TransferResult),
  }
}
