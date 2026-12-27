import {
  PaymentMode,
  PaymentProviderKind,
  type PaymentAccount,
  type PaymentBoard,
  type PaymentSetup,
} from '@crawlfoundry/contracts/payments'
import { polarWriteRights } from './import.ts'
import { polarLists } from './polar.ts'
import { stripeLists } from './stripe.ts'

type Step = PaymentSetup['steps'][number]
const rights = {
  polar: [
    'organizations:read',
    'products:read',
    'products:write',
    ...polarLists.map((r) => r + ':read'),
    ...polarWriteRights,
    'webhooks:read',
    'webhooks:write',
  ],
  stripe: [
    'account:read',
    ...stripeLists.map((r) => r + ':read'),
    'checkout_sessions:write',
    'refunds:write',
    'webhook_endpoints:write',
  ],
}
export const events = {
  polar: [
    'checkout.updated',
    'checkout.expired',
    'order.paid',
    'order.updated',
    'order.refunded',
    'refund.created',
    'refund.updated',
    'dispute.created',
    'dispute.updated',
  ],
  stripe: [
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded',
    'checkout.session.async_payment_failed',
    'checkout.session.expired',
    'refund.created',
    'refund.updated',
    'refund.failed',
    'charge.dispute.created',
    'charge.dispute.updated',
    'charge.dispute.closed',
    'charge.dispute.funds_withdrawn',
    'charge.dispute.funds_reinstated',
  ],
}
export function hookUrl(prefix: string, account: PaymentAccount) {
  return new URL(account.hook, prefix).href
}
function webhook(provider: PaymentProviderKind, prefix: string | null, account?: PaymentAccount): Step {
  const copy: Step['copy'] = []
  const step = { id: 'webhook', copy, checkedAt: null, reason: null } as const
  if (!prefix) return { ...step, state: 'skipped' }
  if (account) copy.push({ id: 'url', value: hookUrl(prefix, account) })
  for (const value of events[provider]) copy.push({ id: value, value })
  if (account?.hookVerifiedAt) return { ...step, state: 'done', checkedAt: account.hookVerifiedAt }
  if (account?.current && account.hookReason)
    return { ...step, state: 'failed', reason: account.hookReason, checkedAt: account.testedAt }
  if (account?.enabled && !account.hookSet) return { ...step, state: 'skipped' }
  return {
    ...step,
    state: 'open',
    reason: account?.hookSet ? 'waiting_for_message' : 'hook_secret_required',
  }
}
function checks(provider: PaymentProviderKind, prefix: string | null, account?: PaymentAccount): Step[] {
  const checkedAt = account?.current ? account.testedAt : null
  const reason =
    checkedAt && !account?.hookReason
      ? (account?.testReason ?? (account?.testOutcome === 'ok' ? null : 'check_required'))
      : null
  const product = reason?.startsWith('product_') || reason === 'no_products'
  const keyFailure = product ? null : reason
  const steps: Step[] = [
    {
      id: 'key',
      checkedAt,
      state: !checkedAt ? 'open' : keyFailure ? 'failed' : 'done',
      reason: keyFailure ?? (checkedAt && !account?.writeProven ? 'write_unproven' : null),
      copy: rights[provider]
        .filter((right) => prefix || !right.startsWith('webhook'))
        .map((value) => ({ id: value, value })),
    },
  ]
  if (provider === 'polar') {
    const ready = checkedAt && !reason
    steps.push({
      id: 'product',
      checkedAt: product || ready ? checkedAt : null,
      state: product && reason !== 'product_required' ? 'failed' : ready ? 'done' : 'open',
      reason: product ? reason : null,
      copy: [],
    })
  }
  return steps
}
function setup(board: PaymentBoard, provider: PaymentProviderKind, mode: PaymentMode): PaymentSetup {
  const account = board.accounts.find((a) => a.provider === provider && a.mode === mode && !a.retiredAt)
  const steps: Step[] = []
  if (provider === 'stripe') {
    const active = board.seller?.active
    steps.push({
      id: 'seller',
      state: active ? 'done' : 'open',
      reason: active ? null : 'seller_missing',
      checkedAt: null,
      copy: [],
    })
  }
  steps.push(
    ...checks(provider, board.hookPrefix, account),
    webhook(provider, board.hookPrefix, account),
  )
  const approval = mode === 'live' && !board.saleApproval
  steps.push({
    id: 'enable',
    state: account?.current && account.enabled && !approval ? 'done' : 'open',
    reason: approval ? 'approval_missing' : null,
    checkedAt: null,
    copy: [],
  })
  return {
    provider,
    mode,
    accountId: account?.id ?? null,
    version: account?.version ?? 0,
    publicWebhook: board.hookPrefix !== null,
    steps,
    next: steps.find((s) => s.state === 'open' || s.state === 'failed')?.id ?? null,
  }
}
export function paymentSetups(board: PaymentBoard) {
  return PaymentProviderKind.options.flatMap((provider) =>
    PaymentMode.options.map((mode) => setup(board, provider, mode)),
  )
}
