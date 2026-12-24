// The impact upgrade on rows of the release before. Their windows had no known
// length, so no old value may survive as a result. The task is measured again.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { files } from '../../packages/database/src/history.ts'
import { beforeMigration } from './before-migration.ts'

await test('measurements of the former path are read again and never kept as results', async () => {
  await using resources = new AsyncDisposableStack()
  // The number belongs to whoever registers the migration.
  const migration = files.find((name) => /^\d{4}_impact\.sql$/.test(name))
  assert.ok(migration)
  const { db, f, upgrade } = await beforeMigration(resources, migration, 'impact_measurement')
  // Noon in Los Angeles, before the change to winter time.
  const live = Date.parse('2026-10-20T19:00:00Z')
  const due = live + 28 * 86_400_000
  const [running, done, reopened] = [randomUUID(), randomUUID(), randomUUID()]
  const values = { clicks: 7, impressions: 70, ctr: 0.1, position: 8 }
  for (const id of [running, done, reopened]) {
    await db.query(
      `INSERT INTO data.work_package(id,workspace_id,creator,fingerprint,created_at,decision,decided_at,decided_by)
       VALUES ($1,$2,$3,$4,$5,'applied',$5,$3)`,
      [id, f.a, f.owner.subject, 'audit:' + id, live],
    )
    const finished = id === done
    await db.query(
      `INSERT INTO data.impact_measurement(workspace_id,package_id,live_at,pages,before,after,due_at,state,measured_at)
       VALUES ($1,$2,$3,ARRAY['https://garten.example/rosen'],$4,$5,$6,$7,$8)`,
      [
        f.a,
        id,
        live,
        values,
        finished ? values : null,
        due,
        finished ? 'done' : 'measuring',
        finished ? due : null,
      ],
    )
  }
  await db.query(
    'UPDATE data.work_package SET decision=NULL,decided_at=NULL,decided_by=NULL WHERE id=$1',
    [reopened],
  )
  await db.query('COMMIT')
  await upgrade('all')

  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT package_id,state,source,changed_at::float8,live_at::float8,due_at::float8,pages,before,after,before_days,after_days
     FROM data.impact_measurement`,
  )
  const row = (id: string, state: string) => ({
    package_id: id,
    state,
    source: 'manual',
    changed_at: live,
    live_at: live,
    // 20 November, midnight in Los Angeles.
    due_at: Date.parse('2026-11-20T08:00:00Z'),
    pages: ['https://garten.example/rosen'],
    before: null,
    after: null,
    before_days: 0,
    after_days: 0,
  })
  const order: string[] = [running, done, reopened]
  rows.sort((a, b) => order.indexOf(String(a.package_id)) - order.indexOf(String(b.package_id)))
  assert.deepEqual(rows, [row(running, 'measuring'), row(done, 'measuring'), row(reopened, 'ended')])
})
