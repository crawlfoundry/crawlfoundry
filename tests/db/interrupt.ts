import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { openDatabase, queueName, work, type Database } from '@crawlfoundry/database'
import { JobMessage } from '@crawlfoundry/contracts/audit'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { policy, startAudit } from '@crawlfoundry/core'
import { prepare, complete } from '@crawlfoundry/core/worker'
import { standard, euro } from '../setup.ts'

function interrupt(stage: string, info: object = {}): Promise<never> {
  process.send?.({ stage, ...info })
  return new Promise<never>(() => {
    setInterval(() => undefined, 1000)
  })
}

async function child(message: unknown) {
  const input = z
    .strictObject({
      stage: z.enum(['enqueued', 'dispatched', 'accepted', 'committed']),
      url: z.string(),
      epoch: z.uuid(),
      actor: z.strictObject({
        kind: z.literal('session'),
        subject: z.string(),
        sessionId: z.uuid(),
        name: z.string(),
      }),
      site: WorkspaceId,
    })
    .parse(message)
  const { url, epoch, stage } = input
  const db = await openDatabase({ url, epoch, policy, role: stage === 'enqueued' ? 'app' : 'worker' })
  if (stage === 'enqueued') {
    const observed: Database = {
      ...db,
      write: (actor, callback) =>
        db.write(actor, async (tx, q) => {
          await callback(tx, q)
          return interrupt(stage)
        }),
    }
    await startAudit(observed, input.actor, input.site, randomUUID(), standard, euro)
    return
  }
  const [job] = await db.queue.fetch(queueName, { includeMetadata: true })
  if (!job) throw new Error('No message')
  const { operationId } = JobMessage.parse(job.data)
  const lease = await work.claim(db, operationId, Date.now())
  if (!lease) throw new Error('No lease')
  const step = await prepare(db, lease, Date.now())
  if (step?.action !== 'run') throw new Error('Unexpected attempt')
  if (stage === 'dispatched') return interrupt(stage, { lease })
  const receipt = {
    effectId: step.effectId,
    id: randomUUID(),
    charge: 80,
    metrics: { pagesChecked: 3, warningCount: 1, findingCount: 2, coverage: 'complete' },
  }
  if (stage === 'accepted') return interrupt(stage, { receipt, lease })
  await complete(db, lease, Date.now(), receipt)
  return interrupt(stage, { lease, receipt, delivery: job.id })
}
process.once('message', (message) => {
  child(message).catch(() => {
    console.error('Interrupted process failed before checkpoint')
    process.exit(1)
  })
})
