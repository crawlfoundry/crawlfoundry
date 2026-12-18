// One competitor pool per website (competitor_pool.sql, docs/competitors.md):
// rankings and the competitor analysis read and write the same rows, tracked
// result lists add suggestions with evidence, hidden hosts stay hidden, and
// the pool stays inside the website and the roles.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { addReading, importKeywords, policy } from '@crawlfoundry/core'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { rankingService } from '@crawlfoundry/core/rankings'
import type { ImportKeywords } from '@crawlfoundry/contracts/keywords'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'
import { setup } from '../setup.ts'

const day = 86400000
const today = Math.floor(Date.now() / day)
const at = (n: number) => n * day + 6 * 3600000
const body = {
  entries: [
    { phrase: 'Rosen schneiden', topic: null },
    { phrase: 'Rasen düngen', topic: null },
    { phrase: 'Hecke pflanzen', topic: null },
  ],
  tracked: true,
  maximumCents: 0,
  source: 'manual',
  list: 'Kern',
  market: 'DE',
  language: 'de',
  engine: 'google',
  device: 'desktop',
  location: null,
} satisfies ImportKeywords
// The own page at `own`, rival1…rival20 around it, a video platform at 20.
function serp(own: number | null) {
  const results = []
  for (let organic = 1; organic <= 20; organic++)
    results.push({
      absolute: organic,
      organic,
      url:
        organic === own
          ? 'https://garten.example/rosen'
          : organic === 20
            ? 'https://www.youtube.com/watch'
            : `https://www.rival${organic}.example/${organic}`,
      title: null,
    })
  return { depth: 20, results, features: { ai: 'other', snippet: 'absent', local: 'unknown' } } as const
}
const code = async (run: () => Promise<unknown>) => {
  try {
    await run()
    return 'ok'
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

await test('the competitor pool is shared, discovered and bounded', async (suite) => {
  await using t = await setup()
  const { a, b, owner, editor, reader, other } = t.fixture
  const pool = competitorPoolService(t.app)
  const rankings = rankingService(t.app)
  const ids = (await importKeywords(t.app, owner, a, body)).ids
  await importKeywords(t.app, owner, b, body)
  for (const [i, id] of ids.entries())
    await addReading(t.app, owner, a, {
      id,
      reading: {
        kind: 'serp',
        source: 'manual',
        costCents: 0,
        observedAt: at(today - 1),
        value: serp(i === 1 ? null : 3),
      },
    })
  await t.admin.query('SELECT data.rank_maintain()')

  await suite.test('tracked result lists become suggestions with evidence', async () => {
    const found = await pool.list(owner, a, { state: 'suggested' })
    assert.equal(found.pageSize, 10)
    assert.equal(found.items.length, 10)
    assert.ok(found.total > 10)
    assert.equal(found.counts.confirmed, 0)
    const first = found.items[0]!
    assert.deepEqual(first.sources, ['tracking'])
    assert.equal(first.state, 'suggested')
    // rival1 ranks on all three keywords, the own site on two of them.
    const rival1 = [
      ...found.items,
      ...(await pool.list(owner, a, { state: 'suggested', page: 2 })).items,
    ].find((x) => x.host === 'rival1.example')
    assert.deepEqual(
      rival1?.evidence && [rival1.evidence.keywords, rival1.evidence.shared, rival1.evidence.top10],
      [3, 2, 3],
    )
    assert.equal(rival1?.evidence?.overlap, 10000)
    assert.ok((rival1?.evidence?.visibility ?? 0) > 0)
    // Platforms and the own site are no competitors.
    const all = await t.admin.query<{ host: string }>(
      `SELECT host FROM data.competitor WHERE workspace_id=$1`,
      [a],
    )
    assert.ok(!all.rows.some((r) => r.host === 'garten.example'))
    for (let page = 1; page <= Math.ceil(found.total / 10); page++)
      assert.ok(
        !(await pool.list(owner, a, { state: 'suggested', page })).items.some(
          (x) => x.host === 'youtube.com',
        ),
      )
  })

  await suite.test('rankings and the analysis read and write the same pool', async () => {
    // Confirmed in the analysis, fixed in rankings.
    const added = await pool.change(owner, a, {
      domain: 'www.Rival1.example',
      state: 'confirmed',
      source: 'analysis',
    })
    assert.equal(added.entry?.state, 'confirmed')
    assert.deepEqual(added.entry?.sources, ['tracking', 'analysis'])
    assert.deepEqual(
      (await rankings.fixedCompetitors(owner, a)).items.map((x) => x.host),
      ['rival1.example'],
    )
    // Followed in rankings, in the pool of the analysis.
    await rankings.addCompetitor(owner, a, { domain: 'neu.example', label: 'Neu' })
    const kept = await pool.list(owner, a, { state: 'confirmed' })
    assert.deepEqual(
      kept.items.map((x) => [x.host, x.label, x.sources]),
      [
        ['rival1.example', null, ['tracking', 'analysis']],
        ['neu.example', 'Neu', ['tracking']],
      ],
    )
    assert.equal(kept.counts.confirmed, 2)
    // A saved competitor analysis joins the pool as well.
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES($1,$2,'competitor','Rival',$3,repeat('c',64),$4,$4)`,
      [
        a,
        randomUUID(),
        JSON.stringify({ kind: 'competitor', domain: 'www.saved.example', market: 'DE', note: null }),
        Date.now(),
      ],
    )
    assert.deepEqual(
      (await pool.list(owner, a, { state: 'confirmed' })).items.map((x) => x.host).sort(),
      ['neu.example', 'rival1.example', 'saved.example'],
    )
    // A confirmed host shows as fixed in the rankings competitors after the worker ran.
    await t.admin.query('SELECT data.rank_maintain()')
    const period = {
      from: new Date((today - 6) * day).toISOString().slice(0, 10),
      to: new Date(today * day).toISOString().slice(0, 10),
    }
    const read = await rankings.competitors(owner, a, { period, filter: {} })
    assert.ok(read.items.some((x) => x.host === 'rival1.example' && x.fixed))
  })

  await suite.test('hidden suggestions stay hidden, removed hosts go back', async () => {
    await pool.change(owner, a, { domain: 'rival2.example', state: 'hidden' })
    // The next discovery keeps the decision and refreshes the evidence.
    await t.admin.query('SELECT data.rank_host_refresh($1,$2)', [a, today - 1])
    const hidden = await pool.list(owner, a, { state: 'hidden' })
    assert.deepEqual(
      hidden.items.map((x) => [x.host, x.evidence?.keywords]),
      [['rival2.example', 3]],
    )
    assert.ok(
      !(await pool.list(owner, a, { state: 'suggested' })).items.some(
        (x) => x.host === 'rival2.example',
      ),
    )
    // Out of the pool: a host found in tracked lists stays a suggestion, any other host leaves.
    assert.equal((await pool.remove(owner, a, { domain: 'rival1.example' })).entry?.state, 'suggested')
    assert.equal((await pool.remove(owner, a, { domain: 'neu.example' })).entry, null)
    assert.equal(await code(() => pool.remove(owner, a, { domain: 'neu.example' })), 'not_found')
    assert.equal(
      await code(() => rankings.removeCompetitor(owner, a, { domain: 'rival3.example' })),
      'not_found',
      'rankings only removes confirmed hosts',
    )
  })

  await suite.test('ten confirmed hosts at most, in the service and in SQL', async () => {
    assert.equal(
      await code(() => pool.change(owner, a, { domain: 'garten.example', state: 'confirmed' })),
      'invalid_request',
    )
    assert.equal(
      await code(() => pool.change(owner, a, { domain: 'blog.garten.example', state: 'suggested' })),
      'invalid_request',
    )
    for (let i = 1; i <= 9; i++)
      await pool.change(owner, a, { domain: `extra${i}.example`, state: 'confirmed' })
    assert.equal((await pool.list(owner, a, {})).counts.confirmed, 10)
    assert.equal(
      await code(() => pool.change(owner, a, { domain: 'rival4.example', state: 'confirmed' })),
      'limit_reached',
    )
    assert.equal(
      await code(() => rankings.addCompetitor(owner, a, { domain: 'eleven.example' })),
      'limit_reached',
    )
    // Relabeling a confirmed host works at the limit.
    const relabeled = await pool.change(owner, a, {
      domain: 'extra1.example',
      state: 'confirmed',
      label: 'Eins',
    })
    assert.equal(relabeled.entry?.label, 'Eins')
    await assert.rejects(
      t.admin.query(
        `UPDATE data.competitor SET state='confirmed',confirmed_at=1 WHERE workspace_id=$1 AND host='rival4.example'`,
        [a],
      ),
      { code: '23514' },
    )
    // A saved analysis over the limit becomes a suggestion.
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES($1,$2,'competitor','Full',$3,repeat('d',64),$4,$4)`,
      [
        a,
        randomUUID(),
        JSON.stringify({ kind: 'competitor', domain: 'full.example', market: 'DE', note: null }),
        Date.now(),
      ],
    )
    const full = await t.admin.query(
      `SELECT state,sources FROM data.competitor WHERE workspace_id=$1 AND host='full.example'`,
      [a],
    )
    assert.deepEqual(full.rows[0], { state: 'suggested', sources: ['analysis'] })
  })

  await suite.test('tenant, website and role boundaries', async () => {
    const seen = await pool.list(reader, a, { state: 'confirmed' })
    assert.equal(seen.canManage, false)
    assert.equal(seen.counts.confirmed, 10)
    assert.equal(
      await code(() => pool.change(reader, a, { domain: 'x.example', state: 'confirmed' })),
      'forbidden',
    )
    assert.equal(await code(() => pool.remove(reader, a, { domain: 'extra1.example' })), 'forbidden')
    assert.equal((await pool.list(editor, a, {})).canManage, true)
    // Website b has its own empty pool, a change there stays there.
    const poolB = await pool.list(owner, b, { state: 'suggested' })
    assert.deepEqual(poolB.counts, { confirmed: 0, suggested: 0, hidden: 0 })
    await pool.change(owner, b, { domain: 'extra1.example', state: 'hidden' })
    assert.equal(
      (await pool.list(owner, a, {})).items.find((x) => x.host === 'extra1.example')?.state,
      'confirmed',
    )
    // The reader has no grant on b, the foreign owner none on a.
    assert.notEqual(await code(() => pool.list(reader, b, {})), 'ok')
    assert.notEqual(await code(() => pool.list(other, a, {})), 'ok')
    assert.notEqual(
      await code(() => pool.change(other, a, { domain: 'x.example', state: 'confirmed' })),
      'ok',
    )
    assert.notEqual(await code(() => pool.remove(other, a, { domain: 'extra1.example' })), 'ok')
    // The old fixed list takes no more writes from the app.
    const grants = await t.admin.query<{ write: boolean; read: boolean }>(
      `SELECT has_table_privilege('cf_app','data.rank_competitor','INSERT,UPDATE,DELETE') AS write,
         has_table_privilege('cf_app','data.competitor','SELECT') AS read`,
    )
    assert.deepEqual(grants.rows[0], { write: false, read: true })
    // Evidence belongs to the worker.
    const evidence = await t.admin.query<{ allowed: boolean }>(
      `SELECT has_column_privilege('cf_app','data.competitor','keywords','UPDATE') AS allowed`,
    )
    assert.equal(evidence.rows[0]?.allowed, false)
  })
})

const marker = 'One competitor pool per website (18 Dec 2026'

await test('the upgrade moves fixed competitors and saved analyses into the pool once', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  const doc = (workspace: string, domain: string, created: number) =>
    db.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES($1,$2,'competitor','Rival',$3,repeat('e',64),$4,$4)`,
      [
        workspace,
        randomUUID(),
        JSON.stringify({ kind: 'competitor', domain, market: 'DE', note: null }),
        created,
      ],
    )
  const rows = async () =>
    (
      await db.query<Record<string, unknown>>(
        `SELECT workspace_id AS site,host,state,sources,label,confirmed_at AS confirmed FROM data.competitor
         ORDER BY workspace_id,host`,
      )
    ).rows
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
      `INSERT INTO data.rank_competitor(workspace_id,host,label,created_at,created_by)
       VALUES ($1,'fest.example','Fest',1000,'x'),($1,'beide.example',NULL,2000,'x')`,
      [f.a],
    )
    await doc(f.a, 'www.Beide.example', 3000)
    await doc(f.a, 'analyse.example', 4000)
    await doc(f.a, 'shop.garten.example', 5000)
    await doc(f.b, 'fremd.example', 6000)
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    await db.end()
    throw error
  }
  try {
    const { pending: rest } = await validateHistory(db)
    assert.ok(rest[0]?.source.includes(marker))
    const source = rest[0]!.source
    await db.query('BEGIN')
    for (const { id: change, source, digest } of rest) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [change, digest])
    }
    await db.query('COMMIT')
    const expected = [
      {
        site: f.a,
        host: 'analyse.example',
        state: 'confirmed',
        sources: ['analysis'],
        label: null,
        confirmed: 4000,
      },
      {
        site: f.a,
        host: 'beide.example',
        state: 'confirmed',
        sources: ['tracking', 'analysis'],
        label: null,
        confirmed: 2000,
      },
      {
        site: f.a,
        host: 'fest.example',
        state: 'confirmed',
        sources: ['tracking'],
        label: 'Fest',
        confirmed: 1000,
      },
      {
        site: f.b,
        host: 'fremd.example',
        state: 'confirmed',
        sources: ['analysis'],
        label: null,
        confirmed: 6000,
      },
    ].sort((x, y) => (x.site + x.host < y.site + y.host ? -1 : 1))
    const normalize = (list: Record<string, unknown>[]) =>
      list.map((r) => ({ ...r, confirmed: Number(r.confirmed) }))
    assert.deepEqual(normalize(await rows()), expected)
    // Running the backfill again changes nothing.
    const backfill = source.slice(source.indexOf('DO $$'), source.indexOf('END $$;') + 'END $$;'.length)
    await db.query(backfill)
    assert.deepEqual(normalize(await rows()), expected)
  } finally {
    await db.end()
  }
})
