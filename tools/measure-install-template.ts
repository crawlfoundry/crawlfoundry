// Local rehearsal only. Both clusters are disposable and have independent roles.
import assert from 'node:assert/strict'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, schemaLevel, validateHistory } from '@crawlfoundry/database/migrate'
import { migrationCatalog, migrationStartData } from '../tests/db/migration-catalog.ts'
import { disposablePostgres } from './postgres.ts'
import { digest, pack, unpack } from './install-baseline.ts'

type Installation = Awaited<ReturnType<Awaited<ReturnType<typeof disposablePostgres>>['create']>>

async function inspect(target: Installation, since: number, ownerPassword: string) {
  const roles = []
  for (const [role, connectionString] of Object.entries(target.urls)) {
    const client = new Client({ connectionString })
    await client.connect()
    try {
      const { rows } = await client.query<{ rolname: string }>(`
        SELECT rolname, rolinherit, rolconfig,
          has_database_privilege(current_database(),'CREATE') AS can_create,
          has_database_privilege(current_database(),'TEMP') AS can_temp,
          ARRAY(SELECT roleid::regrole::text FROM pg_auth_members WHERE member=r.oid ORDER BY 1) AS memberships
        FROM pg_roles r WHERE rolname=current_user AND rolcanlogin AND NOT
          (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      `)
      assert.equal(rows[0]?.rolname, 'cf_' + role)
      roles.push(rows[0])
    } finally {
      await client.end()
    }
  }
  // Compare even rows that forced row-level security hides from cf_migrate.
  const url = new URL(target.urls.migrate)
  url.username = 'test_admin'
  url.password = ownerPassword
  const db = new Client({ connectionString: url.href })
  await db.connect()
  try {
    await validateHistory(db, { exact: true })
    const catalog = await migrationCatalog(db)
    const data = await migrationStartData(db, target.epoch)
    const stale = await db.query(
      `
      SELECT FROM billing.compute_price WHERE created_at < $1::bigint
      UNION ALL SELECT FROM pgboss.queue WHERE least(created_on,updated_on)<to_timestamp($1::bigint/1000.0)
      UNION ALL SELECT FROM pgboss.version WHERE bam_on<to_timestamp($1::bigint/1000.0)
    `,
      [since],
    )
    assert.equal(stale.rowCount, 0)
    const size = await db.query<{ bytes: string }>(
      'SELECT pg_database_size(current_database()) AS bytes',
    )
    return { state: { roles, catalog, data }, databaseBytes: Number(size.rows[0]!.bytes) }
  } finally {
    await db.end()
  }
}

async function reference() {
  await using pg = await disposablePostgres()
  const target = await pg.create()
  const since = Date.now()
  await migrate(target.urls.migrate, target.epoch, policy, { baseline: true })
  await migrate(target.urls.migrate, target.epoch, policy)
  const twoStepMs = Date.now() - since
  const { state: expected, databaseBytes } = await inspect(target, since, pg.ownerPassword)
  return { epoch: target.epoch, expected, historical: { twoStepMs, databaseBytes } }
}

const { epoch, expected, historical } = await reference()
const bytes = await pack()
const sha256 = digest(bytes)
await using bundle = await unpack(bytes, sha256)
await using pg = await disposablePostgres()
const target = await pg.create()
assert.notEqual(target.epoch, epoch)
const since = Date.now()
await bundle.migrate(target.urls.migrate, target.epoch, policy)
const installMs = Date.now() - since
const { state, databaseBytes } = await inspect(target, since, pg.ownerPassword)
assert.deepEqual(state, expected)
await assert.rejects(migrate(target.urls.migrate, epoch, policy), /Epoch mismatch/)
await migrate(target.urls.migrate, target.epoch, policy)
assert.deepEqual((await inspect(target, since, pg.ownerPassword)).state, expected)
// Disk usage and timings are observations, never equality requirements.
console.log({
  schemaLevel,
  sha256,
  archiveBytes: bytes.length,
  installMs,
  databaseBytes,
  historical,
  roles: expected.roles.length,
  catalogEntries: expected.catalog.length,
  dataObjects: Object.keys(expected.data).length,
})
if (process.argv.includes('--tables')) console.log(Object.keys(state.data).join('\n'))
