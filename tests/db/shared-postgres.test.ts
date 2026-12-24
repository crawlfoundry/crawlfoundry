import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client, Pool } from 'pg'
import { seed } from '@crawlfoundry/database/testing'
import { grantAgent, schemaKey, sharedPostgres } from '../../tools/shared-postgres.ts'

async function open(connectionString: string, name?: string) {
  const db = new Client({ connectionString, ...(name && { application_name: name }) })
  await db.connect()
  return db
}
const backend = async (db: Client) =>
  (await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid

await test('a kept connection starts clean and only answers the same account', async () => {
  await using pg = await sharedPostgres()
  // A new copy, so no earlier file of this process left connections to it.
  const { urls } = await pg.create((await pg.installed()).name)
  const first = await open(urls.migrate)
  const pid = await backend(first)
  await first.query(`SET statement_timeout=1234; SET cf.epoch='left'; LISTEN cf_left; PREPARE cf_left AS SELECT 1;
    SELECT pg_advisory_lock(77); CREATE TEMP TABLE cf_left(id integer)`)
  await first.end()
  const second = await open(urls.migrate)
  assert.equal(await backend(second), pid)
  const { rows } = await second.query(`SELECT current_setting('statement_timeout') AS timeout,
    coalesce(current_setting('cf.epoch',true),'') AS epoch,
    (SELECT count(*)::integer FROM pg_listening_channels()) AS channels,
    (SELECT count(*)::integer FROM pg_prepared_statements) AS prepared,
    (SELECT count(*)::integer FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid()) AS locks,
    to_regclass('pg_temp.cf_left') AS temporary`)
  assert.deepEqual(rows, [
    { timeout: '0', epoch: '', channels: 0, prepared: 0, locks: 0, temporary: null },
  ])
  // An open transaction ends with its connection.
  await second.query('BEGIN')
  await second.end()
  const third = await open(urls.migrate)
  assert.notEqual(await backend(third), pid)
  await third.end()
  const wrong = new URL(urls.migrate)
  wrong.password = 'wrong'
  await assert.rejects(open(wrong.href), { code: '28P01' })

  // Services recognize each other by this name, so it ends with the connection.
  const named = async (db: Client) =>
    (
      await db.query(`SELECT FROM pg_stat_activity
        WHERE application_name='cf-kept' AND datname=current_database()`)
    ).rowCount
  const service = await open(urls.migrate, 'cf-kept')
  const watcher = await open(urls.migrate)
  assert.equal(await named(watcher), 1)
  const kept = await backend(service)
  await service.end()
  const deadline = performance.now() + 5000
  while (await named(watcher)) {
    assert.ok(performance.now() < deadline, 'An unused connection still has the name of its service')
    await delay(5)
  }
  const again = await open(urls.migrate, 'cf-kept')
  assert.equal(await backend(again), kept)
  assert.equal(await named(watcher), 1)
  await Promise.all([again.end(), watcher.end()])

  // A client that gives up while a connection is still being reset leaves nothing behind that
  // would keep the process from ending.
  const active = () => process.getActiveResourcesInfo().filter((name) => name === 'TCPSocketWrap').length
  const last = await open(urls.migrate, 'cf-given-up')
  const busy = active()
  const ended = last.end()
  const waiting = new Client({ connectionString: urls.migrate, application_name: 'cf-given-up' })
  // Giving up rejects the connection, which is what this step is about.
  waiting.connect().catch(() => undefined)
  await new Promise<void>((done) => process.nextTick(done))
  await Promise.all([ended, waiting.end()])
  assert.equal(active(), busy - 1)

  const pool = new Pool({ connectionString: urls.migrate, max: 2 })
  await Promise.all([pool.query('SELECT 1'), pool.query('SELECT 1')])
  await pool.end()
})

await test('a returned database has its first rows again, and a changed schema is not reused', async () => {
  const state = async (url: string) => {
    const db = await open(url)
    const { rows } = await db.query(`SELECT (SELECT count(*)::integer FROM app.organization) AS teams,
      (SELECT count(*)::integer FROM pgboss.queue) AS queues,
      (SELECT jsonb_agg(to_jsonb(i)-'epoch') FROM app.installation i) AS installation,
      to_regclass('app.cf_left') AS added`)
    await db.end()
    return rows[0] as Record<string, unknown>
  }
  const run = async (change?: string) => {
    await using pg = await sharedPostgres()
    const copy = await pg.installed()
    const initial = await state(copy.urls.migrate)
    await seed(copy.urls.migrate, copy.epoch)
    if (change) {
      const db = await open(copy.urls.migrate)
      await db.query(change)
      await db.end()
    }
    return { name: copy.name, initial }
  }
  const first = await run('DELETE FROM pgboss.queue')
  assert.equal(first.initial.teams, 0)
  // The second return only looks at tables whose counters moved.
  const second = await run('UPDATE app.installation SET paused=true; DELETE FROM pgboss.queue')
  assert.deepEqual(second, first)
  const third = await run('CREATE TABLE app.cf_left(id integer)')
  assert.deepEqual(third, first)
  const fourth = await run('TRUNCATE pgboss.queue CASCADE')
  assert.deepEqual(fourth.initial, first.initial)
  assert.notEqual(fourth.name, first.name)
  assert.deepEqual((await run()).initial, first.initial)
})

await test('a live copy follows the rules of a real installation in its service mode', async () => {
  await using pg = await sharedPostgres()
  const state = async (url: string) => {
    const db = await open(url)
    const { rows } = await db.query<{ simulated: boolean; mode: string; epoch: string }>(
      'SELECT billing.test_profile() AS simulated,service_mode AS mode,epoch FROM app.installation',
    )
    await db.end()
    return rows
  }
  const [cloud, own, sample] = [await pg.live('cloud'), await pg.live(), await pg.installed()]
  assert.deepEqual(await state(cloud.urls.migrate), [
    { simulated: false, mode: 'cloud', epoch: cloud.epoch },
  ])
  assert.deepEqual(await state(own.urls.migrate), [
    { simulated: false, mode: 'selfhost', epoch: own.epoch },
  ])
  assert.deepEqual(await state(sample.urls.migrate), [
    { simulated: true, mode: 'selfhost', epoch: sample.epoch },
  ])
  const copy = await pg.create(cloud.name)
  assert.deepEqual(await state(copy.urls.migrate), await state(cloud.urls.migrate))
})

await test('an upgrade run takes a live copy through the previous schema', async () => {
  const before = process.env.CF_TEST_UPGRADE
  // Every migration run stores its steps in one transaction.
  const runs = async (upgrade: '0' | '1') => {
    process.env.CF_TEST_UPGRADE = upgrade
    await using pg = await sharedPostgres()
    const { urls } = await pg.live('connect-cloud')
    const db = await open(urls.migrate)
    const { rows } = await db.query<{ runs: number; steps: number; first: number; mode: string }>(
      `SELECT count(DISTINCT xmin::text)::integer AS runs,count(*)::integer AS steps,
        count(*) FILTER(WHERE xmin::text=(SELECT xmin::text FROM cf_schema.change WHERE id=1))::integer AS first,
        (SELECT service_mode FROM app.installation) AS mode FROM cf_schema.change`,
    )
    await db.end()
    return rows[0]!
  }
  try {
    const fresh = await runs('0')
    assert.deepEqual(fresh, { runs: 1, steps: fresh.steps, first: fresh.steps, mode: 'connect-cloud' })
    assert.deepEqual(await runs('1'), { ...fresh, runs: 2, first: 1 })
  } finally {
    if (before === undefined) delete process.env.CF_TEST_UPGRADE
    else process.env.CF_TEST_UPGRADE = before
  }
})

await test('the agent has the rights of its setup file and no others', async () => {
  await using pg = await sharedPostgres()
  const db = await open((await pg.installed()).urls.migrate)
  const rights = async () =>
    (
      await db.query<{
        name: string
        may: string
      }>(`SELECT c.oid::regclass::text AS name,g.privilege_type AS may
        FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) g WHERE g.grantee='cf_agent'::regrole
      UNION ALL SELECT concat(a.attrelid::regclass,'.',a.attname),g.privilege_type
        FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) g WHERE g.grantee='cf_agent'::regrole
      UNION ALL SELECT p.oid::regprocedure::text,g.privilege_type
        FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) g WHERE g.grantee='cf_agent'::regrole
      UNION ALL SELECT n.nspname::text,g.privilege_type
        FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) g WHERE g.grantee='cf_agent'::regrole
      ORDER BY 1,2`)
    ).rows
  try {
    // What the template got from migrations alone would be missing after the second setup.
    const initial = await rights()
    assert.ok(initial.length)
    await grantAgent(db)
    assert.deepEqual(await rights(), initial)
    await db.query(`GRANT SELECT ON app.organization TO cf_agent;
      GRANT UPDATE(name) ON app.organization TO cf_agent; GRANT USAGE ON SCHEMA billing TO cf_agent;
      GRANT EXECUTE ON FUNCTION billing.lock_book(uuid,text) TO cf_agent`)
    assert.equal((await rights()).length, initial.length + 4)
    await grantAgent(db)
    assert.deepEqual(await rights(), initial)
  } finally {
    await db.end()
  }
})

await test('cleaning up keeps every template in use and removes the copies nobody holds', async () => {
  await using stack = new AsyncDisposableStack()
  const pg = stack.use(await sharedPostgres())
  const url = new URL((await pg.installed()).urls.migrate)
  url.username = 'test_admin'
  url.password = pg.ownerPassword
  url.pathname = '/postgres'
  const admin = await open(url.href)
  stack.defer(() => admin.end())
  const hex = (bytes: number) => randomBytes(bytes).toString('hex')
  const key = process.env.CF_TEST_SCHEMA ?? (await schemaKey())
  const other = hex(12)
  const id = hex(4)
  const template = (schema: string, name: string) => `cf_template_${schema}_${name}_${id}`
  const now = Date.now()
  const old = now - 3 * 3600_000
  const remove = async (name: string) => {
    await admin.query('DELETE FROM template_state WHERE template=$1', [name])
    await admin.query(`DROP DATABASE IF EXISTS ${name}`)
  }
  // Empty databases of kinds that no other test asks for.
  async function add(name: string, note: string | number, used?: number) {
    stack.defer(() => remove(name))
    if (used) await admin.query("INSERT INTO template_state VALUES($1,'{}',NULL,$2)", [name, used])
    await admin.query(`CREATE DATABASE ${name} TEMPLATE template0`)
    await admin.query(`COMMENT ON DATABASE ${name} IS '${note}'`)
    return name
  }
  const kept = [
    // This schema, although its last use is hours ago.
    await add(template(key, 'idle'), old, old),
    // Another schema, prepared hours ago, that a run still uses.
    await add(template(other, 'used'), old, now),
    await add('cf_test_' + hex(12), now),
  ]
  const gone = [
    await add(template(other, 'idle'), old, old),
    await add('cf_live_' + hex(12), old),
    await add('cf_test_' + hex(12), `free ${template(key, 'idle')} ${old}`),
    await add('cf_live_' + hex(12), `free ${template(other, 'used')} ${now}`),
  ]
  // Preparing something new cleans up.
  const added = template(key, 'new')
  stack.defer(() => remove(added))
  await pg.prepare({
    profile: 'test',
    suffix: added.slice(('cf_template_' + key).length),
    build: () => Promise.resolve(null),
  })
  const { rows } = await admin.query<{ datname: string }>(
    'SELECT datname FROM pg_database WHERE datname=ANY($1)',
    [[...kept, ...gone]],
  )
  assert.deepEqual(rows.map(({ datname }) => datname).sort(), kept.toSorted())
  const states = await admin.query('SELECT FROM template_state WHERE template=ANY($1)', [gone])
  assert.equal(states.rowCount, 0)
})
