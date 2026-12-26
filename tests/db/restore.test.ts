import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { disposablePostgres } from '../../tools/postgres.ts'
import { migrate, restore } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { openDatabase } from '@crawlfoundry/database'
import { dashboard, policy, requireGrant, startAudit } from '@crawlfoundry/core'
import { standard } from '../setup.ts'
import { migrationCatalog, migrationStartData } from './migration-catalog.ts'

await test('restore a populated predecessor, quarantine authorization and jobs, migrate twice and reauthorize explicitly', async () => {
  // Upgrades grant to cf_agent once the role exists, new installations get it after the migration.
  await using pg = await disposablePostgres()
  const old = await pg.create()
  await migrate(old.urls.migrate, old.epoch, policy, { baseline: true })
  // Keep the baseline's original epoch and no fixture or recovery data.
  const empty = await pg.create(old.name)
  const f = await seed(old.urls.migrate, old.epoch)
  const previous = new Client({ connectionString: old.urls.migrate })
  const id = randomUUID(),
    result = randomUUID()
  await previous.connect()
  try {
    await previous.query(
      `INSERT INTO jobs.operation(id,organization_id,workspace_id,customer_id,actor,input,created_at,status,result_id,price_version,access_revision)
    VALUES($1,$2,$3,$4,$5,$6,$7,'completed',$8,1,'v0')`,
      [id, f.org, f.a, f.customerA, f.editor.subject, standard, Date.now(), result],
    )
    await previous.query(
      `INSERT INTO data.audit(id,workspace_id,operation_id,domain,revision,checked_at,page_limit,pages_checked,
    finding_count,coverage,source,next_action) VALUES($1,$2,$3,'garten.example',1,$4,25,2,0,'complete','sample','repeat_audit')`,
      [result, f.a, id, Date.now()],
    )
    await previous.query('UPDATE app.workspace SET revision=1 WHERE id=$1', [f.a])
  } finally {
    await previous.end()
  }
  const backup = await pg.create(old.name)
  const original = new Client({ connectionString: old.urls.migrate })
  await original.connect()
  try {
    await original.query('UPDATE app.membership SET active=false WHERE user_id=$1', [f.editor.subject])
    await original.query('UPDATE app.access_grant SET revoked=true')
    await original.query('DELETE FROM auth.session')
    await original.query('DELETE FROM data.audit WHERE id=$1', [result])
  } finally {
    await original.end()
  }

  const copy = await pg.create(backup.name)
  const epoch = await restore(copy.urls.migrate, policy)
  assert.notEqual(epoch, old.epoch)
  await migrate(copy.urls.migrate, epoch, policy)
  const login = (key: string) => openDatabase({ url: copy.urls.app, role: 'app', epoch: key, policy })
  const staleWorker = () =>
    openDatabase({ url: copy.urls.worker, role: 'worker', epoch: old.epoch, policy })
  await assert.rejects(login(epoch), { code: 'recovery_required' })
  await assert.rejects(staleWorker(), { code: 'recovery_required' })
  let app: Awaited<ReturnType<typeof login>> | undefined
  const admin = new Client({ connectionString: copy.urls.migrate })
  await admin.connect()
  try {
    const fresh = await pg.create()
    await migrate(fresh.urls.migrate, fresh.epoch, policy)
    await migrate(empty.urls.migrate, old.epoch, policy)
    const installed = new Client({ connectionString: fresh.urls.migrate })
    const upgraded = new Client({ connectionString: empty.urls.migrate })
    await installed.connect()
    try {
      await upgraded.connect()
      const catalog = await migrationCatalog(installed)
      assert.deepEqual(await migrationCatalog(admin), catalog)
      assert.deepEqual(await migrationCatalog(upgraded), catalog)
      const initial = await migrationStartData(installed, fresh.epoch)
      assert.deepEqual(await migrationStartData(upgraded, old.epoch), initial)
      assert.deepEqual(
        Object.keys(initial)
          .filter((table) => initial[table]?.length)
          .sort(),
        [
          'app.autocomplete_pace',
          'app.automation_policy',
          'app.erasure_rule',
          // Which areas and rights a connection of a program can use at all.
          'app.grant_opening',
          'app.installation',
          // What can go into the trash and how it is found, parked and deleted.
          'app.trash_kind',
          'billing.compute_price',
          // The one switch that pauses the deletion of old invoices, off at the start.
          'billing.invoice_retention',
          'billing.limit_default',
          'cf_schema.change',
          // Unused identity sequences, which always have their start value.
          'data.index_monitor_id_seq',
          'data.index_page_id_seq',
          'jobs.computer_call_seq_seq',
          // How many requests each supplier gets at the same time.
          'jobs.supplier_lane',
          'pgboss.queue',
          'pgboss.version',
        ],
      )
    } finally {
      await Promise.all([installed.end(), upgraded.end()])
    }
    assert.equal((await admin.query('SELECT id FROM auth.session')).rowCount, 0)
    assert.equal((await admin.query('SELECT id FROM app.access_grant WHERE NOT revoked')).rowCount, 0)
    const check = await admin.query(
      'SELECT warning_count,pages_checked,internal_trace FROM data.audit WHERE id=$1',
      [result],
    )
    assert.deepEqual(check.rows, [{ warning_count: 0, pages_checked: 2, internal_trace: null }])
    const actor = { ...f.editor, sessionId: randomUUID() }
    await admin.query(
      `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
    VALUES($1,$2,$3,now()+interval '10 minutes',now(),now())`,
      [actor.sessionId, randomUUID(), actor.subject],
    )
    await admin.query('UPDATE app.installation SET paused=false')
    await assert.rejects(login(old.epoch), { code: 'recovery_required' })
    await assert.rejects(staleWorker(), { code: 'recovery_required' })
    app = await login(epoch)
    await assert.rejects(dashboard(app, f.editor), { code: 'unauthorized' })
    await assert.rejects(requireGrant(app, f.apiKey.identity), { code: 'unauthorized' })
    await assert.rejects(requireGrant(app, f.grant.identity), { code: 'unauthorized' })
    assert.equal((await dashboard(app, actor)).sites.length, 0)
    // Replay the independent deletion before confirming a new assignment.
    await admin.query('DELETE FROM data.audit WHERE id=$1', [result])
    await admin.query('UPDATE app.membership SET active=true WHERE user_id=$1', [actor.subject])
    assert.equal((await dashboard(app, actor)).sites[0]?.latest, null)
    const accepted = await startAudit(app, actor, f.a, randomUUID(), standard)
    assert.equal(
      (await dashboard(app, actor)).sites[0]?.operations[0]?.operationId,
      accepted.operationId,
    )
    await assert.rejects(startAudit(app, actor, f.b, randomUUID(), standard), { code: 'not_found' })
  } finally {
    await Promise.all([admin.end(), app?.close()])
  }
})
