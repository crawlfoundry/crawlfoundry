// What the details of an order for local search volume and the notice above a table say about its end.
import type { Order } from '@crawlfoundry/contracts/orders'

type Detail = Extract<Order, { kind: 'localVolume' }>['detail']
export function volumeHint(
  d: Pick<
    Detail,
    'kept' | 'lost' | 'searching' | 'chargedCents' | 'actualUsd' | 'externalUsd' | 'finishedAt'
  >,
  status: Order['status'],
) {
  if (d.kept && d.lost) return 'odVolumeKept'
  if (d.lost)
    return (d.chargedCents ?? 0) > 0 || /[1-9]/.test(d.actualUsd ?? '')
      ? 'odVolumeLost'
      : 'odVolumeLostFree'
  if (status !== 'unresolved') return null
  if (!d.searching) return 'odVolumeUnknown'
  // A day after sending the balance is free again. The own account keeps counting the maximum.
  return d.finishedAt !== null && d.externalUsd === null ? 'odVolumeSearch' : 'odVolumeOpen'
}
