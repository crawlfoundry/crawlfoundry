import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { maintain } from '@crawlfoundry/database/operator'
import { randomUUID } from 'node:crypto'
import { Client, Pool } from 'pg'
import { sql } from 'drizzle-orm'
import { bind, listScopes, openDatabase } from '@crawlfoundry/database'
import { dashboard, startAudit, policy, getOperation, requireGrant, digest } from '@crawlfoundry/core'
import { setup, standard } from '../setup.ts'

await test('forced RLS with a real pooled login, denied same-tenant writes, cross-tenant reads and reused connections', async () => {
  await using t = await setup()
  const { a, b, c, owner, editor, reader, other, grant } = t.fixture
  const first = await startAudit(t.app, editor, a, randomUUID(), standard)
  await startAudit(t.app, owner, b, randomUUID(), standard)
  await startAudit(t.app, other, c, randomUUID(), standard)
  assert.deepEqual(
    (await dashboard(t.app, editor)).sites.map((s) => s.workspaceId),
    [a],
  )
  assert.equal((await dashboard(t.app, reader)).sites.length, 1)
  await assert.rejects(startAudit(t.app, reader, a, randomUUID(), standard), { code: 'forbidden' })
  await assert.rejects(getOperation(t.app, owner, b, first.operationId), { code: 'not_found' })
  await assert.rejects(getOperation(t.app, editor, b, first.operationId), { code: 'not_found' })
  await assert.rejects(getOperation(t.app, owner, c, first.operationId), { code: 'not_found' })
  await assert.rejects(startAudit(t.app, grant.identity, a, randomUUID(), standard), {
    code: 'forbidden',
  })
  for (const role of ['app', 'worker'] as const) {
    const pool = new Pool({ connectionString: t.urls[role], max: 1 })
    try {
      const probe =
        await pool.query(`SELECT rolsuper,rolbypassrls,has_database_privilege(current_database(),'CREATE') AS ddl,
     has_schema_privilege('data','CREATE') AS schema,has_schema_privilege('pgboss','CREATE') AS queue,
     pg_has_role(current_user,'cf_migrate','member') AS owner FROM pg_roles WHERE rolname=current_user`)
      assert.deepEqual(probe.rows, [
        { rolsuper: false, rolbypassrls: false, ddl: false, schema: false, queue: false, owner: false },
      ])
      for (const table of ['app.workspace', 'jobs.operation']) {
        assert.equal((await pool.query('SELECT * FROM ' + table)).rowCount, 0)
      }
      for (const statement of [
        'CREATE TABLE app.leak(id int)',
        'CREATE SCHEMA other',
        'SET ROLE cf_migrate',
        'SELECT * FROM auth.session',
        'SELECT * FROM app.membership',
        'SELECT * FROM data.daily_report',
        "SELECT data.daily_authority('x',null,null)",
        role === 'app' ? 'SELECT data.due_reports()' : "SELECT data.take_daily('[]'::jsonb)",
        role === 'app'
          ? 'SELECT data.deliver_report(gen_random_uuid())'
          : 'SELECT data.continue_daily(NULL,NULL,NULL)',
        role === 'app'
          ? 'SELECT data.daily_period_open(NULL,NULL,NULL,1)'
          : 'SELECT data.take_daily_period(gen_random_uuid(),gen_random_uuid(),30)',
        'SELECT * FROM billing.wallet',
        'SELECT * FROM app.access_grant',
        'UPDATE app.workspace SET organization_id=gen_random_uuid()',
        'ALTER TABLE jobs.operation DISABLE ROW LEVEL SECURITY',
      ]) {
        await assert.rejects(pool.query(statement), { code: '42501' })
      }
      await assert.rejects(
        pool.query('INSERT INTO jobs.operation(id,workspace_id) VALUES (gen_random_uuid(),$1)', [b]),
        { code: '42501' },
      )
    } finally {
      await pool.end()
    }
  }
  const db = await openDatabase({ url: t.urls.app, role: 'app', policy, epoch: t.epoch, size: 1 })
  try {
    const empty = async () =>
      db.read(editor, async (tx) => {
        assert.equal((await tx.execute(sql`SELECT id FROM jobs.operation`)).rowCount, 0)
        return (await tx.execute(sql`SELECT pg_backend_pid() AS pid`)).rows[0]?.pid
      })
    const pid = await empty()
    await db.write(editor, async (tx) => {
      const [s] = await listScopes(tx, a)
      assert.ok(s)
      await bind(tx, s, 'start')
      assert.deepEqual((await tx.execute(sql`SELECT workspace_id FROM jobs.operation`)).rows, [
        { workspace_id: a },
      ])
      assert.equal((await tx.execute(sql`SELECT id FROM app.workspace WHERE id=${b}`)).rowCount, 0)
      assert.equal((await tx.execute(sql`SELECT id FROM app.workspace WHERE id=${c}`)).rowCount, 0)
    })
    assert.equal(await empty(), pid)
    await assert.rejects(
      db.write(editor, async (tx) => {
        const [s] = await listScopes(tx, a)
        assert.ok(s)
        await bind(tx, s, 'start')
        await tx.execute(sql`INSERT INTO jobs.operation(id,workspace_id,organization_id,customer_id,actor,created_at,status,input,result_id,price_version,access_revision)
    VALUES(gen_random_uuid(),${b},${s.org},${s.customer},${s.actor},1,'queued','{}',gen_random_uuid(),1,${s.stamp})`)
      }),
      { code: 'forbidden' },
    )
    assert.equal(await empty(), pid)
    await db.write(editor, async (tx) => {
      const [s] = await listScopes(tx, a)
      assert.ok(s)
      await bind(tx, s, 'start')
      await t.admin.query('DELETE FROM app.assignment WHERE user_id=$1', [editor.subject])
      assert.equal((await tx.execute(sql`SELECT * FROM jobs.operation`)).rowCount, 0)
    })
    assert.equal((await dashboard(t.app, editor)).sites.length, 0)
    await assert.rejects(requireGrant(t.app, grant.identity), { code: 'unauthorized' })
  } finally {
    await db.close()
  }
})

