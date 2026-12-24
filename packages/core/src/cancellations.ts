import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { CancelKind, type Cancellation } from '@crawlfoundry/contracts/cancellation'
import { cancellations, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, workspaceCommand } from './access.ts'

// Stops a paid fetch: a market purchase, a keyword order, a keyword discovery task
// (paid_cancel.sql) or search volume of a town (local_volume_orders.sql). Only what was delivered and stored is charged, the
// rest of the reservation is released. The person who started it or a manager
// may stop it. Another organization's order is not_found, a reader is
// forbidden by the write access the command needs. Repeating it is harmless.
// A market or keyword purchase stops only before its request went to the
// supplier, afterwards it is a conflict with the reason already_sent.
export function cancelOrder(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  kind: CancelKind,
  id: string,
): Promise<Cancellation> {
  const order = CancelKind.parse(kind)
  const orderId = z.uuid().safeParse(id)
  if (!orderId.success) throw new Fault('not_found')
  return workspaceCommand(db, actor, WorkspaceId.parse(site), async (tx, s) => {
    const result = await cancellations.cancel(tx, s, order, orderId.data)
    if ('error' in result) throw new Fault(result.error, result.reason ? { reason: result.reason } : {})
    return result
  })
}
