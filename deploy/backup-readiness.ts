import { z } from 'zod'
export { recoveryCheckSql } from '@crawlfoundry/database/recovery-check'

const outstanding = new Map([
  ['keyword', 'keyword orders or reservations'],
  ['market', 'market orders or reservations'],
  ['discovery', 'Discovery orders or reservations'],
  ['check', 'domain checks or reservations'],
  ['volume', 'orders for search volume of towns or reservations'],
  ['connect', 'Connect sales and reservations'],
  ['agent', 'agent orders, reservations or supplier calls'],
  ['wallet', 'wallet reservations'],
  ['operation', 'operations that cannot be abandoned on recovery'],
])

const waitForSales = 'Wait for Connect sales to finish. Run check-recovery again.'

export function requireRecoveryReady(result: string) {
  if (result === 'ok') return
  if (result === 'connect_sent') throw new Error(waitForSales)
  const reason = outstanding.get(result)
  if (!reason) throw new Error('Cannot verify recovery readiness. Check the controller and schema.')
  throw new Error('Reconcile pending ' + reason + ' on the source and use a new backup.')
}

const source = z.object({
  installed: z.literal(true),
  paused: z.literal(false),
  schema: z.int().positive(),
  recovery: z.string(),
  reserved: z.string().regex(/^\d+$/),
  connect: z.object({ pending: z.int().nonnegative() }),
})

// Only the first blocker from the backup/replay query is authoritative.
// The general pending counter also includes free work that recovery can discard.
export function previewRecovery(schema: number, read: () => unknown) {
  const unknown = {
    status: 'unknown',
    next: 'Use the installed controller and run status to check the source and database schema.',
  }
  let value: unknown
  try {
    value = read()
  } catch {
    return unknown
  }
  const result = source.safeParse(value)
  if (!result.success || result.data.schema !== schema) return unknown
  const { recovery, reserved, connect } = result.data
  if (recovery === 'ok') {
    if (reserved !== '0' || connect.pending) return unknown
    return {
      status: 'clear',
      next: 'No blocking operations found. Run snapshot to create and verify a new backup.',
    }
  }
  if (recovery === 'connect_sent') return { status: 'blocked', reason: recovery, next: waitForSales }
  const reason = outstanding.get(recovery)
  if (!reason) return unknown
  let next = 'Check status and wait for active work to finish.'
  if (recovery === 'agent')
    next =
      'Wait for active runs. For uncertain calls, check agent-receipts before using reconcile-agent.'
  if (recovery === 'connect')
    next = 'Review the original invoice with check-invoice --grant before using reconcile-connect.'
  if (recovery === 'wallet')
    next = 'Check status and reconcile the reservation against the original order.'
  return { status: 'blocked', reason: recovery, next: 'Reconcile pending ' + reason + '. ' + next }
}
