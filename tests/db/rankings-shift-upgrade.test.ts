// Stored changes between measurements on an installation that already holds
// rankings (rankings_shift.sql). The upgrade derives them from the stored
// points, later readings keep them current, also when they arrive late.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'

const marker = 'Changes of rankings between measurements (docs/rankings-read.md'
const day = 86400000

await test('the change upgrade derives stored changes and keeps them current', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const today = Math.floor(Date.now() / day)
  const id = randomUUID()
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  const reading = (n: number, path: string, types: string[] | null) =>
    db.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,"position",
         absolute,landing)
       VALUES ($1,$2,'serp',$3,'manual',$4,100,2,2,$5)`,
      [
        f.a,
        id,
        n * day + 6 * 3600000,
        JSON.stringify({
          depth: 100,
          ...(types && { types }),
          results: [1, 2].map((organic) => ({
            absolute: organic,
            organic,
            url: organic === 2 ? `https://garten.example/${path}` : 'https://www.rival.example/',
            title: null,
          })),
        }),
        `https://garten.example/${path}`,
      ],
    )
  const shifts = async () =>
    (
      await db.query<{ day: number; serp: string | null; since: number | null; url: string | null }>(
        `SELECT day,serp_to AS serp,serp_since AS since,url_to AS url FROM data.rank_shift
         WHERE keyword_id=$1 ORDER BY day`,
        [id],
      )
    ).rows.map((r) => [today - r.day, r.serp, r.since === null ? null : today - r.since, r.url])
  try {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) => source.includes(marker))
    assert.ok(cut > 0)
    await db.query('BEGIN')
    for (const { id: change, source, digest } of pending.slice(0, cut)) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [change, digest])
    }
    await db.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,
         tracked,lists,created_at,updated_at)
       VALUES ($1,$2,'Rosen','rosen','DE','de','desktop','google','','manual',true,'{}',1,1)`,
      [f.a, id],
    )
    // Day 9 without types, day 6 images, day 3 a new page and images plus snippet.
    await reading(today - 9, 'a', null)
    await reading(today - 6, 'a', ['images'])
    await reading(today - 3, 'b/', ['images', 'featured_snippet'])
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    await db.end()
    throw error
  }

  try {
    const { pending: rest } = await validateHistory(db)
    assert.ok(rest[0]?.source.includes(marker))
    await db.query('BEGIN')
    for (const { id: change, source, digest } of rest) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [change, digest])
    }
    await db.query('COMMIT')
    // Images is bit 5, featured snippet bit 1. The page changes on day 3.
    assert.deepEqual(await shifts(), [[3, String(32 + 2), 6, 'https://garten.example/b/']])
    // A late reading between day 6 and 3 moves both changes.
    await reading(today - 4, 'b', ['images', 'featured_snippet'])
    assert.deepEqual(await shifts(), [[4, String(32 + 2), 6, 'https://garten.example/b']])
    // The same page with a closing slash is no change.
    await reading(today - 1, 'b/', ['images'])
    assert.deepEqual(await shifts(), [
      [4, String(32 + 2), 6, 'https://garten.example/b'],
      [1, '32', 3, null],
    ])
    await db.query('DELETE FROM data.rank_point WHERE keyword_id=$1 AND day=$2', [id, today - 4])
    assert.deepEqual(await shifts(), [
      [3, String(32 + 2), 6, 'https://garten.example/b/'],
      [1, '32', 3, null],
    ])
  } finally {
    await db.end()
  }
})
