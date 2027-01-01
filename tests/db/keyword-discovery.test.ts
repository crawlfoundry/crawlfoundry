// Keyword discovery on a real RLS database: free sources with the shared
// autocomplete cache, purchases with consent, registered limits, the worker
// lease with durable send intents, retention and the boundaries between
// workspaces and organizations.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { changeAccount, importKeywords, personalAccount, trashService } from '@crawlfoundry/core'
import { getSettings, updateSettings } from '@crawlfoundry/core'
import { keywordDiscovery as store } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { pageCandidates } from './keyword-discovery-page.ts'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { code, denied, fanout, overview, world } from './keyword-discovery-fixture.ts'
import {
  buyMetricsOnce,
  raceForBudget,
  requireWallet,
  recoverSupplierLease,
  recoverAiLease,
  cancelDuringRun,
} from './keyword-discovery-orders.ts'

await test('replaying discovery changes only the check time and preserves lease renewal', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, c, owner, other } = t.fixture
  const { id } = await w.discovery.create(owner, a, {
    seeds: ['Kaffeemaschine'],
    market: 'DE',
    language: 'de',
    groups: ['base'],
  })
  const at = Date.now() + 1000
  const key = 'ruhe'
  const topic = 'abcdef0123456789'
  const item = { key, saved: true, position: null, url: null, origin: null, topic, terms: [key] }
  const topics = [
    { id: topic, rank: 1, name: 'Ruhe' },
    { id: '0123456789abcdef', rank: 2, name: 'Alt' },
  ]
  const write = (now: number, volume: number, stamp: number) =>
    moduleCommand('keywords', t.app, owner, a, async (tx) => {
      const sources = volume === 10 ? ['seed', 'saved'] : ['saved', 'seed', 'questions']
      const candidates = await store.upsertCandidates(
        tx,
        a,
        id,
        [
          {
            key,
            phrase: key,
            words: 1,
            question: null,
            sources,
            provenance: sources.map((source) => ({ source })),
          },
        ],
        now,
        5000,
      )
      const measured = await store.upsertMetrics(tx, a, 'DE', 'de', [
        {
          key,
          phrase: key,
          volume,
          difficulty: null,
          competition: null,
          cpc: null,
          intent: null,
          trend: [],
          measuredAt: at,
        },
      ])
      await store.updateRun(tx, a, id, { seeds: ['Ruhe'], sources: { seed: {} } }, now)
      await store.updateRun(tx, a, id, {}, now)
      await store.labelRun(tx, a, id, { note: 'Ruhe', name: null, pinned: true })
      const stored = await store.storeEnrichment(tx, a, id, stamp, [item], topics)
      return { ...candidates, measured, stored }
    })
  const versions = async () =>
    (
      await t.admin.query(
        `SELECT r.xmin::text AS run,c.xmin::text AS candidate,m.xmin::text AS metric,
         t.xmin::text AS topic,r.enriched_at::text AS stamp
       FROM data.discovery_run r JOIN data.discovery_candidate c ON c.run_id=r.id
       JOIN data.discovery_metric m ON m.workspace_id=r.workspace_id AND m.key=c.key
       JOIN data.discovery_topic t ON t.run_id=r.id AND t.id=c.topic
       WHERE r.id=$1 AND c.key=$2`,
        [id, key],
      )
    ).rows[0] as Record<string, string>
  assert.deepEqual(await write(at, 10, at), { inserted: 1, changed: true, measured: true, stored: true })
  const first = await versions()
  assert.equal(first.stamp, String(at))
  assert.deepEqual(await write(at + 1, 10, at), {
    inserted: 0,
    changed: false,
    measured: false,
    stored: false,
  })
  assert.deepEqual(await versions(), first)
  await write(at + 2, 10, at + 2)
  const checked = await versions()
  assert.deepEqual(checked, { ...first, run: checked.run, stamp: String(at + 2) })
  await assert.rejects(
    moduleCommand('keywords', t.app, other, c, (tx) => store.storeEnrichment(tx, a, id, at + 3, [], [])),
  )
  assert.deepEqual(await versions(), checked)
  topics.pop()
  topics[0]!.name = 'Neu'
  item.saved = false
  assert.deepEqual(await write(at + 4, 11, at + 4), {
    inserted: 0,
    changed: true,
    measured: true,
    stored: true,
  })
  const changed = await versions()
  for (const column of ['candidate', 'metric', 'topic']) assert.notEqual(changed[column], first[column])
  assert.deepEqual(
    (await t.admin.query('SELECT name FROM data.discovery_topic WHERE run_id=$1', [id])).rows,
    [{ name: 'Neu' }],
  )
  const lease = randomUUID()
  const task = await w.worker.process((tx) => store.claim(tx, lease, null))
  assert.ok(task && task !== 'skipped')
  const before = await t.admin.query<{ lease_until: string }>(
    'UPDATE data.discovery_task SET lease_until=lease_until-30000 WHERE id=$1 RETURNING lease_until',
    [task.id],
  )
  assert.equal(await w.worker.process((tx) => store.beat(tx, task.id, lease, {}, task.found)), true)
  const after = await t.admin.query<{ lease_until: string }>(
    'SELECT lease_until FROM data.discovery_task WHERE id=$1',
    [task.id],
  )
  assert.ok(Number(after.rows[0]?.lease_until) > Number(before.rows[0]?.lease_until))
})

