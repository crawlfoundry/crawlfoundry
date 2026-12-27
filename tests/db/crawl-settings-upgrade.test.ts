// The crawl defaults on an installation that already holds websites
// (0090_crawl_settings.sql, crawl_settings.sql).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { getSettings, siteCrawlStatus, updateSettings } from '@crawlfoundry/core'
import { openDatabase } from '@crawlfoundry/database'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { sharedPostgres } from '../../tools/shared-postgres.ts'

await test('the crawl settings take over existing websites and refuse foreign or invalid values', async () => {
  await using resources = new AsyncDisposableStack()
  const pg = resources.use(await sharedPostgres())
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  const { pending } = await validateHistory(db)
  const cut = pending.findIndex(({ source }) => source.includes('ADD COLUMN "crawl" jsonb'))
  assert.ok(cut > 0)
  await db.query('BEGIN')
  for (const { id, source, digest } of pending.slice(0, cut)) {
    await db.query(source)
    await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
  }
  await db.query('COMMIT')
  // The former default, a chosen value and the largest one.
  await db.query(
    'UPDATE app.workspace SET page_limit=CASE id WHEN $1 THEN 25 WHEN $2 THEN 40 ELSE 5000 END WHERE id IN ($1,$2,$3)',
    [f.a, f.b, f.c],
  )
  const rows = async () =>
    (
      await db.query<{ row: Record<string, unknown> }>(
        "SELECT to_jsonb(w)-'crawl' AS row FROM app.workspace w ORDER BY id",
      )
    ).rows.map(({ row }) => row)
  const before = await rows()
  await db.query('UPDATE app.installation SET paused=true')

  await migrate(urls.migrate, epoch, policy)

  // Only the former default moves. Every other column that existed before stays.
  const known = new Set(Object.keys(before[0] ?? {}))
  assert.ok(known.has('page_limit'))
  const kept = (await rows()).map((row) =>
    Object.fromEntries(Object.entries(row).filter(([column]) => known.has(column))),
  )
  assert.deepEqual(
    kept,
    before.map((row) => ({ ...row, page_limit: row.page_limit === 25 ? 5000 : row.page_limit })),
  )
  const defaults = { rendering: 'auto', maxDepth: null, exclude: [] }
  const stored = await db.query<{ crawl: unknown }>('SELECT DISTINCT crawl FROM app.workspace')
  assert.deepEqual(stored.rows, [{ crawl: defaults }])
  await db.query('UPDATE app.installation SET paused=false')

  const app = await openDatabase({
    url: urls.app,
    role: 'app',
    epoch,
    policy,
    onError: (error: Error) => assert.fail(error),
  })
  resources.defer(() => app.close())
  const current = await getSettings(app, f.owner, f.a)
  assert.equal(current.pageLimit, 5000)
  assert.deepEqual(current.crawl, defaults)
  assert.equal((await getSettings(app, f.owner, f.b)).pageLimit, 40)
  const { name, market, language, revision } = current
  const wanted = { rendering: 'off', maxDepth: 4, exclude: ['/warenkorb', '/über-uns'] } as const
  const next = {
    name,
    market,
    language,
    revision,
    pageLimit: 300,
    crawl: { ...wanted, exclude: [...wanted.exclude] },
  }
  // Editors, readers and members of another organization cannot change them.
  for (const person of [f.editor, f.reader, f.other])
    await assert.rejects(updateSettings(app, person, f.a, next))
  await assert.rejects(updateSettings(app, f.owner, f.c, next))
  await assert.rejects(siteCrawlStatus(app, f.other, f.a))
  const saved = await updateSettings(app, f.owner, f.a, next)
  assert.equal(saved.pageLimit, 300)
  assert.deepEqual(saved.crawl, wanted)
  // Everyone who can see the website reads what its next crawl starts with.
  assert.deepEqual((await siteCrawlStatus(app, f.reader, f.a)).defaults, { ...wanted, pageLimit: 300 })
  assert.deepEqual((await getSettings(app, f.owner, f.b)).crawl, defaults)

  // The function itself refuses values the contract would never send.
  const source = await db.query<{ body: string }>(
    "SELECT prosrc AS body FROM pg_proc WHERE oid='app.save_preferences(uuid,int,text,text,text,int,jsonb)'::regprocedure",
  )
  const check = /IF \((jsonb_typeof\(defaults\)[\s\S]*?)\)\s*IS NOT TRUE THEN/.exec(
    source.rows[0]?.body ?? '',
  )?.[1]
  assert.ok(check)
  const accepts = async (value: unknown) =>
    (
      await db.query<{ ok: boolean | null }>(
        `SELECT (${check}) IS TRUE AS ok FROM (SELECT $1::jsonb AS defaults) v`,
        [JSON.stringify(value)],
      )
    ).rows[0]?.ok
  for (const value of [
    defaults,
    wanted,
    { ...defaults, maxDepth: 24 },
    { ...defaults, exclude: Array(100).fill('/a') },
  ])
    assert.equal(await accepts(value), true, JSON.stringify(value).slice(0, 80))
  for (const value of [
    null,
    [],
    'auto',
    {},
    { ...defaults, more: 1 },
    { rendering: 'auto', maxDepth: null },
    { ...defaults, rendering: 'some' },
    { ...defaults, rendering: ['auto'] },
    { ...defaults, rendering: null },
    { ...defaults, maxDepth: 0 },
    { ...defaults, maxDepth: 25 },
    { ...defaults, maxDepth: 1.5 },
    { ...defaults, maxDepth: '4' },
    { ...defaults, exclude: null },
    { ...defaults, exclude: '/a' },
    { ...defaults, exclude: ['/'] },
    { ...defaults, exclude: ['warenkorb'] },
    { ...defaults, exclude: [4] },
    { ...defaults, exclude: ['/' + 'a'.repeat(128)] },
    { ...defaults, exclude: Array(101).fill('/a') },
  ])
    assert.equal(await accepts(value), false, JSON.stringify(value)?.slice(0, 80))
  await assert.rejects(db.query(`UPDATE app.workspace SET crawl='[]' WHERE id=$1`, [f.a]), {
    code: '23514',
  })
})
