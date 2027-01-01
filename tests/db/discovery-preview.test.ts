import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DomainSnapshot } from '@crawlfoundry/contracts/market-snapshots'
import { runLimits } from '@crawlfoundry/contracts/keyword-discovery'
import { setup } from '../setup.ts'
import { code, denied, fanout, organizationLimit, overview, world } from './keyword-discovery-fixture.ts'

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

await test('two buyers can confirm each expansion only once, even after delivery', async () => {
  await using t = await setup()
  await using w = await world(t, { domainRows: 100 })
  const { owner, editor, a } = t.fixture
  await w.start()
  const keys = (await w.discovery.candidates(owner, a, 1, { pageSize: 2 })).rows.map((r) => r.key)
  assert.equal(keys.length, 2)
  const domain = 'other.example'
  for (const [parallel, request] of [
    [false, { kind: 'related', modes: ['ideas'], keys }],
    [true, { kind: 'related', modes: ['suggestions'] }],
    [false, { kind: 'competitor', domain }],
    [true, { kind: 'competitor', domain, gapOnly: true }],
  ] as const) {
    const first = await w.discovery.quote(owner, a, 1, request)
    const second = await w.discovery.quote(editor, a, 1, request)
    assert.ok(first.maximumCents > 0)
    assert.equal(first.maximumCents, second.maximumCents)
    const buy = () => code(() => w.confirm(owner, a, 1, first))
    const other = () => code(() => w.confirm(editor, a, 1, second))
    const before = w.posts()
    const results = parallel ? await Promise.all([buy(), other()]) : [await buy(), await other()]
    assert.deepEqual([...results].sort(), ['conflict', 'ok'])
    const retry = results[0] === 'ok' ? other : buy
    // A quote can have missed an earlier admission that had not committed yet.
    if (!parallel) {
      await t.admin.query(
        `UPDATE data.discovery_task b SET created_at=a.accepted_at+1
         FROM data.discovery_task a WHERE a.id=$1 AND b.id=$2 AND b.state='quoted'`,
        [first.id, second.id],
      )
      assert.equal(await retry(), 'conflict')
    }
    if (request.kind === 'competitor')
      assert.equal((await w.discovery.preview(editor, a, 1, request)).blocked, 'pending')
    await w.drain()
    assert.equal(w.posts(), before + 1)
    assert.equal(await retry(), 'conflict')
  }
})

await test('two buyers can replace a missing competitor answer only once', async () => {
  await using t = await setup()
  const { owner, editor, a } = t.fixture
  let calls = 0
  await using w = await world(t, {
    domainRows: 100,
    dataforseo: (request) => {
      if (request.url.endsWith('/id_list')) return Promise.reject(Error('list unavailable'))
      if (++calls === 1) return Promise.reject(Error('answer lost'))
      return Promise.resolve(overview(request, ['Espressobohnen']))
    },
  })
  await w.start()
  const request = { kind: 'competitor', domain: 'other.example', limit: 50 }
  const lost = await w.discovery.quote(owner, a, 1, request)
  await w.confirm(owner, a, 1, lost)
  await w.drain()
  const orders = async () => (await w.discovery.orders(owner, a, 1)).orders
  const original = (await orders()).find((o) => o.id === lost.id)
  assert.ok(original)
  assert.equal(original.state, 'unresolved')
  assert.ok(original.heldCents > 0)
  const preview = await w.discovery.preview(owner, a, 1, request)
  assert.deepEqual([preview.blocked, preview.purchased], [null, 50])
  const first = await w.discovery.quote(owner, a, 1, request, preview.previewId)
  const second = await w.discovery.quote(editor, a, 1, request)
  const race = await Promise.all([
    code(() => w.confirm(owner, a, 1, first)),
    code(() => w.confirm(editor, a, 1, second)),
  ])
  assert.deepEqual([...race].sort(), ['conflict', 'ok'])
  await w.drain()
  const results = await orders()
  assert.equal(results.find((o) => o.id === lost.id)?.heldCents, original.heldCents)
  const winner = race[0] === 'ok' ? first : second
  assert.equal(results.find((o) => o.id === winner.id)?.state, 'completed')
  const again = await w.discovery.quote(owner, a, 1, request)
  assert.deepEqual([again.purchased, again.maximumCents, calls], [0, 0, 2])
})

await test('a queued metrics plan without keys refuses both preview and quote with a conflict', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.start()
  const request = { kind: 'metrics', keys: ['kaffeemaschine'] }
  const quote = await w.discovery.quote(owner, a, 1, request)
  await w.confirm(owner, a, 1, quote)
  await t.admin.query(`UPDATE data.discovery_task SET plan=plan-'keys' WHERE id=$1`, [quote.id])
  assert.equal(await code(() => w.discovery.preview(owner, a, 1, request)), 'conflict')
  assert.equal(await code(() => w.discovery.quote(owner, a, 1, request)), 'conflict')
  assert.equal(w.posts(), 0)
})

