import assert from 'node:assert/strict'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { keywordDiscovery as store } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { candidateFilter, refreshEnrichment } from '../../packages/core/src/keyword-discovery-enrich.ts'
import { moduleQuery } from '../../packages/core/src/modules.ts'
import { world } from './keyword-discovery-fixture.ts'

export async function pageCandidates() {
  await using t = await setup()
  await using w = await world(t)
  const { a, owner } = t.fixture
  const run = await w.discovery.create(owner, a, {
    seeds: ['Kaffee'],
    market: 'DE',
    language: 'de',
    groups: ['base'],
  })
  await t.admin.query(
    `INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,question,sources,provenance,created_at)
     SELECT $1,$2,'kaffee '||n||' sorte '||(n%37),'Kaffee '||n||' Sorte '||(n%37),4,
       CASE WHEN n%9=0 THEN 'wie' END,ARRAY['autocomplete'],'[]',$3::bigint+n
     FROM generate_series(1,5000) n ON CONFLICT DO NOTHING`,
    [run.id, a, Date.now()],
  )
  await t.admin.query('DELETE FROM data.discovery_candidate WHERE run_id=$1 AND key NOT LIKE $2', [
    run.id,
    'kaffee % sorte %',
  ])
  await t.admin.query(
    `INSERT INTO data.discovery_metric(workspace_id,market,language,key,phrase,volume,difficulty,measured_at)
     SELECT $1,'DE','de',key,phrase,(abs(hashtext(key))%50000),(abs(hashtext(key))%100),$2
     FROM data.discovery_candidate WHERE run_id=$3 AND random()<0.8`,
    [a, Date.now(), run.id],
  )
  await t.admin.query('UPDATE data.discovery_run SET enriched_at=NULL WHERE id=$1', [run.id])
  // The enrichment of the run is computed and stored once after a change.
  const started = performance.now()
  assert.equal(await refreshEnrichment(t.app, owner, a, run.id), true)
  const refresh = performance.now() - started
  assert.equal(await refreshEnrichment(t.app, owner, a, run.id), false)
  const first = await w.discovery.candidates(owner, a, run.number, { sort: 'opportunity' })
  assert.equal(first.total, 5000)
  // Several topics: a row matches one of them.
  const named = (await w.discovery.topics(owner, a, run.number)).topics.slice(0, 2)
  assert.equal(named.length, 2)
  const inTopics = await w.discovery.candidates(owner, a, run.number, { topics: named.map((x) => x.id) })
  assert.equal(
    inTopics.total,
    named.reduce((sum, x) => sum + x.count, 0),
  )
  assert.ok(inTopics.rows.every((r) => named.some((x) => x.id === r.topic)))
  // Null stands for the keywords without a topic, alone and beside topics.
  await t.admin.query(
    `UPDATE data.discovery_candidate SET topic=NULL WHERE run_id=$1 AND key IN
     (SELECT key FROM data.discovery_candidate WHERE run_id=$1 AND topic=$2 LIMIT 3)`,
    [run.id, named[0]!.id],
  )
  const { unassigned } = await w.discovery.topics(owner, a, run.number)
  assert.ok(unassigned >= 3)
  const without = await w.discovery.candidates(owner, a, run.number, { topics: [null] })
  assert.equal(without.total, unassigned)
  assert.ok(without.rows.every((r) => r.topic === null))
  const both = await w.discovery.candidates(owner, a, run.number, { topics: [named[0]!.id, null] })
  assert.equal(both.total, named[0]!.count - 3 + unassigned)
  // Database time of each page, measured by the server itself so that load on
  // the test machine does not count. The plan must look up metrics and rows by
  // key: a scan of all metrics per candidate takes seconds.
  const timings: number[] = []
  for (const q of [
    { sort: 'volume' as const },
    { sort: 'opportunity' as const, page: 40 },
    { sort: 'phrase' as const, include: ['sorte 3'] },
    { tab: 'questions' as const, sort: 'difficulty' as const, volume: { min: 1000 } },
  ]) {
    const page = await w.discovery.candidates(owner, a, run.number, q)
    assert.ok(page.rows.length > 0)
    const filter = candidateFilter(q)
    await moduleQuery('keywords', t.app, owner, a, z.unknown(), async (tx) => {
      const stored = await store.runById(tx, a, run.id)
      assert.ok(stored)
      const explain = {
        execute: async (inner: SQL) => {
          const plan = await tx.execute(sql`EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${inner}`)
          const [root] = z
            .array(z.object({ 'Execution Time': z.number() }))
            .parse(plan.rows[0]?.['QUERY PLAN'])
          timings.push(root?.['Execution Time'] ?? Infinity)
          return { rows: [] }
        },
      }
      await store.candidatePage(explain as never, a, stored, filter).catch(() => undefined)
      return null
    })
  }
  console.log(
    'discovery page database time (ms): enrichment',
    Math.round(refresh),
    'pages',
    timings.map(Math.round).join(' '),
  )
  // Run summary and topics read the same 5,000 rows by key.
  assert.equal((await w.discovery.get(owner, a, run.number)).measured > 3000, true)
  assert.ok((await w.discovery.topics(owner, a, run.number)).topics.length > 0)
  assert.equal(timings.length, 4)
  assert.ok(Math.max(...timings) < 1000)
}
