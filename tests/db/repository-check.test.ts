import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { z } from 'zod'
import { policy } from '@crawlfoundry/core'
import { migrate } from '@crawlfoundry/database/migrate'
import { repositoryRoles } from '../../deploy/sandbox/roles.ts'
import { disposablePostgres } from '../../tools/postgres.ts'
import { isolatedAgent } from './sandbox-access-fixture.ts'

await test('local repository preflight reads the actual migration history and isolated grants', async () => {
  await using pg = await disposablePostgres()
  const urls = await pg.developer(true)
  const epoch = randomUUID()
  await migrate(urls.migrate, epoch, policy)
  const db = await isolatedAgent({ pg, urls, epoch }, (error) => assert.fail(error))
  await db.close()
  const url = new URL(urls.migrate)
  url.username = 'test_admin'
  url.password = pg.ownerPassword
  const admin = new Client({ connectionString: url.href })
  await admin.connect()
  try {
    const { rows } = await admin.query<{ digest: string }>(
      'SELECT digest FROM cf_schema.change ORDER BY id',
    )
    const migrations = rows.map(({ digest }) => ({ digest, name: 'fixture.sql' }))
    const check = async (id = epoch, history = migrations) => {
      const result = await admin.query(repositoryRoles(id, history))
      return z
        .tuple([
          z.object({ command: z.literal('BEGIN') }),
          z.object({ command: z.literal('SET') }),
          z.object({ rows: z.tuple([z.object({ ready: z.boolean() })]) }),
          z.object({ command: z.literal('ROLLBACK') }),
        ])
        .parse(result)[2].rows[0].ready
    }
    assert.equal(await check(), true)
    assert.equal(await check(randomUUID()), false)
    assert.equal(await check(epoch, migrations.slice(1)), false)
    assert.equal(await check(epoch, migrations.toReversed()), false)
    await admin.query('ALTER ROLE cf_agent NOLOGIN')
    assert.equal(await check(), false)
    await admin.query('ALTER ROLE cf_agent LOGIN')
    await admin.query(
      'GRANT EXECUTE ON FUNCTION jobs.authorize_repository_read(uuid,integer) TO cf_worker',
    )
    assert.equal(await check(), false)
    await admin.query(
      'REVOKE EXECUTE ON FUNCTION jobs.authorize_repository_read(uuid,integer) FROM cf_worker',
    )
    assert.equal(await check(), true)
    await admin.query(
      'REVOKE EXECUTE ON FUNCTION jobs.record_repository_check(jsonb,text) FROM cf_agent',
    )
    assert.equal(await check(), false)
    await admin.query('GRANT EXECUTE ON FUNCTION jobs.record_repository_check(jsonb,text) TO cf_agent')
    assert.equal(await check(), true)
    await admin.query('REVOKE EXECUTE ON FUNCTION app.repository_read_files(jsonb,boolean) FROM cf_app')
    assert.equal(await check(), false)
  } finally {
    await admin.end()
  }
})