await test('metric offers count the selected missing and old keys and reject overlapping orders', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  const run = await w.start()
  const page = await w.discovery.candidates(owner, a, run.number, { pageSize: 3 })
  const keys = page.rows.map((r) => r.key)
  assert.equal(keys.length, 3)
  await t.admin.query(
    `INSERT INTO data.discovery_metric(workspace_id,market,language,key,phrase,volume,measured_at)
     SELECT workspace_id,'DE','de',key,phrase,0,$3::bigint-CASE WHEN key=$4 THEN 2678400000 ELSE 0 END
     FROM data.discovery_candidate WHERE run_id=$1 AND key=ANY($2::text[])`,
    [run.id, keys.slice(0, 2), Date.now(), keys[0]],
  )
  const request = { kind: 'metrics', keys }
  const offer = await w.discovery.preview(owner, a, 1, request)
  assert.deepEqual(offer.metrics, { missing: 1, outdated: 1, current: 0 })
  assert.deepEqual([offer.reused, offer.purchased], [1, 2])
  const first = await w.discovery.quote(owner, a, 1, request, offer.previewId)
  assert.deepEqual(first.metrics, offer.metrics)
  assert.equal(first.maximumCents, offer.maximumCents)
  const overlap = { kind: 'metrics', keys: [keys[0]] }
  const second = await w.discovery.quote(owner, a, 1, overlap)
  const later = await w.discovery.quote(owner, a, 1, overlap)
  assert.deepEqual(second.metrics, { missing: 0, outdated: 1, current: 0 })
  assert.equal(w.posts(), 0)
  await w.confirm(owner, a, 1, first)
  assert.equal(await code(() => w.confirm(owner, a, 1, second)), 'conflict')
  assert.equal(await code(() => w.discovery.quote(owner, a, 1, overlap)), 'conflict')
  assert.equal(await code(() => w.confirm(owner, a, 1, later)), 'conflict')
  await w.drain()
  assert.equal(await code(() => w.confirm(owner, a, 1, later)), 'conflict')
  assert.equal(w.posts(), 1)
  const order = (await w.discovery.orders(owner, a, 1)).orders.find((o) => o.id === first.id)
  // The supplier fixture omits the last requested phrase.
  assert.equal(order?.found, 1)
})

await test('a second buyer sees only missing metrics while the first purchase is running', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, editor, a } = t.fixture
  await w.start()
  const keys = (await w.discovery.candidates(owner, a, 1, { pageSize: 3 })).rows.map((r) => r.key)
  assert.equal(keys.length, 3)
  const request = { kind: 'metrics', keys: keys.slice(0, 2) }
  const first = await w.discovery.quote(owner, a, 1, request)
  const second = await w.discovery.quote(editor, a, 1, request)
  const race = await Promise.all([
    code(() => w.confirm(owner, a, 1, first)),
    code(() => w.confirm(editor, a, 1, second)),
  ])
  assert.deepEqual([...race].sort(), ['conflict', 'ok'])
  const buyer = race[0] === 'ok' ? editor : owner
  for (const fresh of [false, true]) {
    const waiting = await w.discovery.preview(buyer, a, 1, { ...request, fresh })
    assert.equal(waiting.blocked, 'pending')
    assert.deepEqual([waiting.purchased, waiting.reused, waiting.maximumCents], [0, 0, 0])
  }
  const mixed = { ...request, keys }
  const rest = await w.discovery.preview(buyer, a, 1, mixed)
  assert.deepEqual([rest.purchased, rest.reused, rest.blocked], [1, 0, null])
  assert.deepEqual(rest.metrics, { missing: 1, outdated: 0, current: 0 })
  const quote = await w.discovery.quote(buyer, a, 1, mixed, rest.previewId)
  await w.confirm(buyer, a, 1, quote)
  await w.drain()
  assert.equal(w.posts(), 2)
  const refresh = await w.discovery.quote(buyer, a, 1, { ...request, fresh: true })
  assert.equal(refresh.metrics?.current, 2)
  assert.equal((await w.confirm(buyer, a, 1, refresh)).state, 'queued')
})

await test('hidden candidates occupy their places in offers, admission and dispatch', async () => {
  await using t = await setup()
  await using w = await world(t, { domainRows: 100 })
  const { owner, a } = t.fixture
  const run = await w.start()
  const related = { kind: 'related', modes: ['ideas'] }
  const competitor = { kind: 'competitor', domain: 'other.example' }
  const first = await w.discovery.quote(owner, a, 1, related)
  const second = await w.discovery.quote(owner, a, 1, competitor)
  await w.confirm(owner, a, 1, first)
  await t.admin.query(
    `INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,sources,provenance,created_at,hidden)
     SELECT $1,$2,'extra '||i,'Extra '||i,2,ARRAY['autocomplete'],'[]',$3,true
     FROM generate_series(1,$4-(SELECT count(*)::int FROM data.discovery_candidate WHERE run_id=$1)) i`,
    [run.id, a, Date.now(), runLimits.candidates],
  )
  const other = { ...related, modes: ['suggestions'] }
  for (const wish of [other, { ...other, limit: 10 }, competitor])
    assert.equal(await code(() => w.discovery.preview(owner, a, 1, wish)), 'limit_reached')
  assert.equal(await code(() => w.confirm(owner, a, 1, second)), 'conflict')
  await w.drain()
  assert.equal(w.posts(), 0)
})

await test('research creation and extension explain rejected seeds without repeating them', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  const create = (seed: string) =>
    w.discovery.create(owner, a, { market: 'DE', language: 'de', seeds: [seed], groups: ['base'] })
  const run = await create('Fahrrad')
  assert.deepEqual(run.seeds, ['Fahrrad'])
  for (const [seed, issue] of [
    ['%', 'seed_empty'],
    ['2024', 'seed_numeric'],
    ['https://example.org', 'seed_url'],
    ['x'.repeat(81), 'seed_length'],
    ['rot '.repeat(11), 'seed_words'],
  ] as const) {
    const error = { code: 'invalid_request', details: { fields: [{ path: 'seeds', issue }] } }
    await assert.rejects(create(seed), error)
    await assert.rejects(w.discovery.extend(owner, a, run.number, { seeds: [seed] }), error)
  }
  const extended = await w.discovery.extend(owner, a, run.number, { seeds: ['Fahrradkette'] })
  assert.ok(extended.seeds.includes('Fahrradkette'))
})
