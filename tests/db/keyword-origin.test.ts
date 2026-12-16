import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { KeywordId, type Filter, type ImportKeywords } from '@crawlfoundry/contracts/keywords'
import { importKeywords, keyword, library, policy } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'

async function connect(url: string, run: (db: Client) => Promise<void>) {
  const db = new Client({ connectionString: url })
  await db.connect()
  try {
    await run(db)
  } finally {
    await db.end()
  }
}
const all: Filter = { page: 1, order: 'phrase', desc: false }
const batch = (source: ImportKeywords['source'], ...phrases: string[]) =>
  ({
    market: 'DE',
    language: 'de',
    device: 'desktop',
    engine: 'google',
    location: null,
    list: null,
    tracked: false,
    maximumCents: 0,
    source,
    entries: phrases.map((phrase) => ({ phrase, topic: null })),
  }) satisfies ImportKeywords

await test('a saved keyword keeps its origin and adoption time across the upgrade', async (suite) => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const legacy = KeywordId.parse(randomUUID())
  const createdAt = Date.now() - 60000
  // Stop right before the origin column and store a row as the previous release did.
  await connect(urls.migrate, async (db) => {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) => source.includes('"adopted_at"'))
    assert.ok(cut > 0)
    await db.query('BEGIN')
    for (const { id, source, digest } of pending.slice(0, cut)) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    await db.query(
      `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
       VALUES ($1,$2,'Rosen','rosen','DE','de','desktop','google','','manual',false,'{}',$3,$3)`,
      [f.a, legacy, createdAt],
    )
    await db.query('UPDATE app.installation SET paused=true')
    await db.query('COMMIT')
  })
  await migrate(urls.migrate, epoch, policy)
  await connect(urls.migrate, (db) =>
    db.query('UPDATE app.installation SET paused=false').then(() => {}),
  )
  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  try {
    await suite.test('the previous row stays readable without an adoption time', async () => {
      const [row] = (await library(app, f.owner, f.a, all)).items
      assert.equal(row?.id, legacy)
      assert.equal(row.source, 'manual')
      assert.equal(row.adoptedAt, null)
      assert.equal(row.createdAt, createdAt)
    })

    const before = Date.now()
    const { ids } = await importKeywords(app, f.owner, f.a, batch('autocomplete', 'Tulpen'))
    const after = Date.now()
    const [tulip] = ids
    assert.ok(tulip)
    await suite.test(
      'a new import records its origin and time and a later adoption keeps both',
      async () => {
        await importKeywords(app, f.owner, f.a, batch('search_console', 'Tulpen'))
        const { entry } = await keyword(app, f.owner, f.a, tulip)
        assert.equal(entry.source, 'autocomplete')
        assert.ok(entry.adoptedAt && entry.adoptedAt >= before && entry.adoptedAt <= after)
      },
    )

    await suite.test('the private neighbor columns never leave the projection', async () => {
      const rows = [...(await library(app, f.owner, f.a, all)).items]
      rows.push((await keyword(app, f.owner, f.a, tulip)).entry)
      for (const row of rows) {
        const keys = Object.keys(row)
        for (const hidden of ['normalized', 'workspaceId', 'workspace_id', 'adopted_at'])
          assert.ok(!keys.includes(hidden), hidden)
      }
    })

    await suite.test('the library filters by origin inside the workspace', async () => {
      await importKeywords(app, f.owner, f.b, batch('autocomplete', 'Nelken'))
      const pick = async (origin: Filter['origin']) =>
        (await library(app, f.owner, f.a, { ...all, origin })).items.map((row) => row.phrase)
      assert.deepEqual(await pick('autocomplete'), ['Tulpen'])
      assert.deepEqual(await pick('manual'), ['Rosen'])
      assert.deepEqual(await pick('ideas'), [])
      assert.equal((await library(app, f.owner, f.a, { ...all, origin: 'autocomplete' })).total, 1)
    })

    await suite.test('a foreign workspace and a claimed purchase are refused', async () => {
      await assert.rejects(library(app, f.other, f.a, { ...all, origin: 'autocomplete' }), {
        code: 'not_found',
      })
      await assert.rejects(importKeywords(app, f.other, f.a, batch('audit', 'Lilien')), {
        code: 'not_found',
      })
      // Only a purchase may record ideas. A client cannot claim that origin.
      const claimed: ImportKeywords = batch('manual', 'Lilien')
      Reflect.set(claimed, 'source', 'ideas')
      await assert.rejects(async () => importKeywords(app, f.owner, f.a, claimed), { name: 'ZodError' })
      assert.deepEqual(
        (await library(app, f.owner, f.a, all)).items.map((row) => row.phrase),
        ['Rosen', 'Tulpen'],
      )
    })

    await suite.test('the database refuses a new origin without its adoption time', async () => {
      await connect(urls.migrate, async (db) => {
        await assert.rejects(
          db.query(
            `INSERT INTO data.keyword(workspace_id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
             VALUES ($1,'Iris','iris','DE','de','desktop','google','','audit',false,'{}',$2,$2)`,
            [f.a, Date.now()],
          ),
          { code: '23514' },
        )
      })
    })
  } finally {
    await app.close()
  }
})
