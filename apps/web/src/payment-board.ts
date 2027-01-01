import { useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  PaymentAccountResult,
  PaymentBoard,
  PaymentSetup,
  TransferResult,
} from '@crawlfoundry/contracts/payments'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { operatorPayments } from './payments-api.ts'

export class Refusal extends Error {
  readonly label: Label
  constructor(label: Label) {
    super(label)
    this.label = label
  }
}
export const refused = (error: unknown) => (error instanceof Refusal ? error.label : undefined)
export const answers: Record<Exclude<PaymentAccountResult['result'], 'ok'>, Label> = {
  conflict: 'payChanged',
  secret_required: 'payKeyMissing',
  not_ready: 'payNotReady',
  seller_missing: 'csNeeded',
  in_use: 'payInUse',
  bank_used: 'payBankTwice',
  unresolved: 'payRefundOpen',
  unconfirmed: 'payRefundUnchecked',
  refund_found: 'payRefundFound',
  not_found: 'payGone',
  auth: 'payAuth',
  unavailable: 'payDown',
  invalid: 'payInvalid',
}
export const transfers: Record<Exclude<TransferResult['result'], 'ok'>, Label> = {
  conflict: 'payBankTwice',
  not_found: 'payGone',
  amount: 'payBankAmount',
  unavailable: 'payBankUnavailable',
  seller_missing: 'csMissing',
  business_only: 'payBankPrivate',
  details_missing: 'payBankDetails',
  blocked: 'payBankTax',
}

// Accounts, sales and open decisions of the operator, together with the steps of every setup.
export function usePaymentBoard(enabled = true) {
  const { data, generation } = useSessionPage()
  const { session } = data.identity
  const api = operatorPayments(session)
  const cache = useQueryClient()
  const queryKey = ['operator-payments', session, generation]
  const query = useQuery<{ board: PaymentBoard; setups: PaymentSetup[] }>({
    queryKey,
    queryFn: async ({ signal }) => {
      const [board, setups] = await Promise.all([api.board(signal), api.setups()])
      return { board, setups }
    },
    enabled,
    refetchInterval: 15000,
    retry: false,
    gcTime: 0,
  })
  // Every answer brings the current board, also when the change was refused. The steps follow it.
  async function take(board: PaymentBoard) {
    await cache.cancelQueries({ queryKey })
    // The change itself is done. Steps that cannot be read now follow with the next look.
    const setups = await api.setups().catch(() => query.data?.setups ?? [])
    cache.setQueryData(queryKey, { board, setups })
  }
  async function ask(request: Promise<PaymentAccountResult>) {
    const answer = await request
    await take(answer.board)
    return answer
  }
  async function run(request: Promise<PaymentAccountResult>) {
    const { result } = await ask(request)
    if (result !== 'ok') throw new Refusal(answers[result])
  }
  async function transfer(request: Promise<TransferResult>) {
    const { result, board } = await request
    await take(board)
    if (result !== 'ok') throw new Refusal(transfers[result])
  }
  return { api, query, ask, run, transfer }
}
export type Payments = ReturnType<typeof usePaymentBoard>
