// The Action Center agents upgrade (0057_action_agents.sql, action_agents.sql)
// on work packages of the release before. Open packages receive brief
// version 1 with their origin, decided ones stay without one, and a second
// backfill changes nothing.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'

await test('the agents upgrade backfills briefs for stored open packages', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const now = Date.now()
  const open = randomUUID()
  const decided = randomUUID()
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  try {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) => source.includes('CREATE TABLE "app"."agent"'))
    assert.ok(cut > 0)
    await db.query('BEGIN')
    for (const { id, source, digest } of pending.slice(0, cut)) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    await db.query(
      `INSERT INTO data.work_package(id,workspace_id,creator,fingerprint,created_at,decision,decided_at,decided_by)
       VALUES ($1,$3,$4,'audit:open',$5,NULL,NULL,NULL),($2,$3,$4,'audit:done',$5,'applied',$5,$4)`,
      [open, decided, f.a, f.owner.subject, now - 60000],
    )
    await db.query('COMMIT')
    const { pending: rest } = await validateHistory(db)
    assert.ok(rest.length >= 2)
    await db.query('BEGIN')
    for (const { id, source, digest } of rest) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    await db.end()
    throw error
  }
  try {
    const briefs = await db.query(
      `SELECT package_id,version,reason,actor,requester,body->'origin'->>'kind' AS origin
       FROM data.work_brief ORDER BY package_id`,
    )
    assert.deepEqual(briefs.rows, [
      {
        package_id: open,
        version: 1,
        reason: 'created',
        actor: 'system',
        requester: 'user:' + f.owner.subject,
        origin: 'user',
      },
    ])
    assert.equal((await db.query<{ n: number }>('SELECT data.backfill_briefs() AS n')).rows[0]?.n, 0)
    const features = await db.query<{ on: boolean }>(`SELECT 'agents'=ANY(app.features()) AS on`)
    assert.equal(features.rows[0]?.on, true)
    // A second run of the full history is a no-op.
    await migrate(urls.migrate, epoch, policy)
  } finally {
    await db.end()
  }
})
