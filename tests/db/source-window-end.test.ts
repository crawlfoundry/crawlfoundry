// Every source report ends yesterday in UTC (source_window_end.sql). The release
// before compared the end of a Search Console report with the Pacific day of its
// measurement, which a report ending yesterday can reach. The upgrade keeps every
// saved report and compares with the UTC day.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { files, schemaLevel } from '../../packages/database/src/history.ts'
import { disposablePostgres } from '../../tools/postgres.ts'

await test('the window-end upgrade keeps saved reports and checks evidence against the UTC day', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  const source = randomUUID()
  const binding = createHash('sha256').update('window-end').digest('hex')
  // A report of the former kind: it ends on the running day of its measurement.
  const former = {
    kind: 'traffic',
    measuredThrough: Date.parse('2026-12-15T12:00:00Z'),
    current: {
      period: { from: '2026-11-16', to: '2026-12-15' },
      values: { visitors: 9, visits: 12, views: 90, bounce: 40, duration: 30 },
      days: [],
    },
    previous: null,
  }
  const check = async () =>
    (
      await db.query<{ body: string }>(
        `SELECT pg_get_functiondef('data.save_search_work(uuid,uuid,jsonb,integer)'::regprocedure) AS body`,
      )
    ).rows[0]?.body ?? ''
  const day = /end_day>=\(to_timestamp\(measured\/1000\.0\) AT TIME ZONE '([A-Za-z_/]+)'\)::date/
  try {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ id }) => files[id - 1] === 'source_window_end.sql')
    assert.ok(cut > 0)
    assert.equal(files.at(-1), 'source_window_end.sql')
    assert.equal(schemaLevel, files.length)
    await db.query('BEGIN')
    for (const { id, source: text, digest } of pending.slice(0, cut)) {
      await db.query(text)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    await db.query(
      `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,
         provider,target,label,fingerprint,created_at,fetched_at,snapshot)
       SELECT id,organization_id,customer_id,'monitoring',$2,$3,'tracking','garten','Garten',$4,1,2,$5
       FROM app.workspace WHERE id=$1`,
      [f.a, source, epoch, binding, former],
    )
    await db.query(
      `INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at,fetched_at,series)
       VALUES ($1,30,'{}',$2,1,2,$3)`,
      [source, binding, former],
    )
    await db.query('COMMIT')
    assert.equal(day.exec(await check())?.[1], 'America/Los_Angeles')

    const mine = pending[cut]
    assert.ok(mine)
    assert.equal(pending.length, cut + 1)
    await db.query('BEGIN')
    await db.query(mine.source)
    await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [mine.id, mine.digest])
    await db.query('COMMIT')

    assert.equal(day.exec(await check())?.[1], 'UTC')
    // Nothing stored is rewritten or deleted: the former report and its period stay
    // and still match their own span by days.
    const kept = await db.query<{ series: unknown; ok: boolean }>(
      `SELECT series, data.period_calendar(p,'2026-12-15') AS ok FROM data.dashboard_period p WHERE source=$1`,
      [source],
    )
    assert.equal(kept.rowCount, 1)
    assert.deepEqual(kept.rows[0]?.series, former)
    assert.equal(kept.rows[0]?.ok, true)
    const snapshot = await db.query<{ snapshot: unknown }>(
      'SELECT snapshot FROM data.measurement_source WHERE id=$1',
      [source],
    )
    assert.deepEqual(snapshot.rows[0]?.snapshot, former)
    assert.equal((await validateHistory(db)).pending.length, 0)
  } finally {
    await db.query('ROLLBACK').catch(() => undefined)
    await db.end()
  }
})
