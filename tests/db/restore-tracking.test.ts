import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { digest } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import { sources } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'
import { beforeMigration } from './before-migration.ts'

await test('reconfirming a restored counter keeps its history but does not restore authority', async () => {
  await using t = await setup()
  const { app, admin } = t
  const { owner, other, reader, editor, a, b, c } = t.fixture
  const id = randomUUID()
  const fingerprint = digest(randomUUID())
  const prior = randomUUID()
  const attach = () =>
    moduleCommand('monitoring', app, owner, a, (tx, scope) =>
      sources.attach(tx, scope, 'monitoring', {
        id,
        provider: 'tracking',
        target: id,
        label: scope.domain,
        sealed: null,
        fingerprint,
      }),
    )
  const confirm = (actor: Principal = owner, site = a, requested: string = id, stamp?: string) =>
    moduleCommand('monitoring', app, actor, site, (tx, scope) =>
      sources.restoreTracking(tx, scope, requested, stamp),
    )
  assert.equal(await attach(), id)
  const snapshot = { kind: 'traffic', current: { period: { to: '2026-03-30' } } }
  await admin.query(
    `UPDATE data.measurement_source SET epoch=$2,attempted_at=112,fetched_at=111,received_at=108,
     lease=gen_random_uuid(),failure='access',snapshot=$3 WHERE id=$1`,
    [id, prior, snapshot],
  )
  await admin.query(
    `INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at,fetched_at,lease,series)
       SELECT id,28,'{}',data.period_binding(s),112,111,gen_random_uuid(),'{"visits":42}'
         FROM data.measurement_source s WHERE s.id=$1`,
    [id],
  )
  await admin.query(
    `INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at)
       VALUES($1,7,'{}',repeat('0',64),101)`,
    [id],
  )
  await admin.query(
    `INSERT INTO data.visitor_course(source,span,definition,read_at,reading)
       VALUES($1,28,repeat('b',64),111,'{"goals":8}')`,
    [id],
  )
  await admin.query(
    `INSERT INTO data.vital_page(source,path,fetched_at,attempted_at,result,lease)
       VALUES($1,'/done',111,112,'{"lcp":512}',NULL),($1,'/pending',111,112,NULL,gen_random_uuid())`,
    [id],
  )
  await admin.query(
    `INSERT INTO data.page_behavior(source,day,path,event,target,count)
       SELECT $1,floor(extract(epoch FROM statement_timestamp())/86400)::int,'/done',event,target,n
       FROM (VALUES('view','',10),('cell','1',4),('75','',7)) AS e(event,target,n)`,
    [id],
  )
  const row = async () =>
    (
      await admin.query<Record<string, unknown> & { epoch: string; label: string }>(
        `SELECT id,workspace_id,organization_id,customer_id,feature,epoch,provider,target,label,
      fingerprint,created_at,fetched_at,snapshot,attempted_at,received_at,lease,failure
      FROM data.measurement_source WHERE id=$1`,
        [id],
      )
    ).rows[0]!
  const before = await row()
  assert.equal(before.epoch, prior)
  await assert.rejects(
    app.entry((tx) =>
      tx.execute(
        "SELECT data.restore_tracking(gen_random_uuid(),gen_random_uuid(),'garten.example',NULL)",
      ),
    ),
  )
  const proof = await confirm()
  assert.ok(proof && proof !== 'active')
  const renew = async (actor: Principal = owner, site = a, requested: string = id) =>
    (await confirm(actor, site, requested, proof)) === 'active'
  assert.equal(await confirm(owner, a, id, digest('stale stamp')), null)
  await assert.rejects(renew(reader))
  await assert.rejects(renew(editor))
  await assert.rejects(renew(other))
  assert.equal(await renew(owner, b), false)
  assert.equal(await renew(owner, a, randomUUID()), false)
  assert.equal(await renew(other, c).catch(() => false), false)
  await admin.query('INSERT INTO app.erasure(digest,erased_at) VALUES($1,120)', [fingerprint])
  assert.equal(await renew(), false)
  await admin.query('DELETE FROM app.erasure WHERE digest=$1', [fingerprint])
  await admin.query("UPDATE data.measurement_source SET target='connect' WHERE id=$1", [id])
  assert.equal(await renew(), false)
  await admin.query(
    "UPDATE data.measurement_source SET target=id::text,label='another.example' WHERE id=$1",
    [id],
  )
  assert.equal(await renew(), false)
  await admin.query('UPDATE data.measurement_source SET label=$2 WHERE id=$1', [id, before.label])
  assert.deepEqual(await row(), before)

  assert.equal(await renew(), true)
  assert.deepEqual(await row(), {
    ...before,
    epoch: t.epoch,
    attempted_at: null,
    received_at: null,
    lease: null,
    failure: null,
  })
  const history = async () =>
    (
      await admin.query<Record<string, unknown>>(
        `SELECT p.span,p.series,p.lease,p.binding=data.period_binding(s) AS bound,c.reading
     FROM data.measurement_source s JOIN data.dashboard_period p ON s.id=p.source
     LEFT JOIN data.visitor_course c USING(source,span,selection) WHERE s.id=$1`,
        [id],
      )
    ).rows
  assert.deepEqual(await history(), [
    {
      span: 28,
      series: { visits: 42 },
      lease: null,
      bound: true,
      reading: { goals: 8 },
    },
  ])
  assert.deepEqual(
    (await admin.query('SELECT path,result FROM data.vital_page WHERE source=$1', [id])).rows,
    [{ path: '/done', result: { lcp: 512 } }],
  )
  assert.deepEqual(
    (
      await admin.query('SELECT event,count FROM data.page_behavior WHERE source=$1 ORDER BY event', [
        id,
      ])
    ).rows,
    [
      { event: '75', count: 7 },
      { event: 'cell', count: 4 },
      { event: 'view', count: 10 },
    ],
  )
  const report = await moduleCommand('monitoring', app, owner, a, (tx, scope) =>
    sources.behavior(tx, scope, { id, page: null }),
  )
  assert.deepEqual(report?.summaries?.[0], {
    path: '/done',
    views: 10,
    scroll75: 7,
    clicks: 4,
    dead: null,
    rage: null,
  })
  // A retry never clears a new visit or refresh lease.
  await admin.query(
    'UPDATE data.measurement_source SET received_at=200,attempted_at=210,lease=gen_random_uuid() WHERE id=$1',
    [id],
  )
  const active = await row()
  assert.equal(await confirm(), 'active')
  assert.equal(await confirm(owner, a, id, proof), 'active')
  assert.deepEqual(await row(), active)
  assert.equal((await history()).length, 1)
  await admin.query('UPDATE data.measurement_source SET fingerprint=$2 WHERE id=$1', [
    id,
    digest(randomUUID()),
  ])
  assert.deepEqual(await history(), [])
})

