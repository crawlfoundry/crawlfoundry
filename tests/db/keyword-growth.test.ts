import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { library, policy } from '@crawlfoundry/core'
import { bind, listScopes, openDatabase } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

// An import fills a small site faster than PostgreSQL refreshes its statistics,
// and a connection keeps the plan it made for the small table. The table view
// must not compare every keyword with every other one then: with 10,000 of them
// that took minutes and ended at the statement timeout of 20 s.
const size = 10000
const budget = 5000

await test('the keyword table stays fast while a small site grows to 10,000 keywords', async () => {
  await using t = await setup()
  const { a, b, owner } = t.fixture
  const at = Date.now() - 86400000
  // Only this test decides when statistics are refreshed. The purchased values
  // below have no order: they load the comparison without buying anything.
  await t.admin.query(`ALTER TABLE data.keyword SET (autovacuum_enabled=false);
    ALTER TABLE data.keyword_reading SET (autovacuum_enabled=false);
    ALTER TABLE data.keyword_reading DISABLE TRIGGER USER`)
  const links = await t.admin.query<{ name: string }>(`SELECT conname AS name FROM pg_constraint
    WHERE conrelid='data.keyword_reading'::regclass AND contype='f' AND confrelid='jobs.keyword_order'::regclass`)
  assert.equal(links.rows.length, 1)
  await t.admin.query(`ALTER TABLE data.keyword_reading DROP CONSTRAINT "${links.rows[0]?.name}"`)
  const analyze = () => t.admin.query('ANALYZE data.keyword; ANALYZE data.keyword_reading')
  const add = (site: string, count: number, device: string) =>
    t.admin.query(
      `INSERT INTO data.keyword(workspace_id,phrase,normalized,market,language,device,engine,location,source,
       tracked,lists,created_at,updated_at)
     SELECT $1,'wort '||i,'wort '||i,'DE','de',$3,'google','','manual',false,'{}',$4,$4
     FROM generate_series(1,$2::int) i`,
      [site, count, device, at],
    )
  for (const source of ['file', 'provider']) {
    await t.admin.query('DELETE FROM data.keyword')
    await t.admin.query('VACUUM data.keyword, data.keyword_reading')
    // The statistics know another site only.
    await add(b, 5, 'desktop')
    await analyze()
    // One connection remembers its plans, as a running server does.
    await using resources = new AsyncDisposableStack()
    const app = await openDatabase({ url: t.urls.app, role: 'app', epoch: t.epoch, policy, size: 1 })
    resources.defer(() => app.close())
    const view = () => library(app, owner, a, { page: 1, order: 'volume', desc: true, size: 10 })
    const risen = () =>
      library(app, owner, a, { page: 1, order: 'position', desc: false, size: 10, focus: 'up' })
    for (let i = 0; i < 8; i++) {
      await view()
      await risen()
    }
    await add(a, size, 'desktop')
    await add(a, size / 10, 'mobile')
    await t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,order_id,observed_at,value)
     SELECT workspace_id,id,'metrics',$2::text,CASE WHEN $2::text='provider' THEN gen_random_uuid() END,$3,
       '{"volume":5,"difficulty":5,"competition":null,"cpc":null,"intent":null,"trend":[]}'
     FROM data.keyword WHERE workspace_id=$1 AND device='desktop'`,
      [a, source, at],
    )
    // Two rankings each: today's position and a worse one the day before.
    await t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value,depth,position,absolute,landing)
     SELECT workspace_id,id,'serp','file',$2::bigint-day*86400000,
       '{"depth":1,"results":[{"absolute":1,"organic":1,"url":"https://rival.example/","title":null}]}',
       10,1+day,1+day,'https://garten.example/'
     FROM data.keyword,generate_series(0,1) day WHERE workspace_id=$1 AND device='desktop'`,
      [a, at],
    )
    for (const state of ['first', 'second']) {
      const start = performance.now()
      const page = await view()
      const ms = Math.round(performance.now() - start)
      assert.equal(page.total, size * 1.1)
      // Purchased values without a completed order stay hidden.
      assert.equal(page.withMetrics, source === 'file' ? size : 0)
      assert.ok(ms < budget, `${source}, ${state} view: ${ms} ms`)
      const before = performance.now()
      const up = await risen()
      const upMs = Math.round(performance.now() - before)
      assert.equal(up.total, size)
      assert.ok(upMs < budget, `${source}, ${state} view of risen keywords: ${upMs} ms`)
      if (process.env.CF_LOAD) console.log(source, state, ms, 'ms, risen', upMs, 'ms')
    }
    // A single keyword must not pay for the whole site.
    const single = await app.read(owner, async (tx) => {
      const [scope] = await listScopes(tx, a)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      const { rows } = await tx.execute(sql`SELECT id FROM data.keyword
        WHERE workspace_id=${a} AND device='desktop' LIMIT 1`)
      const start = performance.now()
      const found = await tx.execute(
        sql`SELECT * FROM data.keyword_metrics(${a},ARRAY[${rows[0]?.id}]::uuid[],true)`,
      )
      return { count: found.rows.length, ms: performance.now() - start }
    })
    assert.equal(single.count, source === 'file' ? 1 : 0)
    assert.ok(single.ms < budget / 5, `${source}, single keyword: ${Math.round(single.ms)} ms`)
    if (process.env.CF_LOAD) console.log(source, 'single', Math.round(single.ms), 'ms')
  }
})
