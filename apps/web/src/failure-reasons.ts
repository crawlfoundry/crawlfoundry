import type { ModuleReason } from '@crawlfoundry/contracts/domain-profile'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'

// A plain reason for each failure the profile reports.
const reasonLabel = {
  unfunded: 'dvReasonUnfunded',
  rejected: 'dvReasonRejected',
  unreadable: 'dvReasonUnreadable',
  oversized: 'dvReasonOversized',
  late: 'dvReasonLate',
  tariff: 'dvReasonTariff',
  balance: 'dvReasonBalance',
  rates: 'dvReasonRates',
  account: 'dvReasonAccount',
  busy: 'dvReasonBusy',
  expired: 'dvReasonExpired',
  revoked: 'dvReasonRevoked',
  undelivered: 'dvReasonUndelivered',
  declined: 'dvReasonDeclined',
  stalled: 'dvReasonStalled',
  unconfirmed: 'dvReasonUnconfirmed',
  unknown: 'dvReasonUnknown',
  no_competitors: 'dvReasonNoCompetitors',
} as const satisfies Record<ModuleReason, Label>

// Only a lasting link has a page that names why a purchase was declined. A former
// pairing never learns the reason, so its text says who can help instead.
export function failureLabel(reason: ModuleReason, formerConnect: boolean, operator: boolean): Label {
  if (reason !== 'declined' || !formerConnect) return reasonLabel[reason]
  return operator ? 'dvReasonDeclinedOperator' : 'dvReasonDeclinedFormer'
}
export function useFailureLabel() {
  const { data, formerConnect } = usePage()
  return (reason: ModuleReason) => failureLabel(reason, formerConnect, !!data.directory?.operator)
}
