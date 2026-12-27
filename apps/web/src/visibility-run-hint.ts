import type { Order } from '@crawlfoundry/contracts/orders'
import type { VisibilityRunLine } from '@crawlfoundry/contracts/visibility-schedule'

// Why the provider refused and what comes next.
export const refusalHints = {
  balance: 'vsGapBalance',
  access: 'vsGapAccess',
  provider_limit: 'vsGapProviderLimit',
  busy: 'vsGapBusy',
} as const

export function visibilityRunHint(
  lines: Pick<VisibilityRunLine, 'reason' | 'missing' | 'empty'>[],
  status: Order['status'],
) {
  for (const reason of ['balance', 'access', 'provider_limit', 'busy'] as const)
    if (lines.some((line) => line.reason === reason && line.missing > 0)) return refusalHints[reason]
  if (status === 'unresolved') return 'vsRestHint'
  if (status !== 'partial') return null
  return lines.some((line) => line.empty > 0) ? 'vsPartialEmpty' : 'vsPartialHint'
}
