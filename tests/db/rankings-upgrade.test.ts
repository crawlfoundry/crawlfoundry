// The rankings read model on an installation that already holds readings and
// archived positions. rankings_read.sql must fill points, results and day
// sums from both, exactly as the triggers would have done.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'

const marker = 'Server-side read model for rankings'
const day = 86400000

await test('the rankings upgrade backfills stored readings and archived positions', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const today = Math.floor(Date.now() / day)
  const ids = { rose: randomUUID(), lawn: randomUUID(), foreign: randomUUID() }
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  try {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) => source.includes(marker))
    assert.ok(cut > 0)
    await db.query('BEGIN')
    for (const { id, source, digest } of pending.slice(0, cut)) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    const keyword = (ws: string, id: string, phrase: string, device: string) =>
      db.query(
        `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,
           tracked,lists,created_at,updated_at)
         VALUES ($1,$2,$3,lower($3),'DE','de',$4,'google','','manual',true,'{}',1,1)`,
        [ws, id, phrase, device],
      )
    await keyword(f.a, ids.rose, 'Rosen', 'desktop')
    await keyword(f.a, ids.lawn, 'Rasen', 'mobile')
    await keyword(f.c, ids.foreign, 'Rosen', 'desktop')
    const value = (own: number | null) =>
      JSON.stringify({
        depth: 100,
        results: [1, 2, 3].map((organic) => ({
          absolute: organic,
          organic,
          url: organic === own ? 'https://garten.example/rosen' : `https://www.rival${organic}.example/`,
          title: null,
        })),
        features: { ai: 'present', snippet: 'unknown' },
      })
    const reading = (ws: string, id: string, n: number, own: number | null, hour = 6) =>
      db.query(
        `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,"position",
           absolute,landing)
         VALUES ($1,$2,'serp',$3,'manual',$4,100,$5,$5,$6)`,
        [ws, id, n * day + hour * 3600000, value(own), own, own ? 'https://garten.example/rosen' : null],
      )
    // Two readings on one day: the later one wins.
    await reading(f.a, ids.rose, today - 3, 2, 6)
    await reading(f.a, ids.rose, today - 3, 1, 9)
    await reading(f.a, ids.rose, today - 1, 3)
    await reading(f.a, ids.lawn, today - 1, null)
    await reading(f.c, ids.foreign, today - 1, 1)
    // Archived compact positions without a result list.
    await db.query(
      `INSERT INTO data.keyword_position(workspace_id,keyword_id,profile,observed_at,source,depth,"position",absolute,
         landing,archived_at)
       VALUES ($1,$2,'',$3,'manual',100,7,8,'https://garten.example/alt',$4),
         ($1,$2,'',$5,'manual',20,NULL,NULL,NULL,$4)`,
      [f.a, ids.rose, (today - 500) * day, Date.now(), (today - 499) * day],
    )
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    await db.end()
    throw error
  }

  try {
    // The installation is not paused, so apply the rest like migrate() would.
    const { pending: rest } = await validateHistory(db)
    assert.ok(rest[0]?.source.includes(marker))
    await db.query('BEGIN')
    for (const { id, source, digest } of rest) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    await db.query('COMMIT')
    type Point = {
      ws: string
      id: string
      day: number
      pos: number | null
      depth: number
      url: string | null
      ai: string | null
      snippet: string | null
      results: number
      device: string
    }
    const points = await db.query<Point>(
      `SELECT workspace_id AS ws,keyword_id AS id,day,"position" AS pos,depth,url,ai,snippet,results,device
       FROM data.rank_point ORDER BY workspace_id=$1 DESC,keyword_id,day`,
      [f.a],
    )
    const mine = points.rows.filter((r) => r.ws === f.a)
    assert.equal(mine.length, 5)
    const rose = mine.filter((r) => r.id === ids.rose)
    assert.deepEqual(
      rose.map((r) => [r.day, r.pos, r.depth, r.results]),
      [
        [today - 500, 7, 100, 0],
        [today - 499, null, 20, 0],
        [today - 3, 1, 100, 3],
        [today - 1, 3, 100, 3],
      ].sort((x, y) => (x[0] as number) - (y[0] as number)),
    )
    assert.equal(rose.at(-1)?.ai, 'present')
    assert.equal(rose.at(-1)?.snippet, null)
    assert.equal(mine.find((r) => r.id === ids.lawn)?.device, 'mobile')
    assert.equal(points.rows.filter((r) => r.ws === f.c).length, 1)
    const hosts = await db.query<{ host: string; organic: number | null }>(
      `SELECT host,organic FROM data.rank_hit WHERE keyword_id=$1 AND day=$2 ORDER BY absolute`,
      [ids.rose, today - 3],
    )
    assert.deepEqual(
      hosts.rows.map((r) => r.host),
      ['garten.example', 'rival2.example', 'rival3.example'],
    )
    // The sums equal a full rebuild and the backfill can run again.
    const sums = async () =>
      (
        await db.query<Record<string, unknown>>(
          'SELECT * FROM data.rank_day ORDER BY workspace_id,day,profile,device',
        )
      ).rows
    const filled = await sums()
    assert.equal(filled.length, 6)
    await db.query('SELECT data.rank_backfill()')
    assert.deepEqual(await sums(), filled)
    await db.query('SELECT data.rank_day_rebuild(NULL)')
    assert.deepEqual(await sums(), filled)
    // New readings go through the triggers from now on.
    await db.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,"position",absolute,landing)
       VALUES ($1,$2,'serp',$3,'manual','{"depth":100,"results":[]}',100,NULL,NULL,NULL)`,
      [f.a, ids.lawn, today * day + 1000],
    )
    const lawn = await db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM data.rank_point WHERE keyword_id=$1',
      [ids.lawn],
    )
    assert.equal(lawn.rows[0]?.n, 2)
  } finally {
    await db.end()
  }
})