await test('free sources collect in the worker and share the autocomplete cache', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, c, owner, other } = t.fixture
  await importKeywords(t.app, owner, a, {
    entries: [{ phrase: 'Kaffeemaschine test', topic: null }],
    tracked: false,
    maximumCents: 0,
    source: 'manual',
    list: null,
    market: 'DE',
    language: 'de',
    engine: 'google',
    device: 'desktop',
    location: null,
  })
  // A stored result page with "people also ask" and related searches.
  const [term] = (
    await t.admin.query(
      `SELECT id FROM data.keyword WHERE workspace_id=$1 AND phrase='Kaffeemaschine test'`,
      [a],
    )
  ).rows as { id: string }[]
  await t.admin.query(
    `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value,depth)
     VALUES($1,$2,'serp','manual',$3,$4::jsonb,1)`,
    [
      a,
      term?.id,
      Date.now() - 1000,
      JSON.stringify({
        depth: 1,
        results: [{ absolute: 1, organic: 1, url: 'https://example.org/', title: null }],
        questions: ['Welche Kaffeemaschine ist die beste?'],
        related: ['kaffeemaschine mit mahlwerk'],
      }),
    ],
  )
  const created = await w.discovery.create(owner, a, {
    seeds: ['Kaffeemaschine'],
    market: 'DE',
    language: 'de',
    groups: ['base', 'questions'],
  })
  assert.equal(created.number, 1)
  assert.equal(created.state, 'collecting')
  assert.equal(created.sources.find((s) => s.source === 'saved')?.found, 1)
  assert.equal(created.sources.find((s) => s.source === 'serp_related')?.found, 2)
  // The worker is woken in the same transaction that queued the task.
  const jobs = await t.admin.query(
    "SELECT data->>'workspaceId' AS site FROM pgboss.job WHERE name='keyword-discovery-v1'",
  )
  assert.deepEqual(jobs.rows, [{ site: a }])
  await w.drain()
  const lookups = w.google.length
  assert.ok(lookups > 5)
  const ready = await w.discovery.get(owner, a, 1)
  assert.equal(ready.state, 'ready')
  assert.equal(ready.sources.find((s) => s.source === 'autocomplete')?.state, 'done')
  const page = await w.discovery.candidates(owner, a, 1, { sort: 'phrase', pageSize: 200 })
  const test1 = page.rows.find((r) => r.phrase === 'Kaffeemaschine test')
  assert.deepEqual(test1?.sources.sort(), ['autocomplete', 'saved'])
  assert.equal(test1?.saved, true)
  assert.deepEqual(page.rows.find((r) => r.phrase === 'kaffeemaschine mit mahlwerk')?.sources, [
    'serp_related',
  ])
  assert.equal(
    page.rows.some((r) => r.phrase.includes('spam.example')),
    false,
  )
  assert.equal(page.counts.tabs.all, page.total)
  // The phrase begins with a text or equals it. Both fold like the key.
  const begins = await w.discovery.candidates(owner, a, 1, { starts: 'Kaffeemaschine mit' })
  assert.ok(begins.total > 0 && begins.total < page.total)
  assert.ok(begins.rows.every((r) => r.key.startsWith('kaffeemaschine mit')))
  const exactly = await w.discovery.candidates(owner, a, 1, { exact: 'KAFFEEMASCHINE  Test' })
  assert.deepEqual(
    exactly.rows.map((r) => r.phrase),
    ['Kaffeemaschine test'],
  )
  const { revision, tracking: before } = await getSettings(t.app, owner, a)
  const excludeTerms = [...Array<string>(99).fill('nichtvorhanden'), 'Tést']
  const tracking = { ...before, excludeTerms }
  const saved = await updateSettings(t.app, owner, a, { revision, tracking })
  const exact = 'Kaffeemaschine test'
  assert.equal((await w.discovery.candidates(owner, a, 1, { exact })).total, 1)
  assert.ok(
    (await w.discovery.candidates(owner, a, 1, { pageSize: 200 })).rows.some((r) => r.phrase === exact),
  )
  assert.equal((await w.discovery.candidates(owner, a, 1, { exact, exclude: [] })).total, 1)
  await updateSettings(t.app, owner, a, { revision, tracking: { ...saved.tracking, excludeTerms: [] } })
  // Paging in the database: two pages are the first page of double size.
  const first = await w.discovery.candidates(owner, a, 1, { sort: 'phrase', pageSize: 5 })
  const second = await w.discovery.candidates(owner, a, 1, { sort: 'phrase', pageSize: 5, page: 2 })
  const both = await w.discovery.candidates(owner, a, 1, { sort: 'phrase', pageSize: 10 })
  assert.deepEqual(
    [...first.rows, ...second.rows].map((r) => r.key),
    both.rows.map((r) => r.key),
  )
  assert.ok(page.terms.some((x) => x.term === 'kaffeemaschine' || x.count >= 2))

  // The cache is installation-wide and holds no tenant reference.
  await w.discovery.create(other, c, {
    seeds: ['Kaffeemaschine'],
    market: 'DE',
    language: 'de',
    groups: ['base', 'questions'],
  })
  await w.drain()
  assert.equal(w.google.length, lookups)
  assert.deepEqual(
    (
      await t.admin.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='app' AND table_name='autocomplete_cache' ORDER BY 1`,
      )
    ).rows.map((r: { column_name: string }) => r.column_name),
    ['fetched_at', 'key', 'suggestions'],
  )
})

await test('discovery stays inside its workspace and organization', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, b, c, owner, editor, reader, other } = t.fixture
  const created = await w.start()
  await w.start(c, other)
  await denied('other → read run a/1', () => w.discovery.get(other, a, 1))
  await denied('other → extend run a/1', () => w.discovery.extend(other, a, 1, { seeds: ['tee'] }))
  await denied('other → candidates a/1', () => w.discovery.candidates(other, a, 1, {}))
  await denied('editor (customer a) → read b', () => w.discovery.list(editor, b))
  await denied('reader → create on a', () =>
    w.discovery.create(reader, a, { seeds: ['tee'], market: 'DE', language: 'de' }),
  )
  await denied('reader → quote on a', () => w.discovery.quote(reader, a, 1, { kind: 'metrics' }))
  await denied('reader → delete run a/1', () => w.discovery.remove(reader, a, 1))
  await denied('other → delete run a/1', () => w.discovery.remove(other, a, 1))
  await denied('other → budget of a', () => w.discovery.budget(other, a))
  await denied('other → question sources of a', () => w.discovery.questionSources(other, a))
  await denied('missing visibility access', () => w.discovery.questionSources(owner, a, other))
  assert.deepEqual(await w.discovery.questionSources(owner, a), {
    googleQuestions: false,
    aiMarkets: [],
  })
  assert.equal((await w.discovery.get(reader, a, 1)).number, 1)
  // Readers page through stored enrichment without write access.
  assert.ok((await w.discovery.candidates(reader, a, 1, {})).total > 0)
  assert.notEqual((await w.discovery.get(other, c, 1)).id, created.id)
  // Without a bound workspace or lease neither role sees or writes anything.
  await t.app.entry(async (tx) => {
    assert.equal((await tx.execute(sql`SELECT FROM data.discovery_candidate`)).rows.length, 0)
    assert.equal((await tx.execute(sql`SELECT FROM data.discovery_task`)).rows.length, 0)
  })
  await w.worker.process(async (tx) => {
    assert.equal((await tx.execute(sql`SELECT FROM data.discovery_candidate`)).rows.length, 0)
    assert.equal((await tx.execute(sql`SELECT FROM data.discovery_task`)).rows.length, 0)
  })
  await assert.rejects(
    t.app.entry((tx) =>
      tx.execute(sql`INSERT INTO data.discovery_fanout(order_id,run_id,workspace_id,prompt,seed,provider,model,state,queries,language,created_at)
        VALUES(gen_random_uuid(),${created.id},${a},'p','s','openai','m','ok','[]','de',1)`),
    ),
  )
  // The application role never changes tasks directly.
  await assert.rejects(
    t.app.write(owner, (tx) => tx.execute(sql`UPDATE data.discovery_task SET state='completed'`)),
  )
  // A run with open work stays, a finished one moves to the trash with everything in it.
  const q = await w.discovery.quote(owner, a, 1, { kind: 'metrics' })
  await w.confirm(owner, a, 1, q)
  assert.equal(await code(() => w.discovery.remove(owner, a, 1)), 'conflict')
  await w.drain()
  const removed = await w.discovery.remove(owner, a, 1)
  assert.equal(removed.deleted, true)
  assert.match(String(removed.trash), /^[0-9a-f-]{36}$/)
  assert.equal(await code(() => w.discovery.get(owner, a, 1)), 'not_found')
  assert.equal(await code(() => w.discovery.remove(owner, a, 1)), 'not_found')
  assert.equal((await w.discovery.list(owner, a)).total, 0)
  const trash = trashService(t.app)
  const [entry] = (await trash.list(owner, a, { kinds: ['research.run'] })).items
  await trash.restore(owner, a, { ids: [entry!.id] })
  assert.ok((await w.discovery.candidates(owner, a, 1, {})).total > 0)
})

await test('metrics are bought once with consent and one confirmation key', buyMetricsOnce)
await test('registered limits admit purchases and two confirmations race for the rest', raceForBudget)
await test('cloud and Connect installations cannot buy discovery until it has a wallet', requireWallet)
await test('a lost lease after a supplier request never sends it again', recoverSupplierLease)
await test('a lost lease after an AI request never sends it again', recoverAiLease)

await test('fanout keeps observed and stated searches apart and treats answers as data', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, reader, owner } = t.fixture
  await w.start()
  const offered = (await w.discovery.models(reader, a)).models
  // One ChatGPT and one Gemini standard model over OpenRouter. The direct
  // OpenAI entry and other allowed models are not offered.
  assert.deepEqual(
    offered.map((m) => [m.label, m.provider, m.model, m.exposesQueries, m.queryOrigin]),
    [
      ['ChatGPT', 'openrouter', 'openai/gpt-6-luna', true, 'observed'],
      ['Gemini', 'openrouter', 'google/gemini-3.8-flash', false, 'stated'],
    ],
  )
  assert.equal(
    await code(() =>
      w.discovery.quote(owner, a, 1, {
        ...fanout,
        models: [{ provider: 'openai', model: 'gpt-6-luna' }],
      }),
    ),
    'invalid_request',
  )
  assert.equal(JSON.stringify(offered).includes('sk-'), false)
  await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, fanout))
  await w.drain()
  assert.equal(w.ai.length, 1)
  assert.match(w.ai[0]?.url ?? '', /openrouter\.ai/)
  assert.equal(w.ai[0]?.body?.includes('sk-or-test'), false)
  const matrix = await w.discovery.fanout(owner, a, 1)
  assert.equal(matrix.cells[0]?.state, 'ok')
  assert.ok(matrix.queries.some((q) => q.query === 'kaffeemaschine vergleich 2026'))
  await w.confirm(
    owner,
    a,
    1,
    await w.discovery.quote(owner, a, 1, {
      kind: 'fanout',
      models: [{ provider: 'openrouter', model: 'google/gemini-3.8-flash' }],
      scope: 'compact',
    }),
  )
  await w.drain()
  assert.equal(w.ai.length, 2)
  assert.match(w.ai[1]?.url ?? '', /openrouter\.ai\/api\/v1\/chat\/completions$/)
  const both = await w.discovery.fanout(owner, a, 1)
  assert.deepEqual(both.cells.map((cell) => cell.state).sort(), ['ok', 'stated'])
  const twice = both.queries.filter((q) => q.query === 'kaffeemaschine vergleich 2026')
  assert.deepEqual(twice.map((q) => q.origin).sort(), ['observed', 'stated'])
  const fanned = await w.discovery.candidates(owner, a, 1, { tab: 'fanout' })
  // The AI quick filter holds searches a model ran and searches it only named.
  assert.ok(fanned.rows.every((r) => r.sources.some((s) => s === 'fanout' || s === 'fanout_stated')))
  assert.ok(fanned.rows.some((r) => !r.sources.includes('fanout')))
  assert.equal(fanned.total, fanned.counts.tabs.fanout)
  const stated = await w.discovery.candidates(owner, a, 1, { sources: ['fanout_stated'] })
  assert.deepEqual(stated.rows.find((r) => r.phrase === 'kaffeemaschine entkalken')?.sources, [
    'fanout_stated',
  ])
  assert.ok(
    fanned.rows.some((r) =>
      r.provenance.some((p) => p.provider === 'openrouter' && p.model === 'openai/gpt-6-luna'),
    ),
  )
  assert.equal(
    (await t.admin.query(`SELECT FROM data.discovery_candidate WHERE phrase ILIKE '%evil.example%'`))
      .rowCount,
    0,
  )
  const shared = () => w.discovery.candidates(owner, a, 1, { tab: 'fanout', multipleModels: true })
  assert.equal((await shared()).total, 0)
  await t.admin.query(
    "UPDATE data.discovery_fanout SET state='ok' WHERE workspace_id=$1 AND state='stated'",
    [a],
  )
  const common = (await shared()).rows.find((row) => row.phrase === 'kaffeemaschine vergleich 2026')
  assert.equal(common?.sharedSearch?.models, 2)
  assert.ok(common?.sharedSearch?.prompt)
  // The stated part costs 0.0003 USD × 0.92: the order rounds once to 1 ct.
  const orders = (await w.discovery.orders(owner, a, 1)).orders
  assert.ok(orders.every((o) => o.state === 'completed' && o.heldCents === 0))
})

await test('topics, saving, export and live suggestions', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, owner, other } = t.fixture
  await w.start()
  await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, { kind: 'metrics' }))
  await w.drain()
  const topics = await w.discovery.topics(owner, a, 1)
  assert.ok(topics.topics.every((topic) => topic.opportunity.status && topic.opportunity.next))
  const measuredRows = (await w.discovery.candidates(owner, a, 1, { pageSize: 200 })).rows.filter(
    (r) => r.metrics && !r.saved,
  )
  const saveKeys = measuredRows.slice(0, 3).map((r) => r.key)
  const stored = await w.discovery.save(owner, a, 1, {
    keys: saveKeys,
    list: 'Discovery',
    tracked: false,
  })
  assert.equal(stored.added + stored.existing, saveKeys.length)
  assert.equal(stored.reason, null)
  assert.ok(stored.measured >= 2)
  // Saved state shows at once: saving marks the run for a refresh.
  const after = await w.discovery.candidates(owner, a, 1, { pageSize: 200 })
  assert.ok(saveKeys.every((key) => after.rows.find((r) => r.key === key)?.saved))
  const copied = await t.admin.query(
    `SELECT r.source,r.value->>'volume' AS volume FROM data.keyword_reading r JOIN data.keyword k
       ON k.id=r.keyword_id AND k.workspace_id=r.workspace_id
     WHERE r.workspace_id=$1 AND r.kind='metrics' AND k.phrase=$2`,
    [a, measuredRows[0]?.phrase],
  )
  assert.deepEqual(copied.rows, [{ source: 'file', volume: String(measuredRows[0]?.metrics?.volume) }])
  const resaved = await w.discovery.save(owner, a, 1, {
    keys: [measuredRows[0]!.key],
    list: null,
    tracked: false,
  })
  assert.deepEqual([resaved.added, resaved.existing], [0, 1])
  // Every match of a filter without the rows somebody unticked: saved and exported alike.
  const filter = { tab: 'volume' as const, onlyNew: true }
  const matches = await w.discovery.candidates(owner, a, 1, { ...filter, pageSize: 200 })
  assert.ok(matches.total > 1 && matches.total === matches.rows.length)
  const [skipped, ...wanted] = matches.rows.map((r) => r.key)
  const chosen = { ...filter, except: [skipped!] }
  assert.equal((await w.discovery.candidates(owner, a, 1, chosen)).total, wanted.length)
  const file = await w.discovery.exportCsv(owner, a, 1, chosen)
  for (const { key, phrase } of matches.rows)
    assert.equal(file.includes(phrase), key !== skipped, phrase)
  const every = await w.discovery.save(owner, a, 1, { filter: chosen, list: null, tracked: false })
  assert.equal(every.added, wanted.length)
  assert.deepEqual(
    (await w.discovery.candidates(owner, a, 1, { ...filter, pageSize: 200 })).rows.map((r) => r.key),
    [skipped],
  )
  // French and Spanish runs explain why nothing was saved.
  const french = await w.discovery.create(owner, a, {
    seeds: ['cafetière'],
    market: 'FR',
    language: 'fr',
    groups: ['base'],
  })
  await w.drain()
  const frenchRows = (await w.discovery.candidates(owner, a, french.number, {})).rows
  assert.deepEqual(
    await w.discovery.save(owner, a, french.number, {
      keys: [frenchRows[0]!.key],
      list: null,
      tracked: false,
    }),
    { added: 0, existing: 0, skipped: 1, reason: 'language_unsupported', measured: 0 },
  )
  await denied('other → save into a', () =>
    w.discovery.save(other, a, 1, { keys: saveKeys, list: null, tracked: false }),
  )
  const csv = await w.discovery.exportCsv(owner, a, 1, {})
  assert.ok(csv.startsWith('keyword,volume,'))
  await denied('other → export a', () => w.discovery.exportCsv(other, a, 1, {}))
  // Two characters never reach the source.
  await assert.rejects(w.discovery.live(owner, a, { phrase: 'es', market: 'DE', language: 'de' }))
  const first = await w.discovery.live(owner, a, { phrase: 'espresso', market: 'DE', language: 'de' })
  assert.equal(first.cached, false)
  assert.equal(
    (await w.discovery.live(owner, a, { phrase: 'Espresso', market: 'DE', language: 'de' })).cached,
    true,
  )
  const outcomes = []
  for (let i = 0; i < 31; i++)
    outcomes.push(
      await code(() =>
        w.discovery.live(owner, a, { phrase: 'tee ' + String(i), market: 'DE', language: 'de' }),
      ),
    )
  assert.ok(outcomes.includes('rate_limited'))
})

await test('switching off before dispatch keeps research local and blocks live lookups', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  const query = { phrase: 'Garten', market: 'DE', language: 'de' }
  const run = await w.discovery.create(owner, a, {
    seeds: [query.phrase],
    market: 'DE',
    language: 'de',
    groups: ['base'],
  })
  await t.admin.query('UPDATE app.autocomplete_pace SET enabled=false')
  await w.drain()
  const finished = await w.discovery.get(owner, a, run.number)
  assert.equal(finished.sources.find((s) => s.source === 'autocomplete')?.issue, 'not_configured')
  await assert.rejects(w.discovery.live(owner, a, query), { code: 'not_configured' })
  const local = await w.start()
  assert.equal(local.sources.find((s) => s.source === 'autocomplete')?.issue, 'not_configured')
  assert.deepEqual(w.google, [])
  assert.equal(w.posts(), 0)
  await t.admin.query('UPDATE app.autocomplete_pace SET enabled=true')
  assert.equal((await w.discovery.live(owner, a, query)).cached, false)
  assert.deepEqual(w.google, ['Garten'])
})

await test('detail, question filter, competitor price, receipt and purchase preference', async () => {
  await using t = await setup()
  await using w = await world(t, { domainRows: 1000 })
  const { a, owner, reader, other } = t.fixture
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, { kind: 'metrics' })
  await w.confirm(owner, a, 1, quote)
  await w.drain()
  // Question words filter in SQL.
  const all = await w.discovery.candidates(owner, a, 1, { pageSize: 200 })
  const word = all.questions[0]?.word
  if (word) {
    const asked = await w.discovery.candidates(owner, a, 1, { questions: [word], pageSize: 200 })
    assert.ok(asked.total > 0 && asked.rows.every((r) => r.question === word))
  }
  // A saved keyword with stored rankings gives the history, oldest first.
  const measured = all.rows.find((r) => r.metrics && !r.saved)!
  await w.discovery.save(owner, a, 1, { keys: [measured.key], list: null, tracked: false })
  const keyword = await t.admin.query<{ id: string }>(
    'SELECT id FROM data.keyword WHERE workspace_id=$1 AND phrase=$2',
    [a, measured.phrase],
  )
  const id = keyword.rows[0]!.id
  for (const [at, position] of [
    [Date.now() - 2 * 86400000, 9],
    [Date.now() - 86400000, 7],
  ] as const)
    await t.admin.query(
      `INSERT INTO data.keyword_position(workspace_id,keyword_id,profile,observed_at,source,depth,position,absolute,archived_at)
       VALUES($1,$2,'',$3,'manual',100,$4,$4,$3)`,
      [a, id, at, position],
    )
  const detail = await w.discovery.detail(owner, a, 1, { key: measured.key })
  assert.equal(detail.candidate.key, measured.key)
  assert.deepEqual(
    detail.history.map((p) => [p.position, p.source]),
    [
      [9, 'ranking'],
      [7, 'ranking'],
    ],
  )
  assert.ok(detail.related.every((r) => r.key !== measured.key && r.question === null))
  assert.ok(detail.questions.every((r) => r.question !== null))
  const seeded = await w.discovery.detail(owner, a, 1, { key: 'kaffee' }).catch(() => null)
  if (seeded) assert.ok([...seeded.related, ...seeded.questions].some((r) => r.via === 'seed'))
  assert.equal(await code(() => w.discovery.detail(owner, a, 1, { key: 'nicht da' })), 'not_found')
  await denied('other → detail a', () => w.discovery.detail(other, a, 1, { key: measured.key }))
  // The competitor price needs no domain and creates no offer.
  const before = await t.admin.query('SELECT count(*)::int AS n FROM data.discovery_task')
  const price = await w.discovery.price(owner, a, 1, { kind: 'competitor' })
  assert.ok(price.maximumCents > 0)
  assert.equal(price.lines.length > 0, true)
  assert.deepEqual(
    (await t.admin.query('SELECT count(*)::int AS n FROM data.discovery_task')).rows,
    before.rows,
  )
  await denied('other → price a', () => w.discovery.price(other, a, 1, { kind: 'competitor' }))
  // The receipt names the area and the quoted items, never the supplier or what it charges us.
  const receipt = await w.discovery.receipt(owner, a, 1, quote.id)
  assert.equal(receipt.area, 'keyword_data')
  assert.deepEqual(
    receipt.items,
    quote.lines.map(({ id, quantity }) => ({ id, quantity })),
  )
  assert.equal(receipt.chargedCents, (await w.discovery.orders(owner, a, 1)).orders[0]?.chargedCents)
  assert.ok(!JSON.stringify(receipt).toLowerCase().includes('dataforseo'))
  assert.equal(await code(() => w.discovery.receipt(owner, a, 1, randomUUID())), 'not_found')
  await denied('other → receipt a', () => w.discovery.receipt(other, a, 1, quote.id))
  // Whoever only reads the website learns nothing about its purchases.
  await denied('reader → receipt a', () => w.discovery.receipt(reader, a, 1, quote.id))
  assert.deepEqual((await w.discovery.orders(reader, a, 1)).orders, [])
  // The purchase preference belongs to the person, default quiet up to 10 cents.
  assert.deepEqual((await personalAccount(t.app, owner, false)).purchases, {
    quiet: true,
    limitCents: 10,
  })
  const changed = await changeAccount(
    t.app,
    owner,
    { action: 'purchases', purchases: { quiet: false, limitCents: 25 } },
    false,
    {
      hashPassword: () => Promise.reject(new Error('unused')),
      verifyPassword: () => Promise.reject(new Error('unused')),
    },
  )
  assert.ok(
    changed.ok && changed.account.purchases.limitCents === 25 && !changed.account.purchases.quiet,
  )
  assert.deepEqual((await personalAccount(t.app, reader, false)).purchases, {
    quiet: true,
    limitCents: 10,
  })
  await assert.rejects(
    changeAccount(
      t.app,
      owner,
      { action: 'purchases', purchases: { quiet: true, limitCents: 1001 } },
      false,
      {
        hashPassword: () => Promise.reject(new Error('unused')),
        verifyPassword: () => Promise.reject(new Error('unused')),
      },
    ),
  )
})

await test('retention: expired quotes go, a site keeps 100 runs, quotes are rate limited', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, owner } = t.fixture
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, { kind: 'metrics' })
  await t.admin.query('UPDATE data.discovery_task SET expires_at=$2 WHERE id=$1', [
    quote.id,
    Date.now() - 2 * 3600000,
  ])
  // Two hours after expiry the quote expires and is deleted in one pass.
  assert.deepEqual(await w.runner.sweep(), { expired: 1, removed: 1, released: 0 })
  assert.equal(
    (await t.admin.query('SELECT FROM data.discovery_task WHERE id=$1', [quote.id])).rowCount,
    0,
  )
  const outcomes = []
  for (let i = 0; i < 21; i++)
    outcomes.push(await code(() => w.discovery.quote(owner, a, 1, { kind: 'metrics' })))
  assert.ok(outcomes.includes('rate_limited'))
  // The website is full: run 1 is finished, run 2 still collects, 3 to 100 are finished.
  const start = (seed: string) =>
    w.discovery.create(owner, a, { seeds: [seed], market: 'DE', language: 'de', groups: ['base'] })
  assert.equal((await start('tee')).number, 2)
  await t.admin.query(
    `INSERT INTO data.discovery_run SELECT (jsonb_populate_record(r,
       jsonb_build_object('id',gen_random_uuid(),'number',n,'created_at',r.created_at+n,
       'updated_at',r.updated_at+n))).*
     FROM data.discovery_run r CROSS JOIN generate_series(3,100) n WHERE r.workspace_id=$1 AND r.number=1`,
    [a],
  )
  await w.discovery.update(owner, a, 4, { name: 'Sortiment', pinned: true })
  const numbers = async () => {
    const { total, runs } = await w.discovery.list(owner, a)
    return { total, kept: runs.map((r) => r.number) }
  }
  // The oldest run goes unless it is pinned or has open work, then one more stays until the
  // work is done. Pinned runs come first.
  for (const seed of ['tee eins', 'tee zwei', 'tee drei']) await start(seed)
  let { total, kept } = await numbers()
  assert.equal(total, 101)
  assert.deepEqual([kept[0], kept[1], kept.at(-1)], [4, 103, 5])
  assert.deepEqual(
    [1, 3, 5].map((n) => kept.includes(n)),
    [false, false, true],
  )
  await w.drain()
  await start('tee vier')
  ;({ total, kept } = await numbers())
  assert.deepEqual(
    [total, kept.includes(4), kept.includes(5), kept.includes(6)],
    [100, true, false, true],
  )
})

await test('a page of 5,000 candidates is filtered, sorted and paged in the database', pageCandidates)

await test('free Search Console, selected expansions, purchase origin and competitors', async () => {
  await using t = await setup()
  const related: string[] = []
  await using w = await world(t, {
    dataforseo: (request, reply) => {
      const [task] = JSON.parse(request.body ?? '[]') as { keyword?: string }[]
      if (!task?.keyword) return Promise.resolve(reply())
      related.push(task.keyword)
      return Promise.resolve(overview(request, [task.keyword + ' preis', task.keyword + ' kaufen']))
    },
  })
  const { a, b, owner, other } = t.fixture
  const [site] = (
    await t.admin.query('SELECT domain,organization_id,customer_id FROM app.workspace WHERE id=$1', [a])
  ).rows as { domain: string; organization_id: string; customer_id: string }[]
  // The Search Console report as the connection stores it: no stored query rows.
  const snapshot = {
    current: { period: { from: '2026-11-15', to: '2026-12-14' } },
    groups: {
      query: [
        { name: 'kaffeemaschine test', clicks: 12, impressions: 400, position: 4.2, previous: null },
        {
          name: 'beste kaffeemaschinen 2026',
          clicks: 3,
          impressions: 900,
          position: 11.7,
          previous: null,
        },
        { name: 'kaffee mahlen', clicks: 1, impressions: 50, position: 9, previous: null },
        { name: 'teekanne', clicks: 0, impressions: 30, position: 25, previous: null },
      ],
    },
    queryPages: [
      {
        name: 'kaffeemaschine test',
        page: 'https://' + site!.domain + '/test',
        clicks: 10,
        impressions: 300,
      },
      {
        name: 'kaffeemaschine test',
        page: 'https://' + site!.domain + '/',
        clicks: 2,
        impressions: 100,
      },
    ],
  }
  await t.admin.query(
    `INSERT INTO data.measurement_source(workspace_id,organization_id,customer_id,feature,id,epoch,
      provider,target,label,sealed,fingerprint,created_at,fetched_at,snapshot)
     VALUES($1,$2,$3,'googleSearch',$4,$5,'gsc','sc-domain:x','Search Console',repeat('x',48),repeat('a',64),1,$6,$7)`,
    [
      a,
      site!.organization_id,
      site!.customer_id,
      randomUUID(),
      t.epoch,
      Date.now(),
      JSON.stringify(snapshot),
    ],
  )
  const starts = await w.discovery.starts(owner, a)
  assert.equal(starts.source, 'search_console')
  assert.equal(starts.queries, 4)
  assert.deepEqual(starts.period, { from: '2026-11-15', to: '2026-12-14' })
  assert.equal(starts.top[0]?.phrase, 'kaffeemaschine test')
  assert.equal(starts.top[0]?.page, 'https://' + site!.domain + '/test')
  assert.deepEqual(
    starts.near.map((q) => q.phrase),
    ['beste kaffeemaschinen 2026', 'kaffee mahlen'],
  )
  await denied('other → starts of a', () => w.discovery.starts(other, a))
  assert.equal((await w.discovery.starts(owner, b)).source, 'none')

  // A page title is never a raw candidate. Only its search-like parts come.
  const run = await w.discovery.create(owner, a, {
    seeds: ['Kaffeemaschine'],
    market: 'DE',
    language: 'de',
    groups: ['base'],
  })
  assert.deepEqual(
    run.sources.find((s) => s.source === 'search_console'),
    { source: 'search_console', state: 'done', found: 2, done: 1, total: 1, issue: null },
  )
  await w.drain()
  const gsc = await w.discovery.candidates(owner, a, run.number, { sources: ['search_console'] })
  assert.deepEqual(gsc.rows.map((r) => r.phrase).sort(), [
    'beste kaffeemaschinen 2026',
    'kaffeemaschine test',
  ])
  const tested = gsc.rows.find((r) => r.phrase === 'kaffeemaschine test')
  assert.deepEqual(
    tested?.provenance.find((p) => p.source === 'search_console'),
    {
      source: 'search_console',
      seed: 'Kaffeemaschine',
      clicks: 12,
      impressions: 400,
      position: 4.2,
      page: 'https://' + site!.domain + '/test',
    },
  )

  // Related keywords for two selected candidates: priced per keyword, named as origin.
  const keys = gsc.rows.map((r) => r.key)
  const quote = await w.discovery.quote(owner, a, run.number, {
    kind: 'related',
    modes: ['suggestions'],
    keys,
    limit: 10,
  })
  assert.deepEqual([...quote.subjects].sort(), gsc.rows.map((r) => r.phrase).sort())
  const single = await w.discovery.quote(owner, a, run.number, {
    kind: 'related',
    modes: ['suggestions'],
    keys: keys.slice(0, 1),
    limit: 10,
  })
  assert.ok(
    quote.maximumCents >= single.maximumCents * 2 - 1 && quote.maximumCents > single.maximumCents,
  )
  assert.equal(
    await code(() =>
      w.discovery.quote(owner, a, run.number, {
        kind: 'related',
        modes: ['suggestions'],
        keys: ['nope'],
      }),
    ),
    'not_found',
  )
  assert.equal(
    await code(() =>
      w.discovery.quote(owner, a, run.number, {
        kind: 'related',
        modes: ['suggestions'],
        keys,
        seeds: ['Kaffeemaschine'],
      }),
    ),
    'invalid_request',
  )
  const order = await w.confirm(owner, a, run.number, quote)
  await w.drain()
  assert.deepEqual(related.sort(), gsc.rows.map((r) => r.phrase).sort())
  const bought = await w.discovery.candidates(owner, a, run.number, { order: order.id as never })
  assert.ok(bought.total >= 4)
  const visible = await w.discovery.candidates(owner, a, run.number, { exclude: ['kaffeemaschine'] })
  assert.ok(visible.rows.some((row) => row.phrase === 'kaffeemaschine test preis'))
  assert.ok(
    bought.rows.every((r) =>
      r.provenance.some((p) => p.source === 'related' && p.order === order.id && keys.length && p.seed),
    ),
  )
  assert.ok(
    bought.rows.some((r) =>
      r.provenance.some(
        (p) => p.seed === 'kaffeemaschine test' && r.phrase === 'kaffeemaschine test preis',
      ),
    ),
  )
  const all = await w.discovery.candidates(owner, a, run.number, {})
  assert.deepEqual(all.counts.orders, [{ id: order.id, kind: 'related', count: bought.total }])
  assert.equal(all.counts.sources.related, bought.total)
  // The run list shows spending, purchase kinds and candidates per source, paged.
  const listed = await w.discovery.list(owner, a, { page: 1, pageSize: 1 })
  assert.deepEqual([listed.total, listed.page, listed.pageSize, listed.runs.length], [1, 1, 1, 1])
  const [entry] = listed.runs
  const paid = (await w.discovery.orders(owner, a, run.number)).orders.find((o) => o.id === order.id)
  assert.equal(entry?.spentCents, paid?.chargedCents)
  assert.ok((entry?.spentCents ?? 0) > 0)
  assert.deepEqual(entry?.purchases, ['related'])
  assert.deepEqual(
    entry?.sources.find((x) => x.source === 'search_console'),
    { source: 'search_console', found: 2 },
  )
  assert.equal(entry?.sources.find((x) => x.source === 'related')?.found, bought.total)
  assert.deepEqual((await w.discovery.list(owner, a, { page: 2, pageSize: 1 })).runs, [])
  assert.equal((await w.discovery.list(owner, a)).pageSize, 100)
  // withVolume counts measured rows with a volume. Related rows bring theirs.
  const summary = await w.discovery.get(owner, a, run.number)
  assert.ok(summary.withVolume >= 1 && summary.withVolume <= summary.measured)

  // Competitors from the Brain, fixed for rankings and found in stored results.
  await importKeywords(t.app, owner, a, {
    entries: [{ phrase: 'Kaffeemaschine kaufen', topic: null }],
    tracked: false,
    maximumCents: 0,
    source: 'manual',
    list: null,
    market: 'DE',
    language: 'de',
    engine: 'google',
    device: 'desktop',
    location: null,
  })
  const [kw] = (
    await t.admin.query(
      `SELECT id FROM data.keyword WHERE workspace_id=$1 AND phrase='Kaffeemaschine kaufen'`,
      [a],
    )
  ).rows as { id: string }[]
  const today = Math.floor(Date.now() / 86400000)
  await t.admin.query(
    `INSERT INTO data.rank_point(workspace_id,keyword_id,day,observed_at,source,device,market,language,location,depth,position,absolute,results)
     VALUES($1,$2,$3,$4,'manual','desktop','DE','de','',20,5,5,4)`,
    [a, kw!.id, today - 1, (today - 1) * 86400000],
  )
  for (const [host, organic] of [
    ['www.' + site!.domain, 5],
    ['www.rival.example', 2],
    ['instagram.com', 1],
    ['shop.rival.example', 9],
  ] as const)
    await t.admin.query(
      `INSERT INTO data.rank_hit(workspace_id,keyword_id,day,profile,absolute,organic,host,url)
       VALUES($1,$2,$3,'',$4,$4,$5,$6)`,
      [a, kw!.id, today - 1, organic, host, 'https://' + host + '/'],
    )
  await t.admin.query(
    `INSERT INTO data.competitor(workspace_id,host,label,state,sources,created_at,updated_at,confirmed_at)
     VALUES($1,'fixed.example','Fixed','confirmed','{tracking}',1,1,1)`,
    [a],
  )
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES($1,$2,'competitor','Rival',$3,repeat('b',64),1,1)`,
    [a, randomUUID(), JSON.stringify({ domain: 'rival.example', note: 'Main rival' })],
  )
  const rivals = await w.discovery.competitors(owner, a)
  assert.equal(rivals.domain, site!.domain)
  assert.deepEqual(
    rivals.competitors.map((c) => [c.domain, c.origins, c.keywords, c.shared, c.best]),
    [
      // A saved competitor analysis joins the shared pool and counts as fixed.
      ['rival.example', ['brain', 'ranking', 'results'], 1, 1, 2],
      ['fixed.example', ['ranking'], 0, 0, null],
      ['shop.rival.example', ['results'], 1, 1, 9],
    ],
  )
  await denied('other → competitors of a', () => w.discovery.competitors(other, a))
  assert.deepEqual((await w.discovery.competitors(owner, b)).competitors, [])

  const terms = Array.from({ length: 25 }, (_, i) => 'Kran ' + i)
  const region = { market: 'DE', language: 'de' } as const
  const queries = [
    ...terms.map((name) => ({ name, position: 4, impressions: 2000, clicks: 2, previous: null })),
    ...snapshot.groups.query,
  ]
  await t.admin.query(
    "UPDATE data.measurement_source SET snapshot=$2 WHERE workspace_id=$1 AND feature='googleSearch'",
    [a, JSON.stringify({ ...snapshot, groups: { query: queries } })],
  )
  await importKeywords(t.app, owner, a, {
    ...region,
    entries: [...terms, 'kaffee mahlen'].map((phrase) => ({ phrase, topic: null })),
    tracked: false,
    maximumCents: 0,
    source: 'manual',
    list: null,
    engine: 'google',
    device: 'desktop',
    location: null,
  })
  await t.admin.query(
    "UPDATE data.keyword SET tracked=true WHERE workspace_id=$1 AND normalized LIKE 'kran %'",
    [a],
  )
  const suggestions = await w.discovery.starts(owner, a, region)
  assert.deepEqual(
    suggestions.untracked?.map((r) => r.phrase),
    ['beste kaffeemaschinen 2026', 'kaffeemaschine test', 'kaffee mahlen'],
  )
  assert.equal((await w.discovery.starts(owner, a, { ...region, market: 'AT' })).untracked?.length, 25)
  await denied('other → untracked queries', () => w.discovery.starts(other, a, region))
})

// paid_cancel.sql: a person stops a paid task while its second request is out.
await test(
  'a cancellation mid-run charges the answered request and the worker stores nothing after it',
  cancelDuringRun,
)

await test('an empty folded key cannot block reuse of other stored metrics', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  const region = { market: 'DE', language: 'de' } as const
  await importKeywords(t.app, owner, a, {
    ...region,
    entries: ['???', 'Kette ölen'].map((phrase) => ({
      phrase,
      topic: null,
      metrics: {
        kind: 'metrics' as const,
        source: 'file' as const,
        costCents: 0 as const,
        observedAt: Date.now() - 1000,
        value: { volume: 500, difficulty: null, competition: null, cpc: null, intent: null, trend: [] },
      },
    })),
    source: 'csv',
    device: 'desktop',
    engine: 'google',
    location: null,
    list: null,
    tracked: false,
    maximumCents: 0,
  })
  const run = await w.discovery.create(owner, a, { ...region, seeds: ['Kette ölen'], groups: ['base'] })
  assert.ok(run.measured > 0)
  const result = await w.discovery.candidates(owner, a, run.number, { exact: 'Kette ölen' })
  assert.equal(result.rows[0]?.metrics?.volume, 500)
})
