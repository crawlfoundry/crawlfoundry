import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from 'pg'
import { exportService, exportSources, policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { restore } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { Upstream } from '../../deploy/manifest.ts'
import { disposablePostgres } from '../../tools/postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { answeredReport } from '../capabilities/reports.ts'
import { checkFunctionAccess, migrationStartData } from './migration-catalog.ts'

const bin = process.env.CF_TEST_PG_BIN
const docker = process.env.CF_TEST_PG_DOCKER === '1'
const skip = !bin && !docker && 'Set CF_TEST_PG_BIN to run pg_dump and pg_restore locally'

// A dump can turn an implicit grant into an explicit one. Compare what each
// role can actually do, including on objects created after the restore.
async function privileges(client: Client) {
  await checkFunctionAccess(client)
  const exposed = await client.query(`
    SELECT rolname FROM pg_roles CROSS JOIN pg_class c
    WHERE c.oid IN ('app.report_answer'::regclass,'data.answer_lab'::regclass,'data.answer_lab_text'::regclass,
      'data.answer_lab_check'::regclass,'jobs.answer_lab'::regclass,'jobs.answer_lab_part'::regclass) AND rolname IN ('cf_app','cf_worker','cf_agent','cf_auth')
      AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity
        OR has_any_column_privilege(rolname,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(rolname,c.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN'))`)
  assert.deepEqual(exposed.rows, [])
  await client.query('BEGIN')
  try {
    await client.query(`
      SET LOCAL ROLE cf_migrate;
      CREATE FUNCTION cf_schema.probe() RETURNS integer LANGUAGE sql AS 'SELECT 1';
      CREATE TABLE cf_schema.probe (id bigserial);
      RESET ROLE`)
    const defaults = await client.query(`
      SELECT rolname FROM pg_roles WHERE rolname ~ '^cf_' AND (
        has_function_privilege(oid,'cf_schema.probe()','EXECUTE') OR
        has_table_privilege(oid,'cf_schema.probe','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') OR
        has_sequence_privilege(oid,'cf_schema.probe_id_seq','USAGE,SELECT,UPDATE'))`)
    assert.deepEqual(defaults.rows, [{ rolname: 'cf_migrate' }])
    const result = await client.query<{
      rolname: string
      kind: string
      name: string
      rights: boolean[]
    }>(`
      WITH actors AS (SELECT oid,rolname FROM pg_roles WHERE rolname ~ '^cf_'),
      namespaces AS (SELECT oid,nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname<>'information_schema'),
      objects AS (SELECT oid,relkind FROM pg_class WHERE relnamespace IN (SELECT oid FROM namespaces)
        AND relkind IN ('r','p','m','S','v'))
      SELECT a.rolname,'schema' AS kind,n.nspname::text AS name,
        ARRAY[has_schema_privilege(a.oid,n.oid,'USAGE'),has_schema_privilege(a.oid,n.oid,'CREATE')] AS rights
      FROM actors a CROSS JOIN namespaces n
      UNION ALL
      SELECT a.rolname,'function',f.oid::regprocedure::text,ARRAY[has_function_privilege(a.oid,f.oid,'EXECUTE')]
      FROM actors a CROSS JOIN pg_proc f WHERE f.pronamespace IN (SELECT oid FROM namespaces)
      UNION ALL
      SELECT a.rolname,'relation',o.oid::regclass::text, CASE WHEN relkind='S' THEN
        ARRAY(SELECT has_sequence_privilege(a.oid,o.oid,p) FROM unnest(ARRAY['SELECT','UPDATE','USAGE']) p)
      ELSE ARRAY(SELECT has_table_privilege(a.oid,o.oid,p) FROM
        unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p) END
      FROM actors a CROSS JOIN objects o
      UNION ALL
      SELECT a.rolname,'column',o.oid::regclass::text||'.'||quote_ident(t.attname),
        ARRAY(SELECT has_column_privilege(a.oid,o.oid,t.attnum,p) FROM unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) p)
      FROM actors a CROSS JOIN objects o JOIN pg_attribute t ON t.attrelid=o.oid
      WHERE t.attnum>0 AND NOT t.attisdropped AND o.relkind<>'S'
      ORDER BY 1,2,3`)
    return result.rows
  } finally {
    await client.query('ROLLBACK')
  }
}

async function reportBackup(db: Awaited<ReturnType<typeof testDatabase>>, admin: Client) {
  const { urls, epoch } = db
  const fixture = await seed(urls.migrate, epoch)
  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  try {
    const { id, question } = await answeredReport({ admin, app, fixture })
    const files = exportService(app, exportSources(app)).organization
    const file = await files.create(fixture.owner, fixture.org, { kind: 'reports.list', format: 'json' })
    return { id, question, file: file.id, person: fixture.reader.subject }
  } finally {
    await app.close()
  }
}

async function replayDeletion(
  db: Client,
  { id, question, file, person }: Awaited<ReturnType<typeof reportBackup>>,
) {
  const answers = () =>
    db.query('SELECT question FROM app.report_answer WHERE document_id=$1 ORDER BY slot', [id])
  assert.deepEqual((await answers()).rows, [{ question: null }, { question }])
  assert.equal((await db.query('SELECT FROM app.report_release WHERE document_id=$1', [id])).rowCount, 0)
  const parts = () =>
    db.query<{ content: Buffer }>('SELECT content FROM app.export_part WHERE file_id=$1 ORDER BY n', [
      file,
    ])
  assert.ok(
    Buffer.concat((await parts()).rows.map((part) => part.content))
      .toString()
      .includes(question),
  )
  const replay = await db.query(
    "SELECT app.repeat_erasures(ARRAY[encode(sha256(convert_to('person:'||$1::text,'UTF8')),'hex')]) AS n",
    [person],
  )
  assert.deepEqual(replay.rows, [{ n: 1 }])
  const erased = await db.query(
    "SELECT app.erase_step(id,500)->>'state' AS state FROM app.closure WHERE kind='person' AND target=$1",
    [person],
  )
  assert.deepEqual(erased.rows, [{ state: 'erased' }])
  assert.equal((await answers()).rowCount, 0)
  assert.equal((await parts()).rowCount, 0)
  assert.equal(
    (await db.query('SELECT FROM app.export_file WHERE id=$1 AND expires_at<=app.slug_now()', [file]))
      .rowCount,
    1,
  )
  assert.equal((await db.query('SELECT FROM data.document WHERE id=$1', [id])).rowCount, 1)
}

await test('pg_restore preserves data and grants across clusters', { skip }, async (suite) => {
  const { postgres } = Upstream.parse(JSON.parse(await readFile('deploy/templates/images.json', 'utf8')))
  assert.ok(postgres)
  const image = postgres.image + '@' + postgres.manifest
  // Match deploy/recovery.ts. Keep the synthetic password out of command lines.
  function archive(url: URL, input?: Buffer, missingRole = false) {
    const tool = input ? 'pg_restore' : 'pg_dump'
    const tracking = url.pathname === '/cf_umami'
    const args = ['--no-owner', '--no-password', '-h', url.hostname, '-p', url.port]
    args.push('-U', url.username, '-d', url.pathname.slice(1))
    if (tracking) args.push('--no-privileges')
    if (input)
      args.push(
        '--exit-on-error',
        '--single-transaction',
        tracking ? '--role=cf_umami_owner' : '--role=cf_migrate',
      )
    else args.push('--format=custom')
    const command = docker
      ? 'docker'
      : join(bin ?? '', tool + (process.platform === 'win32' ? '.exe' : ''))
    if (docker)
      args.unshift(
        '--host=unix:///var/run/docker.sock',
        'run',
        '--rm',
        '--interactive',
        '--network=host',
        '--env=PGPASSWORD',
        image,
        tool,
      )
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => /^(path|systemroot|temp|tmp|home)$/i.test(key)),
    )
    const result = spawnSync(command, args, {
      input,
      env: { ...env, PGPASSWORD: url.password },
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 32 * 1024 * 1024,
    })
    assert.ifError(result.error)
    assert.equal(result.status, missingRole ? 1 : 0, result.stderr.toString().slice(-400))
    if (missingRole) assert.match(result.stderr.toString(), /cf_agent/)
    return result.stdout
  }

  await using source = await disposablePostgres()
  await using target = await disposablePostgres()
  await using resources = new AsyncDisposableStack()
  async function connect(url: URL) {
    const client = new Client({ connectionString: url.href })
    await client.connect()
    resources.defer(() => client.end())
    return client
  }
  async function cluster(pg: typeof source, db: Awaited<ReturnType<typeof source.create>>) {
    const url = new URL(db.urls.migrate)
    assert.equal(url.hostname, '127.0.0.1')
    assert.match(url.pathname, /^\/cf_test_[0-9a-f]{24}$/)
    url.username = 'test_admin'
    url.password = pg.ownerPassword
    const client = await connect(url)
    await client.query(
      'CREATE ROLE cf_umami_owner NOLOGIN NOINHERIT; CREATE ROLE cf_umami NOLOGIN NOINHERIT',
    )
    await client.query('CREATE DATABASE cf_umami OWNER cf_umami_owner TEMPLATE template0')
    await client.query('REVOKE ALL ON DATABASE cf_umami FROM PUBLIC')
    const tracking = new URL('/cf_umami', url)
    return { db, url, client, tracking, events: await connect(tracking) }
  }
  const from = await cluster(source, await testDatabase(source))
  const to = await cluster(target, await target.create())
  assert.notEqual(from.url.port, to.url.port)
  const report = await reportBackup(from.db, from.client)
  await from.client.query(await readFile('deploy/agent-role.sql', 'utf8'))
  const dump = archive(from.url)
  assert.equal(dump.subarray(0, 5).toString(), 'PGDMP')
  // An absent grantee must roll the entire import back and permit a clean retry.
  archive(to.url, dump, true)
  assert.deepEqual((await to.client.query("SELECT to_regclass('cf_schema.change') AS history")).rows, [
    { history: null },
  ])
  await to.client.query('CREATE ROLE cf_agent NOLOGIN NOINHERIT')
  archive(to.url, dump)
  assert.deepEqual(
    await migrationStartData(to.client, from.db.epoch),
    await migrationStartData(from.client, from.db.epoch),
  )
  assert.deepEqual(await privileges(to.client), await privileges(from.client))
  const isolated = await to.client.query(`
      SELECT rolname FROM pg_roles WHERE rolname ~ '^cf_' AND (
        (rolname IN ('cf_agent','cf_umami','cf_umami_owner') AND
          (rolcanlogin OR has_database_privilege(oid,current_database(),'CONNECT'))) OR
        (rolname<>'cf_umami_owner' AND has_database_privilege(oid,'cf_umami','CONNECT')))`)
  assert.deepEqual(isolated.rows, [])
  const epoch = await restore(to.db.urls.migrate, policy)
  assert.notEqual(epoch, from.db.epoch)
  const history = 'SELECT id,applied_at FROM cf_schema.change ORDER BY id'
  assert.deepEqual((await to.client.query(history)).rows, (await from.client.query(history)).rows)
  assert.deepEqual((await to.client.query('SELECT epoch,paused FROM app.installation')).rows, [
    { epoch, paused: true },
  ])
  await suite.test(
    'replaying an account deletion removes restored replies and export bytes',
    async () => {
      await replayDeletion(await connect(new URL(to.db.urls.migrate)), report)
    },
  )

  // Tracking is a separate archive. Its old runtime grants must not travel.
  await from.events.query(`
      SET ROLE cf_umami_owner;
      CREATE TABLE public.event(id bigint GENERATED ALWAYS AS IDENTITY (START WITH 9007199254740993));
      INSERT INTO public.event DEFAULT VALUES;
      GRANT SELECT ON public.event TO cf_umami`)
  archive(to.tracking, archive(from.tracking))
  const events = await to.events.query(`
      SELECT id,nextval('public.event_id_seq') AS next,has_table_privilege('cf_umami','public.event','SELECT') AS access
      FROM public.event`)
  assert.deepEqual(events.rows, [{ id: '9007199254740993', next: '9007199254740994', access: false }])
})
