// Data depth on an installation that already holds rankings
// (rankings_depth.sql). Stored points keep unknown element types, never
// "none". Readings after the upgrade store types, feature hosts and page 1.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SerpType } from '@crawlfoundry/contracts/keywords'
import { legacyTopThree, rankingsBefore } from './rankings-upgrade.ts'

const marker = 'Data depth of rankings (docs/rankings-read.md'
const day = 86400000

await test('the data depth upgrade keeps stored points unknown and stores new readings', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, keyword, upgrade } = await rankingsBefore(resources, 'rankings_depth.sql', marker)
  const today = Math.floor(Date.now() / day)
  const id = await keyword(f.a, 'Rosen')
  const value = (extra: object) =>
    JSON.stringify({
      depth: 100,
      results: legacyTopThree(2),
      ...extra,
    })
  const reading = (n: number, extra: object) =>
    db.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,"position",
         absolute,landing)
       VALUES ($1,$2,'serp',$3,'manual',$4,100,2,2,'https://garten.example/a')`,
      [f.a, id, n * day + 6 * 3600000, value(extra)],
    )
  await reading(today - 3, {})

  await upgrade()

  // The SQL names follow the contract, bit by bit.
  const names = await db.query<{ names: string[] }>('SELECT data.rank_serp_names() AS names')
  assert.deepEqual(names.rows[0]?.names, SerpType.options)
  const before = await db.query('SELECT serp FROM data.rank_point WHERE keyword_id=$1', [id])
  assert.deepEqual(before.rows, [{ serp: null }])
  await reading(today - 1, {
    types: ['featured_snippet', 'images'],
    hosts: { snippet: ['rival1.example'] },
    page: [
      {
        type: 'featured_snippet',
        absolute: 1,
        organic: null,
        title: 'T',
        url: null,
        host: null,
        text: 'S',
      },
    ],
  })
  const points = await db.query<{ day: number; serp: string | null }>(
    'SELECT day,serp FROM data.rank_point WHERE keyword_id=$1 ORDER BY day',
    [id],
  )
  // featured_snippet is bit 1, images bit 5.
  assert.deepEqual(
    points.rows.map((r) => [r.day, r.serp]),
    [
      [today - 3, null],
      [today - 1, String(2 + 32)],
    ],
  )
  const hosts = await db.query('SELECT feature,host FROM data.rank_feature_hit WHERE keyword_id=$1', [
    id,
  ])
  assert.deepEqual(hosts.rows, [{ feature: 'snippet', host: 'rival1.example' }])
  const pages = await db.query<{ n: number }>(
    `SELECT (SELECT count(*) FROM data.rank_serp_page WHERE keyword_id=$1)::int AS n`,
    [id],
  )
  assert.equal(pages.rows[0]?.n, 1)
  const kept = await db.query<{ page: boolean }>(
    `SELECT value ? 'page' AS page FROM data.keyword_reading WHERE keyword_id=$1 ORDER BY observed_at`,
    [id],
  )
  assert.deepEqual(
    kept.rows.map((r) => r.page),
    [false, false],
  )
})
