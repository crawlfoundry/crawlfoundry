import type { Checkout, CheckoutCommand, Pack } from '@crawlfoundry/contracts/checkout'
import { hundredths } from './billing-report-data.ts'

export type Step = Exclude<CheckoutCommand['action'], 'create'>
export type Request = Extract<CheckoutCommand, { action: 'create' }>

export function samePack(a: Pack, b: Pack) {
  return (
    a.currency === b.currency &&
    a.priceVersion === b.priceVersion &&
    a.taxVersion === b.taxVersion &&
    a.netCents === b.netCents &&
    a.taxCents === b.taxCents &&
    a.grossCents === b.grossCents
  )
}

export function refundAmount(value: string, remaining: number) {
  const amount = hundredths(value)
  return amount !== null && amount > 0 && amount <= remaining && amount <= 20000 ? amount : null
}

// Only present choices supported by the current receipt. The server checks its version again.
export function choices(item: Checkout, owner: boolean, now: number): Step[] {
  if (item.review || item.waiting) return []
  if (item.paidAt === null) return item.myPurchase && item.expiresAt > now ? ['pay'] : []
  if (!owner) return []
  if (item.dispute === 'open') return ['win', 'lose']
  if (item.dispute === 'lost') return ['win']
  if (item.pendingCents) return ['refund', 'cancelRefund']
  const steps: Step[] = []
  if (item.refundableCents > 0) steps.push('requestRefund')
  if (
    item.dispute === 'none' &&
    item.reversedCents < item.pack.netCents &&
    item.refundedGrossCents < item.pack.grossCents
  )
    steps.push('dispute')
  return steps
}

export function status(item: Checkout, now: number) {
  if (item.review) return ['coReview', 'red'] as const
  if (item.waiting) return ['coWaiting', 'amber'] as const
  if (item.paidAt === null)
    return item.expiresAt <= now ? (['coExpired', 'neutral'] as const) : (['coOpen', 'amber'] as const)
  if (item.dispute === 'open') return ['coDisputed', 'amber'] as const
  if (item.dispute === 'lost') return ['coLost', 'red'] as const
  if (item.pendingCents) return ['coPending', 'amber'] as const
  if (item.refundedGrossCents === item.pack.grossCents) return ['coRefunded', 'neutral'] as const
  if (item.dispute === 'won') return ['coWon', 'teal'] as const
  return item.refundedGrossCents ? (['coPartial', 'blue'] as const) : (['coPaid', 'teal'] as const)
}
