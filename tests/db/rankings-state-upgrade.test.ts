// The state of a day on an installation that already holds rankings
// (rankings_state.sql). Points stored before the upgrade get their volume from
// keyword research, the state equals a full rebuild and every day with
// results gets its host sums again through the worker maintenance.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { legacyTopThree, rankingsBefore } from './rankings-upgrade.ts'

const marker = 'The state of a day (docs/rankings-read.md'
const day = 86400000

await test('the state upgrade carries stored rankings forward and adds research volumes', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, keyword, upgrade } = await rankingsBefore(resources, 'rankings_state.sql', marker)
  const today = Math.floor(Date.now() / day)
  const ids = {
    early: await keyword(f.a, 'Autofotografie Düsseldorf'),
    late: await keyword(f.a, 'Fahrzeugfotografie'),
  }
  const value = (own: number | null) =>
    JSON.stringify({
      depth: 100,
      results: legacyTopThree(own),
    })
  const reading = (id: string, n: number, own: number | null) =>
    db.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,"position",
         absolute,landing)
       VALUES ($1,$2,'serp',$3,'manual',$4,100,$5,$5,NULL)`,
      [f.a, id, n * day + 6 * 3600000, value(own), own],
    )
  await reading(ids.early, today - 3, 1)
  await reading(ids.late, today - 1, null)
  await db.query(
    `INSERT INTO data.discovery_metric(workspace_id,market,language,key,phrase,volume,measured_at)
     VALUES ($1,'DE','de','autofotografie duesseldorf','autofotografie düsseldorf',10,$2)`,
    [f.a, Date.now()],
  )
  await db.query('DELETE FROM data.rank_dirty')

  await upgrade()

  const volume = await db.query<{ volume: number | null }>(
    'SELECT volume FROM data.rank_point WHERE keyword_id=$1',
    [ids.early],
  )
  assert.deepEqual(volume.rows, [{ volume: 10 }])
  // The state on each day: the first place stays counted after the later day.
  const state = await db.query<{ day: number; measured: number; ranked: number }>(
    `SELECT day,sum(sum(measured)) OVER (ORDER BY day)::int AS measured,
       sum(sum(ranked)) OVER (ORDER BY day)::int AS ranked
     FROM data.rank_step WHERE workspace_id=$1 GROUP BY day ORDER BY day`,
    [f.a],
  )
  assert.deepEqual(
    state.rows.map((r) => [r.day, r.measured, r.ranked]),
    [
      [today - 3, 1, 1],
      [today - 1, 2, 1],
    ],
  )
  const stored =
    'SELECT * FROM data.rank_step ORDER BY workspace_id,profile,device,market,language,location,topic,day'
  const kept = (await db.query(stored)).rows
  await db.query('SELECT data.rank_step_rebuild(NULL)')
  assert.deepEqual((await db.query(stored)).rows, kept)
  // Every day with results is computed again, the later one with the first place carried forward.
  const dirty = await db.query<{ day: number }>(
    'SELECT day FROM data.rank_dirty WHERE workspace_id=$1 ORDER BY day',
    [f.a],
  )
  assert.deepEqual(
    dirty.rows.map((r) => r.day),
    [today - 3, today - 1],
  )
  await db.query('SELECT data.rank_maintain()')
  // rankings_weight.sql also weights the host sums by the volume of each keyword.
  const own = await db.query<{ day: number; keywords: number; ctr: number; weighted: number }>(
    `SELECT day,keywords,ctr_sum::int AS ctr,volume_ctr_sum::int AS weighted FROM data.rank_host_day WHERE workspace_id=$1 AND host='garten.example'
     ORDER BY day`,
    [f.a],
  )
  assert.deepEqual(
    own.rows.map((r) => [r.day, r.keywords, r.ctr, r.weighted]),
    [
      [today - 3, 1, 2760, 27600],
      [today - 1, 1, 2760, 27600],
    ],
  )
})
