import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from 'pg'
import { migrate, schemaLevel, validateHistory } from '@crawlfoundry/database/migrate'
import { policy } from '@crawlfoundry/core'
import { disposablePostgres } from '../../tools/postgres.ts'
import { compactFile, compactLevel } from '../../packages/database/src/compact.ts'
import { files } from '../../packages/database/src/history.ts'
import { migrationCatalog, migrationStartData } from './migration-catalog.ts'
import { digest, pack, unpack } from '../../tools/install-baseline.ts'

async function checkQueueAccess(db: Client) {
  const { rows } = await db.query(`
    SELECT
      array_agg(rolname::text ORDER BY rolname) FILTER (WHERE has_schema_privilege(oid,'pgboss','USAGE')) AS usage,
      array_agg(rolname::text ORDER BY rolname) FILTER (WHERE has_function_privilege(oid,'pgboss.job_now()','EXECUTE')) AS clock,
      array_agg(rolname::text ORDER BY rolname) FILTER (WHERE has_table_privilege(oid,'pgboss.job_common','INSERT')) AS enqueue,
      array_agg(rolname::text ORDER BY rolname) FILTER (WHERE has_column_privilege(oid,'pgboss.job_common','data','SELECT')) AS payload,
      array_agg(rolname::text ORDER BY rolname) FILTER (WHERE has_column_privilege(oid,'pgboss.queue','maintain_on','UPDATE')) AS maintain,
      array_agg(rolname::text ORDER BY rolname) FILTER (WHERE has_column_privilege(oid,'pgboss.queue','retry_limit','UPDATE')) AS configure
    FROM pg_roles WHERE rolname IN ('cf_app','cf_auth','cf_worker','cf_migrate')
  `)
  const services = ['cf_app', 'cf_migrate', 'cf_worker']
  const workers = ['cf_migrate', 'cf_worker']
  assert.deepEqual(rows, [
    {
      usage: services,
      clock: services,
      enqueue: services,
      payload: workers,
      maintain: workers,
      configure: ['cf_migrate'],
    },
  ])
}

await test('installation archive is reproducible and rejects drift before extraction', async () => {
  const bytes = await pack()
  const trusted = digest(bytes)
  assert.equal(digest(await pack()), trusted)
  await assert.rejects(unpack(bytes.subarray(1), trusted), /Installation archive drift/)
})

