import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { startAudit } from '@crawlfoundry/core'
import { maintain } from '@crawlfoundry/database/operator'
import { recoveryCheckSql, requireRecoveryReady } from '../../deploy/backup-readiness.ts'
import { setup, standard } from '../setup.ts'

await test('backup status and a read-only replay accept only abandonable work and settled funds', async () => {
  await using t = await setup()
  const { admin, fixture: f } = t
  const check = async (recovery: string) => {
    const status = await maintain(t.urls.migrate, t.epoch, { action: 'status', recovery: true })
    assert.partialDeepStrictEqual(status, { recovery })
    await admin.query('BEGIN READ ONLY')
    try {
      assert.deepEqual((await admin.query(recoveryCheckSql)).rows, [{ recovery }])
    } finally {
      await admin.query('ROLLBACK')
    }
    if (recovery === 'ok') requireRecoveryReady(recovery)
    else assert.throws(() => requireRecoveryReady(recovery), /Reconcile pending/)
  }
  assert.throws(() => requireRecoveryReady(''), /Cannot verify/)
  assert.throws(() => requireRecoveryReady('ok\nok'), /Cannot verify/)
  assert.ok(!('recovery' in (await maintain(t.urls.migrate, t.epoch, { action: 'status' }))))
  await check('ok')
  await admin.query('UPDATE billing.wallet SET balance=100,reserved=1 WHERE organization_id=$1', [f.org])
  await check('wallet')
  await admin.query('UPDATE billing.wallet SET balance=0,reserved=0 WHERE organization_id=$1', [f.org])
  await startAudit(t.app, f.owner, f.a, randomUUID(), standard)
  await check('ok')
  await admin.query(`UPDATE jobs.operation SET status='running',input='{"mode":"http"}'`)
  await check('ok')
  await admin.query(`UPDATE jobs.operation SET status='acceptance_unknown',input='{"mode":"export"}'`)
  await check('ok')
  await admin.query('UPDATE jobs.operation SET price=1')
  await check('operation')
  await admin.query(`UPDATE jobs.operation SET price=0,input='{}'`)
  await check('operation')
  await admin.query("UPDATE jobs.operation SET status='completed'")
  await check('ok')
})
