import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { complete, prepare } from '@crawlfoundry/core/worker'
import { work, type Database } from '@crawlfoundry/database'

export async function completeBillingAudit(
  worker: Database,
  operationId: OperationId,
  chargeCents: number,
) {
  const lease = await work.claim(worker, operationId, Date.now())
  assert.ok(lease)
  const step = await prepare(worker, lease, Date.now())
  assert.ok(step)
  await complete(worker, lease, Date.now(), {
    id: randomUUID(),
    effectId: step.effectId,
    charge: chargeCents,
    metrics: { pagesChecked: 3, warningCount: 1, findingCount: 2, coverage: 'complete' },
  })
}
