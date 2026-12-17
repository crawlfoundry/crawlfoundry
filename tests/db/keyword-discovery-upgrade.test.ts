// The discovery review upgrade (keyword_discovery_dispatch.sql) on data of the
// release before: runs with candidates, a finished purchase, an open quote,
// a queued collection without a queue entry, a running task and the removed
// monthly budget. The upgrade keeps every row, clamps counters to the new
// bounds, backfills start times and leaves the queued task for the worker's
// periodic pass.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'

const marker = 'Keyword discovery after the review of 17 Dec 2026'

await test('the discovery review upgrade runs on stored runs and orders', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const now = Date.now()
  const run = randomUUID()
  const ids = {
    done: randomUUID(),
    quoted: randomUUID(),
    queued: randomUUID(),
    running: randomUUID(),
  }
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
    await db.query(
      `INSERT INTO data.discovery_run(id,workspace_id,organization_id,number,seeds,market,language,groups,
         sources,created_by,created_at,updated_at)
       VALUES ($1,$2,$3,1,'["Kaffee"]','DE','de','{base}','{}',$4,$5,$5)`,
      [run, f.a, f.org, f.owner.subject, now - 60000],
    )
    await db.query(
      `INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,question,sources,provenance,created_at)
       SELECT $1,$2,'kaffee '||n,'Kaffee '||n,2,NULL,'{autocomplete}','[]',$3 FROM generate_series(1,30) n`,
      [run, f.a, now - 50000],
    )
    const task = (
      id: string,
      kind: string,
      state: string,
      extra: { maximum: number; charged?: number; found?: number; accepted?: boolean },
    ) =>
      db.query(
        `INSERT INTO data.discovery_task(id,workspace_id,organization_id,customer_id,run_id,kind,state,plan,
           maximum_cents,charged_cents,found,actor,idempotency,created_at,expires_at,accepted_at,lease,lease_until,
           attempts,finished_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
        [
          id,
          f.a,
          f.org,
          f.customerA,
          run,
          kind,
          state,
          JSON.stringify({ meter: 'dataforseo', priceVersion: 1 }),
          extra.maximum,
          extra.charged ?? null,
          extra.found ?? 0,
          f.owner.subject,
          extra.accepted ? randomUUID() : null,
          now - 40000,
          kind === 'collect' ? null : now + (state === 'quoted' ? 600000 : -1),
          extra.accepted ? now - 30000 : null,
          state === 'running' ? randomUUID() : null,
          state === 'running' ? now - 1000 : null,
          state === 'running' ? 1 : 0,
          state === 'completed' ? now - 20000 : null,
        ],
      )
    await task(ids.done, 'metrics', 'completed', {
      maximum: 40,
      charged: 12,
      found: 6200,
      accepted: true,
    })
    await task(ids.quoted, 'related', 'quoted', { maximum: 25 })
    await task(ids.queued, 'collect', 'queued', { maximum: 0 })
    await task(ids.running, 'metrics', 'running', { maximum: 30, accepted: true })
    await db.query(
      `INSERT INTO app.discovery_budget(organization_id,monthly_cents,version,updated_at,updated_by)
       VALUES ($1,2500,3,$2,$3)`,
      [f.org, now, f.owner.subject],
    )
    await db.query('COMMIT')

    const { pending: rest } = await validateHistory(db)
    const mine = rest[0]
    assert.ok(mine && mine.source.includes(marker))
    await db.query('BEGIN')
    await db.query(mine.source)
    await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [mine.id, mine.digest])
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    await db.end()
    throw error
  }

  try {
    const tasks = (
      await db.query(
        `SELECT id,state,found,started_at IS NOT NULL AS started,generation,held_cents AS held,request_hash
         FROM data.discovery_task ORDER BY created_at,id`,
      )
    ).rows as {
      id: string
      state: string
      found: number
      started: boolean
      generation: number
      held: number
      request_hash: string | null
    }[]
    const byId = new Map(tasks.map((row) => [row.id, row]))
    assert.equal(tasks.length, 4)
    // Counters fit the new bound of 5,000 candidates per run.
    assert.equal(byId.get(ids.done)?.found, 5000)
    // Started tasks keep their order in the fair queue. Quoted and queued ones start later.
    assert.equal(byId.get(ids.done)?.started, true)
    assert.equal(byId.get(ids.running)?.started, true)
    assert.equal(byId.get(ids.quoted)?.started, false)
    assert.equal(byId.get(ids.queued)?.started, false)
    // The queued collection keeps its state: the worker's periodic pass takes it.
    assert.equal(byId.get(ids.queued)?.state, 'queued')
    assert.ok(tasks.every((row) => row.generation === 0 && row.held === 0 && !row.request_hash))
    // Candidates keep their rows and wait for their first enrichment.
    const candidates = await db.query(
      `SELECT count(*)::int AS n,bool_and(NOT saved AND topic IS NULL AND terms='{}') AS fresh
       FROM data.discovery_candidate WHERE run_id=$1`,
      [run],
    )
    assert.deepEqual(candidates.rows[0], { n: 30, fresh: true })
    const enriched = await db.query<{ enriched_at: string | null }>(
      'SELECT enriched_at FROM data.discovery_run WHERE id=$1',
      [run],
    )
    assert.equal(enriched.rows[0]?.enriched_at, null)
    // The own monthly budget is gone. Registered limits take its place.
    const budget = await db.query<{ t: string | null }>(
      "SELECT to_regclass('app.discovery_budget') AS t",
    )
    assert.equal(budget.rows[0]?.t, null)
    // The customer reference is a validated foreign key now.
    const fk = await db.query<{ convalidated: boolean }>(
      `SELECT convalidated FROM pg_constraint WHERE conname='discovery_task_customer'`,
    )
    assert.equal(fk.rows[0]?.convalidated, true)
    // A new queued task without its queue entry is refused at commit.
    await db.query('BEGIN')
    await assert.rejects(
      (async () => {
        await db.query(
          `UPDATE data.discovery_task SET state='queued',idempotency=$2,accepted_at=$3,
          expires_at=$4 WHERE id=$1`,
          [ids.quoted, randomUUID(), now, now + 600000],
        )
        await db.query('COMMIT')
      })(),
    )
    await db.query('ROLLBACK').catch(() => undefined)
    // Deleting the run removes everything that belongs to it.
    await db.query('DELETE FROM data.discovery_run WHERE id=$1', [run])
    const left = await db.query(
      `SELECT (SELECT count(*) FROM data.discovery_task)::int AS tasks,
        (SELECT count(*) FROM data.discovery_candidate)::int AS candidates`,
    )
    assert.deepEqual(left.rows[0], { tasks: 0, candidates: 0 })
  } finally {
    await db.end()
  }
})
