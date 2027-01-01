import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  createDataWork,
  decideSuggestion,
  reviewSuggestions,
  getSettings,
  updateSettings,
} from '@crawlfoundry/core'
import { setup, type TestSystem } from '../setup.ts'

const day = 86400000

async function keyword(t: TestSystem, phrase: string) {
  const id = randomUUID()
  await t.admin.query(
    `INSERT INTO data.keyword(workspace_id,id,phrase,normalized,market,language,device,engine,location,source,tracked,lists,created_at,updated_at)
     VALUES ($1,$2,$3,lower($3),'DE','de','desktop','google','','manual',true,'{}',$4,$4)`,
    [t.fixture.a, id, phrase, Date.now() - 900 * day],
  )
  return id
}
async function reading(t: TestSystem, id: string, at: number, position: number) {
  await t.admin.query(
    `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,observed_at,source,value,depth,position,landing)
     VALUES ($1,$2,'serp',$3,'manual','{}'::jsonb,100,$4,'https://garten.example/rosen/'||$4::integer)`,
    [t.fixture.a, id, at, position],
  )
}
async function packages(t: TestSystem, count: number, decision: 'applied' | 'declined' | null) {
  await t.admin.query(
    `INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at,decision,decided_at,decided_by)
     SELECT $1,'fixture',md5(random()::text||n),$2::bigint,$3::text,CASE WHEN $3::text IS NULL THEN NULL ELSE $2::bigint END,
       CASE WHEN $3::text IS NULL THEN NULL ELSE 'fixture' END FROM generate_series(1,$4) n`,
    [t.fixture.a, Date.now() - day, decision, count],
  )
}

await test('legacy limits: open work, ranking history and measurement markets', async (suite) => {
  await using t = await setup()
  const { a, owner, editor } = t.fixture

  await suite.test('only open packages count towards 200, decided ones never block', async () => {
    const terms = await Promise.all(
      ['Rosen', 'Rosen schneiden', 'Rosen pflanzen'].map((p) => keyword(t, p)),
    )
    for (const [i, id] of terms.entries()) await reading(t, id, Date.now() - 2 * day, 3 + i)
    // 60 decided packages exceed the former lifetime cap together with 199 open ones.
    await packages(t, 60, 'applied')
    await packages(t, 199, null)
    const preview = await createDataWork(t.app, editor, a, {})
    const refs = preview.suggestions?.map((row) => row.ref)
    assert.equal(refs?.length, 2)
    assert.ok(refs)
    await assert.rejects(createDataWork(t.app, editor, a, { refs }), { code: 'conflict' })
    const review = await reviewSuggestions(t.app, editor, a)
    assert.equal(review.items.length, 2)
    assert.equal(review.held.find((row) => row.reason === 'unconfirmed')?.count, 1)
    await assert.rejects(
      decideSuggestion(t.app, editor, a, {
        kind: 'plan',
        refs: review.items.map((row) => row.ref),
      }),
      { code: 'limit_reached' },
    )
    assert.deepEqual((await reviewSuggestions(t.app, editor, a)).items, review.items)
    const first = await createDataWork(t.app, editor, a, { refs: refs.slice(0, 1) })
    assert.equal(first.created, 1)
    assert.equal((await createDataWork(t.app, editor, a, {})).created, 0)
    await t.admin.query(
      `UPDATE data.work_package SET decision='declined',decided_at=created_at,decided_by='fixture'
       WHERE id=(SELECT id FROM data.work_package WHERE workspace_id=$1 AND creator='fixture' AND decision IS NULL LIMIT 1)`,
      [a],
    )
    const next = await createDataWork(t.app, editor, a, { refs: refs.slice(1) })
    assert.equal(next.created, 1)
    const open = await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM data.work_package WHERE workspace_id=$1 AND decision IS NULL',
      [a],
    )
    assert.equal(open.rows[0]?.n, 200)
    assert.equal(next.packages.filter((p) => p.state === 'open').length, 2)
  })

  await suite.test('old result lists leave a compact position behind', async () => {
    const id = await keyword(t, 'Rosen düngen')
    const old = Date.now() - 500 * day
    await reading(t, id, old, 12)
    await reading(t, id, Date.now() - day, 4)
    const kept = await t.admin.query(
      `SELECT observed_at FROM data.keyword_reading WHERE workspace_id=$1 AND keyword_id=$2`,
      [a, id],
    )
    assert.equal(kept.rows.length, 1)
    const archived = await t.admin.query<{ position: number; depth: number; landing: string }>(
      `SELECT position,depth,landing FROM data.keyword_position WHERE workspace_id=$1 AND keyword_id=$2 AND observed_at=$3`,
      [a, id, old],
    )
    assert.deepEqual(archived.rows, [
      { position: 12, depth: 100, landing: 'https://garten.example/rosen/12' },
    ])
  })

  await suite.test('the 366th measurement moves the oldest list into the compact history', async () => {
    const id = await keyword(t, 'Rosen kaufen')
    const start = Date.now() - 380 * day
    for (let i = 0; i < 366; i++) await reading(t, id, start + i * day, 1 + (i % 50))
    const counts = await t.admin.query<{ full: number; compact: number }>(
      `SELECT (SELECT count(*)::int FROM data.keyword_reading WHERE workspace_id=$1 AND keyword_id=$2) AS full,
       (SELECT count(*)::int FROM data.keyword_position WHERE workspace_id=$1 AND keyword_id=$2) AS compact`,
      [a, id],
    )
    assert.deepEqual(counts.rows[0], { full: 365, compact: 1 })
    await assert.rejects(reading(t, id, start - day, 9))
    await t.admin.query('DELETE FROM data.keyword WHERE workspace_id=$1 AND id=$2', [a, id])
    const left = await t.admin.query('SELECT FROM data.keyword_position WHERE keyword_id=$1', [id])
    assert.equal(left.rows.length, 0)
  })

  await suite.test('a website can measure the legacy markets but no other languages', async () => {
    const current = await getSettings(t.app, owner, a)
    const preferences = {
      name: current.name,
      market: current.market,
      language: current.language,
      pageLimit: current.pageLimit,
      crawl: current.crawl,
      revision: current.revision,
    }
    const saved = await updateSettings(t.app, owner, a, { ...preferences, market: 'PT' })
    assert.equal(saved.market, 'PT')
    await assert.rejects(updateSettings(t.app, owner, a, { ...preferences, market: 'SE' as 'PT' }))
    await assert.rejects(updateSettings(t.app, owner, a, { ...preferences, language: 'fr' as 'de' }))
  })
})