await test('upgrading a populated archive alone never reactivates a counter', async () => {
  await using stack = new AsyncDisposableStack()
  const { db, f, upgrade } = await beforeMigration(stack, 'restored_tracking.sql')
  const sid = randomUUID()
  const archived = randomUUID()
  await db.query(
    `INSERT INTO data.measurement_source(
       workspace_id,organization_id,customer_id,feature,id,epoch,provider,target,label,fingerprint,
       created_at,fetched_at,snapshot)
     SELECT id,organization_id,customer_id,'monitoring',$2::uuid,$3,'tracking',$2::uuid::text,
       domain,$4,100,200,'{"current":{"period":{"to":"2026-03-30"}}}'
     FROM app.workspace WHERE id=$1`,
    [f.a, sid, archived, digest(randomUUID())],
  )
  await db.query(
    `INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at,fetched_at,series)
     SELECT id,28,'{}',data.period_binding(s),201,201,'{"visits":42}'
     FROM data.measurement_source s WHERE s.id=$1`,
    [sid],
  )
  await db.query('COMMIT')
  const read = async () =>
    (
      await db.query<Record<string, unknown>>(
        `SELECT s.epoch,s.target,s.fingerprint,p.series,p.binding
     FROM data.measurement_source s JOIN data.dashboard_period p ON p.source=s.id
     WHERE s.id=$1`,
        [sid],
      )
    ).rows
  const before = await read()
  assert.equal(before.length, 1)
  assert.equal(before[0]?.epoch, archived)
  await upgrade('next')
  assert.deepEqual(await read(), before)
})