await test('compact installation equals the historical chain at the cut and across subsequent upgrades', async () => {
  const bytes = await pack('prefix')
  await using bundle = await unpack(bytes, digest(bytes))
  await using pg = await disposablePostgres()
  const compact = await pg.create()
  const legacy = await pg.create()
  const sql = join(bundle.directory, 'migrations', compactFile)
  const original = await readFile(sql)
  await appendFile(sql, '\nSELECT 1;')
  const install = () => bundle.migrate(compact.urls.migrate, compact.epoch, policy)
  await assert.rejects(install(), { name: 'MigrationDrift', migration: compactFile })
  await writeFile(sql, original)
  const step = join(bundle.directory, 'migrations', files[0]!)
  const first = await readFile(step)
  await appendFile(step, '\n-- changed')
  await assert.rejects(install(), { name: 'MigrationDrift' })
  await writeFile(step, first)
  // Fail after DDL, before the history insert. Retry must still start cleanly.
  await assert.rejects(bundle.migrate(compact.urls.migrate, 'invalid-epoch', policy), { code: '22P02' })
  // Inspect the test cluster as its owner so forced RLS cannot hide seed
  // rows on either side. Both installers still use only cf_migrate.
  const inspect = (target: typeof compact) => {
    const url = new URL(target.urls.migrate)
    url.username = 'test_admin'
    url.password = pg.ownerPassword
    return new Client({ connectionString: url.href })
  }
  const db = inspect(compact)
  const reference = inspect(legacy)
  await db.connect()
  try {
    await reference.connect()
    assert.deepEqual(
      (
        await db.query(
          "SELECT to_regclass('app.installation') setup,count(*)::int applied FROM cf_schema.change",
        )
      ).rows,
      [{ setup: null, applied: 0 }],
    )
    // A failed attempt can leave queue metadata. It must not turn an
    // untracked database, a privileged writer or a foreign queue into a
    // legitimate fresh installation. Leave all preexisting data untouched.
    const refuse = () => assert.rejects(install(), /Unexpected nonempty installation/)
    await db.query('CREATE TABLE public.untracked AS SELECT 1 AS marker')
    await refuse()
    assert.deepEqual((await db.query('SELECT marker FROM public.untracked')).rows, [{ marker: 1 }])
    await db.query('DROP TABLE public.untracked; GRANT UPDATE ON cf_schema.change TO cf_app')
    await refuse()
    await db.query(
      'REVOKE UPDATE ON cf_schema.change FROM cf_app; GRANT CREATE ON SCHEMA cf_schema TO cf_worker',
    )
    await refuse()
    await db.query(
      "REVOKE CREATE ON SCHEMA cf_schema FROM cf_worker; UPDATE pgboss.queue SET name='untracked' WHERE name='audit-v1'",
    )
    await refuse()
    await db.query("UPDATE pgboss.queue SET name='audit-v1' WHERE name='untracked'")
    for (const [change, reset] of [
      ['retry_limit=0', 'retry_limit=5'],
      ["table_name='other'", "table_name='job_common'"],
      ['paused_on=now()', 'paused_on=NULL'],
    ]) {
      await db.query(`UPDATE pgboss.queue SET ${change} WHERE name='audit-v1'`)
      await refuse()
      await db.query(`UPDATE pgboss.queue SET ${reset} WHERE name='audit-v1'`)
    }
    // A loader that accepts stray DDL rights will commit successfully
    // and only then fail the runtime role check at application startup.
    for (const grant of [
      'CREATE ON SCHEMA public',
      'TEMP ON DATABASE ' + compact.name,
      'UPDATE ON pgboss.job',
      'UPDATE (data) ON pgboss.job',
      'EXECUTE ON FUNCTION pgboss.job_now()',
    ]) {
      await db.query('GRANT ' + grant + ' TO cf_app')
      await refuse()
      await db.query('REVOKE ' + grant + ' FROM cf_app')
    }
    await db.query('ALTER DEFAULT PRIVILEGES FOR ROLE cf_migrate GRANT SELECT ON TABLES TO cf_auth')
    await refuse()
    await db.query('ALTER DEFAULT PRIVILEGES FOR ROLE cf_migrate REVOKE SELECT ON TABLES FROM cf_auth')
    await db.query('ALTER TABLE pgboss.job_common ENABLE ROW LEVEL SECURITY')
    await refuse()
    await db.query('ALTER TABLE pgboss.job_common DISABLE ROW LEVEL SECURITY')
    await db.query('CREATE TABLE pgboss.untracked AS SELECT 1 AS marker')
    await refuse()
    await db.query('DROP TABLE pgboss.untracked')
    await db.query(
      "INSERT INTO pgboss.bam(name,version,table_name,command) VALUES ('trial',1,'job','SELECT 1')",
    )
    await refuse()
    await db.query("DELETE FROM pgboss.bam WHERE name='trial'")
    // Queue creation can stop partway. Recreate only the missing queue.
    await db.query("DELETE FROM pgboss.queue WHERE name='suggestions-v1'")
    await install()
    await assert.rejects(
      bundle.migrate(compact.urls.migrate, compact.epoch, policy, { serviceMode: 'cloud' }),
      /Installation mode mismatch/,
    )
    await bundle.migrate(legacy.urls.migrate, legacy.epoch, policy, { baseline: true })
    // A real upgrade may legitimately have a paused queue.
    await reference.query("UPDATE pgboss.queue SET paused_on=now() WHERE name='audit-v1'")
    // The source runner upgrades without reading the compact SQL. A signed
    // operator additionally authenticates its package (packaged-operator.test).
    await appendFile(sql, '\n-- no longer needed')
    await bundle.migrate(legacy.urls.migrate, legacy.epoch, policy)
    assert.equal(
      (
        await reference.query(
          "UPDATE pgboss.queue SET paused_on=NULL WHERE name='audit-v1' AND paused_on IS NOT NULL",
        )
      ).rowCount,
      1,
    )
    await install()
    const compare = async (level: number) => {
      for (const client of [db, reference]) {
        assert.equal((await validateHistory(client)).existing, level)
        await checkQueueAccess(client)
      }
      assert.deepEqual(await migrationCatalog(db), await migrationCatalog(reference))
      assert.deepEqual(
        await migrationStartData(db, compact.epoch),
        await migrationStartData(reference, legacy.epoch),
      )
    }
    await compare(compactLevel)
    assert.ok(schemaLevel > compactLevel)
    // Fail on the last SQL step of a real upgrade. Earlier steps and the
    // ledger must both roll back so the same prefix can be upgraded again.
    const current = await pack()
    await using interrupted = await unpack(current, digest(current))
    await appendFile(join(interrupted.directory, 'migrations', files.at(-1)!), '\nSELECT 1/0;\n')
    await assert.rejects(interrupted.migrate(compact.urls.migrate, compact.epoch, policy), {
      code: '22012',
    })
    await compare(compactLevel)
    for (const target of [compact, legacy]) await migrate(target.urls.migrate, target.epoch, policy)
    await compare(schemaLevel)
    await assert.rejects(install(), /Downgrade refused/)
    // A missing entry at the cut is a hole, not a shorter prefix.
    await db.query('BEGIN')
    await db.query('DELETE FROM cf_schema.change WHERE id=$1', [compactLevel])
    await assert.rejects(validateHistory(db), {
      name: 'MigrationDrift',
      migration: files[compactLevel - 1],
    })
    await db.query('ROLLBACK')
    // The first nextval changes is_called without moving last_value.
    await db.query('CREATE SEQUENCE public.start_data_test START WITH 9007199254740993')
    const sequence = async () => (await migrationStartData(db, compact.epoch))['public.start_data_test']
    assert.deepEqual(await sequence(), ['[9007199254740993, false]'])
    await db.query("SELECT nextval('public.start_data_test')")
    assert.deepEqual(await sequence(), ['[9007199254740993, true]'])
    await db.query('DROP SEQUENCE public.start_data_test')
    await db.query("UPDATE cf_schema.change SET digest='changed' WHERE id=2")
    await assert.rejects(migrate(compact.urls.migrate, compact.epoch, policy), {
      name: 'MigrationDrift',
      migration: files[1],
    })
  } finally {
    await Promise.all([db.end(), reference.end()])
  }
})