await test('old code cannot assert permissions after an independent rule change', async () => {
  await using t = await setup()
  const { reader, owner, grant } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const before = await dashboard(t.app, reader)
  const rules = JSON.stringify({
    read: ['owner', 'admin', 'manage', 'edit'],
    start: ['owner', 'admin', 'manage'],
  })
  await t.admin.query('UPDATE app.installation SET policy=$1', [rules])
  await assert.rejects(dashboard(t.app, owner), { code: 'recovery_required' })
  const current = await openDatabase({ url: t.urls.app, role: 'app', epoch: t.epoch, policy: rules })
  try {
    assert.equal((await dashboard(current, reader)).sites.length, 0)
    const after = await dashboard(current, owner)
    assert.equal(after.sites[0]?.revision, before.sites[0]?.revision)
    assert.notEqual(after.sites[0]?.accessRevision, before.sites[0]?.accessRevision)
    await assert.rejects(requireGrant(current, grant.identity), { code: 'unauthorized' })
    const issued = z.object({ token: z.string() }).parse(
      await maintain(t.urls.migrate, t.epoch, {
        action: 'grant',
        client: grant.identity.client,
        kind: 'mcp',
        email: 'owner@demo.example',
        workspace: t.fixture.a,
        origin: new URL(grant.identity.resource).origin,
      }),
    )
    const fresh = { ...grant.identity, digest: digest(issued.token) }
    assert.equal(await requireGrant(current, fresh), t.fixture.a)
    await t.admin.query('UPDATE app.installation SET enabled=false')
    assert.equal((await dashboard(current, owner)).sites.length, 0)
    await assert.rejects(requireGrant(current, fresh), { code: 'unauthorized' })
    await assert.rejects(startAudit(current, owner, t.fixture.a, randomUUID(), standard), {
      code: 'not_found',
    })
  } finally {
    await current.close()
  }
})

await test('schema mismatch prevents a runtime start, including a newer queue schema', async () => {
  await using t = await setup()
  const runtime = () =>
    openDatabase({ url: t.urls.app, role: 'app', epoch: t.epoch, policy, onError: () => undefined })
  await t.admin.query('UPDATE pgboss.version SET version=version+1')
  await assert.rejects(runtime(), /schema|version/i)
  await t.admin.query('UPDATE pgboss.version SET version=version-1')
  const client = new Client({ connectionString: t.urls.migrate })
  await client.connect()
  try {
    await client.query('DELETE FROM cf_schema.change WHERE id=2')
  } finally {
    await client.end()
  }
  await assert.rejects(runtime(), /runtime role or schema/)
})
