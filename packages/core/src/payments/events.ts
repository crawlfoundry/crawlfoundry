import type { Account, Money, Snapshot } from './provider.ts'

type Base = {
  provider: Account['provider']
  mode: Account['mode']
  account: string
  eventId: string
  checkoutId: string
  paymentId: string
  occurredAt: number
  // What this one refund returned, 0 in every other event.
  refundedGrossCents: number
  pack: Money & { currency: string; priceVersion: number; taxVersion: string }
}
export type Receipt = Base &
  (
    | { action: 'pay'; feeCents: number | null; method: string | null }
    // refundRef names the refund at the provider, refundId our request behind it.
    | { action: 'refund'; refundRef: string; refundedNetCents?: number; refundId?: string }
    | { action: 'cancelRefund'; refundRef: string; refundId?: string }
    | { action: 'dispute' | 'win' | 'lose'; disputeId: string; disputedGrossCents: number }
  )

// The same state always gives the same events with the same keys. Webhook, return
// and daily check may therefore run at the same time and in any order.
export function events(
  account: Pick<Account, 'provider' | 'mode' | 'reference'>,
  s: Snapshot,
): Receipt[] {
  const { payment } = s
  if (!payment || s.state !== 'paid') return []
  const { id, money, currency } = payment
  const base = {
    provider: account.provider,
    mode: account.mode,
    account: account.reference,
    checkoutId: s.checkoutId,
    paymentId: id,
    refundedGrossCents: 0,
    pack: { ...money, currency, priceVersion: 1, taxVersion: s.taxVersion },
  }
  const out: Receipt[] = [
    {
      ...base,
      eventId: 'pay:' + id,
      action: 'pay',
      occurredAt: payment.at,
      feeCents: payment.feeCents,
      method: payment.method,
    },
  ]
  for (const refund of s.refunds)
    out.push({
      ...base,
      eventId: 'refund:' + refund.id,
      action: 'refund',
      refundRef: refund.id,
      occurredAt: refund.at,
      refundedGrossCents: refund.grossCents,
      ...(refund.netCents !== undefined && { refundedNetCents: refund.netCents }),
      ...(refund.requestId && { refundId: refund.requestId }),
    })
  for (const { id: failed, at, requestId } of s.failedRefunds)
    out.push({
      ...base,
      eventId: 'refund-failed:' + failed,
      action: 'cancelRefund',
      refundRef: failed,
      occurredAt: at,
      ...(requestId && { refundId: requestId }),
    })
  for (const dispute of s.disputes) {
    if (dispute.state === 'inquiry') continue
    const part = {
      ...base,
      disputeId: dispute.id,
      disputedGrossCents: dispute.grossCents,
    }
    out.push({
      ...part,
      eventId: `dispute:${dispute.id}:open`,
      action: 'dispute',
      occurredAt: dispute.at,
    })
    if (dispute.state !== 'open')
      out.push({
        ...part,
        eventId: `dispute:${dispute.id}:${dispute.state}`,
        action: dispute.state === 'won' ? 'win' : 'lose',
        occurredAt: dispute.closedAt ?? dispute.at,
      })
  }
  return out
}
// Only what belongs to the event itself. A fee or refund that arrives later must
// not look like a changed event.
export function fingerprint({ eventId, action, checkoutId, paymentId, pack, ...rest }: Receipt) {
  return JSON.stringify([
    eventId,
    action,
    checkoutId,
    paymentId,
    pack.netCents,
    pack.taxCents,
    pack.grossCents,
    pack.currency,
    action === 'refund' ? rest.refundedGrossCents : null,
    'refundedNetCents' in rest ? (rest.refundedNetCents ?? null) : null,
    'disputedGrossCents' in rest ? rest.disputedGrossCents : null,
  ])
}
