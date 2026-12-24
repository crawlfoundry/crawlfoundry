// Fixed days for every stored period (period_days.sql). The release before matched a
// saved report of 30 or more days by calendar months. The upgrade keeps every saved
// report and matches a span to exactly that many days.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { beforeMigration } from './before-migration.ts'

await test('the fixed-day upgrade keeps saved calendar months and matches spans by days', async () => {
  const resources = new AsyncDisposableStack()
  try {
    const { db, f, epoch, upgrade } = await beforeMigration(resources, 'period_days.sql')
    const source = randomUUID()
    const binding = createHash('sha256').update('period-days').digest('hex')
    const to = '2026-12-15'
    const series = (from: string) => ({
      kind: 'search',
      current: { period: { from, to }, values: { clicks: 9, impressions: 90, position: 4 }, days: [] },
      previous: null,
    })
    // Three calendar months before 15 December are 91 days, 90 fixed days start a day later.
    const months = '2026-09-16'
    const fixed = '2026-09-17'
    const save = (span: number, from: string) =>
      db.query(
        `INSERT INTO data.dashboard_period(source,span,selection,binding,attempted_at,fetched_at,series)
       VALUES ($1,$2,'{}',$3,1,2,$4)
       ON CONFLICT (source,span,selection) DO UPDATE SET series=excluded.series`,
        [source, span, binding, series(from)],
      )
    const matches = async (span: number) =>
      (
        await db.query<{ ok: boolean }>(
          `SELECT data.period_calendar(p,$3) AS ok FROM data.dashboard_period p WHERE source=$1 AND span=$2`,
          [source, span, to],
        )
      ).rows[0]?.ok
    await db.query(
      `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,
         provider,target,label,fingerprint,created_at,fetched_at,snapshot)
       SELECT id,organization_id,customer_id,'monitoring',$2,$3,'tracking','garten','Garten',$4,1,2,$5
       FROM app.workspace WHERE id=$1`,
      [f.a, source, epoch, binding, { kind: 'traffic' }],
    )
    await save(90, months)
    await db.query('COMMIT')
    assert.equal(await matches(90), true)

    await upgrade('next')

    // The saved quarter is still stored. It no longer passes for 90 days, so the window
    // is loaded again instead of showing 91 days under a 90-day name.
    const kept = await db.query<{ series: unknown }>(
      'SELECT series FROM data.dashboard_period WHERE source=$1 AND span=90',
      [source],
    )
    assert.equal(kept.rowCount, 1)
    assert.deepEqual(kept.rows[0]?.series, series(months))
    assert.equal(await matches(90), false)
    await save(90, fixed)
    assert.equal(await matches(90), true)
    // Every step is that many days, the long ones too.
    for (const [span, from] of [
      [7, '2026-12-09'],
      [30, '2026-11-16'],
      [180, '2026-06-19'],
      [365, '2025-12-16'],
      [480, '2025-08-23'],
    ] as const) {
      await save(span, from)
      assert.equal(await matches(span), true, String(span))
    }
  } finally {
    await resources.disposeAsync()
  }
})
