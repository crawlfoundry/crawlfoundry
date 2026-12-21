import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/market-snapshots'
import { runLimits } from '@crawlfoundry/contracts/keyword-discovery'
import { setup } from '../setup.ts'
import { code, denied, fanout, organizationLimit, world } from './keyword-discovery-fixture.ts'

await test('Discovery previews read only, bind exact selections and never spend a daily limit', async () => {
  await using t = await setup()
  await using w = await world(t, { domainRows: 100 })
  const { owner, reader, other, a } = t.fixture
  await w.start()
  const metrics = { kind: 'metrics' }
  const competitor = { kind: 'competitor', domain: 'other.example', limit: 50 }
  const preview = (request: object) => w.discovery.preview(owner, a, 1, request)
  const counts = async () =>
    (
      await t.admin.query<{ tasks: number; quotes: number; imported: number }>(`SELECT
    (SELECT count(*)::int FROM data.discovery_task WHERE kind <> 'collect') tasks,
    (SELECT count(*)::int FROM data.discovery_usage WHERE purpose='quote') quotes,
    (SELECT count(*)::int FROM data.discovery_candidate WHERE phrase='Neue Bohnen') imported`)
    ).rows
  const empty = [{ tasks: 0, quotes: 0, imported: 0 }]
  const before = await w.discovery.budget(owner, a)
  const first = await preview(metrics)
  assert.ok(first.maximumCents > 0 && !('id' in first))
  assert.ok(!JSON.stringify(first).includes('grantId'))
  for (let i = 0; i < 21; i++) assert.equal((await preview(metrics)).previewId, first.previewId)
  await preview({ kind: 'related', modes: ['ideas'] })
  await preview(fanout)
  const paid = await preview(competitor)
  assert.ok(paid.maximumCents > 0)
  await denied('reader', () => w.discovery.preview(reader, a, 1, metrics))
  await denied('foreign workspace', () => w.discovery.preview(other, a, 1, metrics))
  const rows = await w.discovery.candidates(owner, a, 1, { pageSize: 10 })
  const selected = rows.rows.slice(0, 2).map((row) => ({ kind: 'metrics', keys: [row.key] }))
  assert.equal(selected.length, 2)
  const one = await preview(selected[0]!)
  const two = await preview(selected[1]!)
  const filter = { exact: rows.rows[0]!.phrase }
  const filtered = await preview({ kind: 'metrics', filter })
  assert.ok(first.purchased > 1)
  assert.equal(filtered.purchased, 1)
  assert.equal(filtered.maximumCents, one.maximumCents)
  assert.equal(await code(() => preview({ ...selected[0], filter })), 'invalid_request')
  assert.equal(one.maximumCents, two.maximumCents)
  assert.notEqual(one.previewId, two.previewId)
  assert.equal(await code(() => w.discovery.quote(owner, a, 1, selected[1], one.previewId)), 'conflict')
  assert.deepEqual(await counts(), empty)
  assert.deepEqual(await w.discovery.budget(owner, a), before)

  // Newly available rows may replace a paid purchase. Typing the domain must
  // not import the rows until the person actually clicks.
  const snapshot = DomainSnapshot.parse({
    kind: 'domainSnapshot',
    domain: competitor.domain,
    date: new Date().toISOString().slice(0, 10),
    market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
    origin: 'snapshot',
    partial: false,
    source: 'test',
    depth: 10,
    rows: [{ phrase: 'Neue Bohnen', organic: [] }],
  })
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES($1,$2,'domainSnapshot','Snapshot',$3,repeat('b',64),1,1)`,
    [a, randomUUID(), snapshot],
  )
  const reused = await preview(competitor)
  assert.equal(reused.maximumCents, 0)
  assert.equal(reused.reused, 1)
  assert.deepEqual(await counts(), empty)
  assert.equal((await w.discovery.quote(owner, a, 1, competitor, paid.previewId)).maximumCents, 0)
  assert.deepEqual(await counts(), [{ tasks: 0, quotes: 1, imported: 1 }])

  const fresh = await preview(metrics)
  await organizationLimit(t, 0)
  const blocked = await preview(metrics)
  assert.equal(blocked.blocked, 'budget')
  assert.equal(blocked.blocking?.period, 'daily')
  assert.equal(await code(() => w.discovery.quote(owner, a, 1, metrics, fresh.previewId)), 'conflict')
  assert.deepEqual(await counts(), [{ tasks: 0, quotes: 1, imported: 1 }])

  // The installation limit is independent of the organization's daily cap.
  // Even a valid quote cannot reserve money after another payment used it up.
  await t.admin.query(
    "UPDATE billing.budget SET maximum=500 WHERE kind='organization' AND unit='cents' AND period='daily' AND subject=$1",
    [t.fixture.org],
  )
  const allowed = await preview(metrics)
  const quote = await w.discovery.quote(owner, a, 1, metrics, allowed.previewId)
  assert.equal(quote.previewId, allowed.previewId)
  assert.ok(quote.maximumCents > 0)
  await t.admin.query(
    "UPDATE app.provider_setting SET settings=jsonb_set(settings,'{monthlyLimitCents}','200000') WHERE kind='dataforseo'",
  )
  await t.admin.query(
    "INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at) VALUES ($1,'dataforseo',100000,$2)",
    [randomUUID(), Date.now()],
  )
  const limits = await w.discovery.budget(owner, a)
  assert.equal(await code(() => w.confirm(owner, a, 1, quote)), 'limit_reached')
  assert.deepEqual(await w.discovery.budget(owner, a), limits)
  assert.deepEqual(
    (
      await t.admin.query(
        `SELECT state, EXISTS(SELECT FROM app.provider_usage WHERE id=$1) AS held
    FROM data.discovery_task WHERE id=$1`,
        [quote.id],
      )
    ).rows,
    [{ state: 'quoted', held: false }],
  )
  assert.equal(w.posts(), 0)
  assert.equal(w.ai.length, 0)
  // Rows above the batch size have yet to be bought, not already paid for.
  await t.admin.query(
    `INSERT INTO data.discovery_candidate
    (run_id,workspace_id,key,phrase,words,sources,provenance,created_at)
    SELECT c.run_id,c.workspace_id,'probe-'||i,'probe-'||i,1,c.sources,c.provenance,c.created_at
    FROM (SELECT * FROM data.discovery_candidate WHERE workspace_id=$1 LIMIT 1) c,
      generate_series(1,$2::integer) i`,
    [a, runLimits.metricsPerOrder + 1],
  )
  const capped = await preview({ kind: 'metrics', filter: { starts: 'probe-' } })
  assert.equal(capped.purchased, runLimits.metricsPerOrder)
  assert.equal(capped.reused, 0)
})
