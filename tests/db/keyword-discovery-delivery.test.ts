import { answerLab, runLabJob } from '@crawlfoundry/core/answer-lab'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { importKeywords } from '@crawlfoundry/core'
import { answerLab as labJobs, keywordDiscovery as store } from '@crawlfoundry/database'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { DomainSnapshot } from '@crawlfoundry/contracts/market-snapshots'
import { ImportKeywords } from '@crawlfoundry/contracts/keywords'
import { setup, type TestSystem } from '../setup.ts'
import { moduleCommand, moduleQuery } from '../../packages/core/src/modules.ts'
import { code, fanout, listing, type Live, overview, world } from './keyword-discovery-fixture.ts'

type Spelling = [phrase: string, volume: number | null]
type Item = { keyword: string; keyword_info: { search_volume: number | null } }
// One supplier answer with these spellings and volumes, in this order.
function delivery(request: ProviderRequest, spellings: Spelling[]) {
  const reply = JSON.parse(
    overview(
      request,
      spellings.map(([phrase]) => phrase),
    ),
  ) as { tasks: { result: { items: (Item | { keyword_data: Item })[] }[] }[] }
  reply.tasks[0]!.result[0]!.items.forEach((item, i) => {
    const row = 'keyword_data' in item ? item.keyword_data : item
    row.keyword_info.search_volume = spellings[i]![1]
  })
  return JSON.stringify(reply)
}
type Settled = { state: string; charged: number; held: number; cost: number; sends: string[] }
const settled = async (t: TestSystem, id: string) =>
  (
    await t.admin.query<Settled>(
      `SELECT t.state,t.charged_cents AS charged,t.held_cents AS held,u.cost_cents AS cost,
         (SELECT array_agg(s.state||':'||(s.receipt->>'hash' IS NOT NULL) ORDER BY s.step)
           FROM data.discovery_send s WHERE s.task_id=t.id) AS sends
       FROM data.discovery_task t LEFT JOIN app.provider_usage u ON u.id=t.id WHERE t.id=$1`,
      [id],
    )
  ).rows[0]
const paid = { charged: 2, held: 0, cost: 2, sends: ['answered:true'] }

await test('spellings with one key arrive as one candidate with the reading people search most', async () => {
  await using t = await setup()
  let answer: Spelling[][] = []
  await using w = await world(t, {
    domainRows: 1000,
    dataforseo: (request) => Promise.resolve(delivery(request, answer.shift()!)),
  })
  const { a, owner } = t.fixture
  await w.start()
  const buy = async (request: object, ...answers: Spelling[][]) => {
    answer = answers
    const order = await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, request))
    await w.drain()
    return settled(t, order.id)
  }
  const row = async (exact: string) => {
    const page = await w.discovery.candidates(owner, a, 1, { exact, pageSize: 10 })
    assert.equal(page.total, 1, exact)
    return [page.rows[0]?.phrase, page.rows[0]?.metrics?.volume]
  }
  // More rows than before, because a run never buys the same answer twice.
  let limit = 10
  const related = () => ({ kind: 'related', modes: ['suggestions'], limit: limit++ })
  const competitor = { kind: 'competitor', domain: 'other.example', limit: 10 }
  for (const [name, request] of [
    ['seo', related()],
    ['kauf', competitor],
    ['gap', { ...competitor, gapOnly: true }],
  ] as const) {
    const [weak, strong] = [name + '-tool', name + ' tool']
    assert.deepEqual(
      await buy(request, [
        [weak, 90],
        [strong, 1900],
        [strong + ' test', 10],
      ]),
      { state: 'completed', ...paid },
      name,
    )
    assert.deepEqual(await row(strong), [strong, 1900], name)
    assert.deepEqual(await row(strong + ' test'), [strong + ' test', 10], name)
  }
  // The order of the supplier decides nothing, and "no data" never wins.
  await buy(related(), [
    ['Crème Brûlée', 700],
    ['creme brulee', 20],
  ])
  assert.deepEqual(await row('creme brulee'), ['Crème Brûlée', 700])
  await buy(related(), [
    ['filter-kaffee', null],
    ['filter kaffee', 40],
  ])
  assert.deepEqual(await row('filter kaffee'), ['filter kaffee', 40])
  // Two parts share the order time. Each spelling wins in one delivery order.
  assert.deepEqual(
    await buy(
      { ...related(), modes: ['related', 'suggestions'] },
      [
        ['mahl werk', 500],
        ['hand-mühle', 5],
      ],
      [
        ['mahl-werk', 5],
        ['hand mühle', 500],
      ],
    ),
    { state: 'completed', ...paid, charged: 3, cost: 3, sends: ['answered:true', 'answered:true'] },
  )
  assert.deepEqual(await row('mahl werk'), ['mahl werk', 500])
  assert.deepEqual(await row('hand mühle'), ['hand mühle', 500])
})

await test('metrics accept only requested spellings and keep the bill of a rejected answer', async () => {
  await using t = await setup()
  let extra = true
  let list = ''
  await using w = await world(t, {
    dataforseo: (request) => {
      if (request.url.endsWith('/id_list')) return Promise.resolve(list)
      const [{ keywords }] = JSON.parse(request.body!) as [{ keywords: string[] }]
      const [first] = keywords
      const reply = delivery(request, [
        [first!, 90],
        ...(extra ? [[first + '-', 1900] as Spelling] : []),
      ])
      const [task] = (JSON.parse(reply) as Live).tasks
      list = listing(task, task.id!)
      return Promise.resolve(reply)
    },
  })
  const { a, owner } = t.fixture
  await w.start()
  const page = await w.discovery.candidates(owner, a, 1, { pageSize: 1 })
  const request = { kind: 'metrics', keys: [page.rows[0]!.key] }
  const buy = async () => {
    const order = await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, request))
    await w.drain()
    return settled(t, order.id)
  }
  const { cost, ...rest } = paid
  assert.deepEqual(await buy(), { state: 'failed', cost, ...rest })
  assert.equal((await w.discovery.get(owner, a, 1)).measured, 0)
  extra = false
  assert.deepEqual(await buy(), { state: 'completed', cost, ...rest })
  assert.equal((await w.discovery.get(owner, a, 1)).measured, 1)
})

const statistics = (volume: number) => ({
  volume,
  cpc: null,
  difficulty: null,
  competition: null,
  intent: null,
  trend: [],
})
const market = { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null }

await test('stored domain rows and saved keywords with one key are reused for free', async () => {
  await using t = await setup()
  await using w = await world(t, { domainRows: null })
  const { a, owner } = t.fixture
  // Of saved keywords the newest reading counts, even with a lower volume.
  await importKeywords(
    t.app,
    owner,
    a,
    ImportKeywords.parse({
      ...market,
      source: 'csv',
      list: null,
      tracked: false,
      maximumCents: 0,
      entries: (
        [
          ['Kaffeemaschine-Test', 900, 5],
          ['Kaffeemaschine Test', 300, 1],
        ] as const
      ).map(([phrase, volume, days]) => ({
        phrase,
        topic: null,
        metrics: {
          kind: 'metrics',
          observedAt: Date.now() - days * 86400000,
          source: 'file',
          costCents: 0,
          value: statistics(volume),
        },
      })),
    }),
  )
  await w.start()
  const volume = async (exact: string) => {
    const page = await w.discovery.candidates(owner, a, 1, { exact, pageSize: 10 })
    return page.rows.map((r) => [r.phrase, r.metrics?.volume])
  }
  assert.deepEqual(
    (await volume('kaffeemaschine test')).map(([, v]) => v),
    [300],
  )
  const snapshot = DomainSnapshot.parse({
    kind: 'domainSnapshot',
    domain: 'other.example',
    date: new Date().toISOString().slice(0, 10),
    market,
    origin: 'snapshot',
    partial: false,
    source: 'test',
    depth: 10,
    rows: [
      { phrase: 'bohnen-shop', organic: [], stats: statistics(90) },
      { phrase: 'bohnen shop', organic: [], stats: statistics(1900) },
    ],
  })
  await t.admin.query(
    `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
     VALUES($1,$2,'domainSnapshot','Snapshot',$3,repeat('b',64),1,1)`,
    [a, randomUUID(), snapshot],
  )
  // Stored rows stay free without the operator's permission to buy.
  const request = { kind: 'competitor', domain: 'other.example' }
  const quote = await w.discovery.quote(owner, a, 1, request)
  assert.deepEqual([quote.maximumCents, quote.blocked], [0, null])
  assert.deepEqual(await volume('bohnen shop'), [['bohnen shop', 1900]])
  assert.equal(w.supplier.length, 0)
})

await test('a competitor purchase offers what the operator allows and names a missing permission', async () => {
  await using t = await setup()
  await using w = await world(t, { domainRows: 100 })
  const { a, owner } = t.fixture
  await w.start()
  const request = { kind: 'competitor', domain: 'other.example' }
  const allow = async (rows: number | null) => {
    await t.admin.query(
      `UPDATE app.provider_setting SET settings=jsonb_set(settings,'{domainRows}',$1::jsonb),version=version+1
       WHERE kind='dataforseo'`,
      [JSON.stringify(rows)],
    )
    await w.refresh()
  }
  const prices = async () => {
    const price = await w.discovery.price(owner, a, 1, { kind: 'competitor' })
    const preview = await w.discovery.preview(owner, a, 1, request)
    assert.equal(price.maximumCents, preview.maximumCents)
    assert.equal(price.blocked, preview.blocked)
    return [preview.purchased, preview.blocked]
  }
  assert.deepEqual(await prices(), [100, null])
  // Only an explicit wish above the allowance is refused. The web app sends none.
  for (const [limit, answer] of [
    [100, undefined],
    [101, 'not_configured'],
    [500, 'not_configured'],
  ] as const) {
    const price = () => w.discovery.price(owner, a, 1, { kind: 'competitor', limit })
    if (answer) assert.equal(await code(price), answer)
    else assert.equal((await price()).blocked, null)
  }
  await allow(1000)
  assert.deepEqual(await prices(), [500, null])
  for (const rows of [null, 9]) {
    await allow(rows)
    assert.deepEqual(await prices(), [0, 'unavailable'])
    assert.equal(await code(() => w.discovery.quote(owner, a, 1, request)), 'not_configured')
  }
  await allow(10)
  assert.deepEqual(await prices(), [10, null])
  const order = await w.confirm(owner, a, 1, await w.discovery.quote(owner, a, 1, request))
  await w.drain()
  assert.equal((await settled(t, order.id))?.state, 'completed')
  const sent = w.supplier.find((r) => r.url.endsWith('/live'))
  assert.equal((JSON.parse(sent!.body!) as { limit: number }[])[0]?.limit, 10)
})

// Rejects every write to one table, like a constraint the code did not expect.
const reject = (t: TestSystem, table: string, when = 'true') =>
  t.admin.query(`CREATE OR REPLACE FUNCTION app.reject_write() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN RAISE EXCEPTION 'synthetic write failure'; END $$;
   GRANT EXECUTE ON FUNCTION app.reject_write() TO PUBLIC;
   CREATE TRIGGER reject_write BEFORE INSERT OR UPDATE ON ${table} FOR EACH ROW WHEN (${when})
     EXECUTE FUNCTION app.reject_write()`)

await test('a failed write keeps the bill, frees the rest and stops the next purchase', async () => {
  await using t = await setup()
  const answers: Spelling[][] = [[['mokka kanne', 10]], [['bruch bohne', 20]], [['nie gekauft', 30]]]
  await using w = await world(t, {
    dataforseo: (request) => Promise.resolve(delivery(request, answers.shift()!)),
  })
  const { a, owner } = t.fixture
  await w.start()
  await reject(t, 'data.discovery_metric', "NEW.key='bruch bohne'")
  const quote = await w.discovery.quote(owner, a, 1, {
    kind: 'related',
    modes: ['related', 'suggestions', 'ideas'],
    limit: 10,
  })
  const { id } = await w.confirm(owner, a, 1, quote)
  await w.drain()
  assert.deepEqual(await settled(t, id), {
    state: 'partial',
    charged: 3,
    held: 0,
    cost: 3,
    sends: ['answered:true', 'answered:true'],
  })
  assert.equal(answers.length, 1)
  const order = (await w.discovery.orders(owner, a, 1)).orders.find((o) => o.id === id)
  assert.deepEqual([order?.found, order?.issue], [1, 'busy'])
  // Nothing of the failed delivery is half stored.
  const page = await w.discovery.candidates(owner, a, 1, { pageSize: 200 })
  assert.ok(page.rows.some((r) => r.phrase === 'mokka kanne'))
  assert.ok(!page.rows.some((r) => r.phrase === 'bruch bohne'))
})

await test('a failed write of an AI answer keeps its bill and the cells before it', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { a, owner } = t.fixture
  await w.start()
  await reject(t, 'data.discovery_fanout', "NEW.prompt='Wie entkalken?'")
  const quote = await w.discovery.quote(owner, a, 1, {
    ...fanout,
    prompts: ['Welche Maschine?', 'Wie entkalken?', 'Welcher Filter?'],
  })
  const { id } = await w.confirm(owner, a, 1, quote)
  await w.drain()
  const order = (await w.discovery.orders(owner, a, 1)).orders.find((o) => o.id === id)
  assert.deepEqual([order?.state, order?.heldCents, order?.issue], ['partial', 0, 'busy'])
  assert.ok((order?.chargedCents ?? 0) > 0)
  assert.equal(w.ai.length, 2)
  assert.deepEqual((await settled(t, id))?.sends, ['answered:true', 'answered:true'])
  assert.equal((await w.discovery.fanout(owner, a, 1)).cells.length, 1)
})

await test('only organic rows keep their date and only a complete own list can prove gaps', async () => {
  await using t = await setup()
  await using w = await world(t, { domainRows: 100 })
  const { owner, a } = t.fixture
  await w.start()
  const { rows } = await t.admin.query<{ domain: string }>(
    'SELECT domain FROM app.workspace WHERE id=$1',
    [a],
  )
  const own = marketDomain(rows[0]!.domain)
  const domain = 'other.example'
  const day = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
  async function snapshot(host: string, source: string, phrase: string, age: number, partial = false) {
    const body = DomainSnapshot.parse({
      kind: 'domainSnapshot',
      domain: host,
      date: day(age),
      market,
      origin: 'snapshot',
      source,
      partial,
      depth: 10,
      rows: [
        {
          phrase,
          organic: [{ url: 'https://' + host + '/bohnen', position: 4 }],
          stats: statistics(90),
          serpLinks: { links: 17, domains: 3.2 },
        },
      ],
    })
    await t.admin.query(
      `INSERT INTO data.document(workspace_id,id,kind,title,body,fingerprint,created_at,updated_at)
       VALUES($1,$2,'domainSnapshot','Snapshot',$3,repeat($4,64),1,1)`,
      [a, randomUUID(), body, String(age)],
    )
    return body.date
  }
  const date = await snapshot(domain, 'Ranked keywords', 'Bohnen', 5)
  await snapshot(domain, 'Paid keywords', 'Anzeige', 2)
  await snapshot(own, 'Ranked keywords', 'Kaffee', 1, true)
  const request = { kind: 'competitor', domain }
  const quote = await w.discovery.quote(owner, a, 1, request)
  assert.deepEqual([quote.maximumCents, quote.reused], [0, 1])
  const exact = (phrase: string) => w.discovery.candidates(owner, a, 1, { exact: phrase })
  assert.equal((await exact('Anzeige')).total, 0)
  const reused = (await exact('Bohnen')).rows[0]
  assert.equal(reused?.metrics?.measuredAt, Date.parse(date))
  assert.equal(reused?.metrics?.fetchedAt, undefined)
  assert.deepEqual(reused?.metrics?.serpLinks, { links: 17, domains: 3.2 })
  assert.partialDeepStrictEqual(
    reused?.provenance.find((p) => p.source === 'competitor'),
    {
      position: 4,
      page: 'https://other.example/bohnen',
    },
  )
  const newer = Date.now() - 86400000
  await t.admin.query(
    "UPDATE data.discovery_metric SET measured_at=$2,volume=42 WHERE workspace_id=$1 AND key='bohnen'",
    [a, newer],
  )
  await w.discovery.quote(owner, a, 1, request)
  assert.partialDeepStrictEqual((await exact('Bohnen')).rows[0]?.metrics, {
    measuredAt: newer,
    volume: 42,
  })
  const gap = await w.discovery.preview(owner, a, 1, { ...request, gapOnly: true })
  assert.equal(gap.reused, 0)
  assert.ok(gap.maximumCents > 0 && gap.purchased === 100)
  assert.equal(w.posts(), 0)
})

await test('a fresh delivery updates reuse time but only the winning reading supplies links', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  await w.start()
  const key = 'kaffeemaschine'
  const at = Date.now() - 10000
  const save = (measuredAt: number, fetchedAt: number, links?: number) =>
    moduleCommand('keywords', t.app, owner, a, (tx) =>
      store.upsertMetrics(tx, a, 'DE', 'de', [
        {
          key,
          phrase: key,
          ...statistics(90),
          measuredAt,
          fetchedAt,
          ...(links !== undefined && { serpLinks: { links, domains: 3 } }),
        },
      ]),
    )
  const read = async () => {
    const { rows } = await w.discovery.candidates(owner, a, 1, { exact: key })
    const metrics = rows[0]?.metrics
    return [metrics?.measuredAt, metrics?.fetchedAt, metrics?.serpLinks?.links]
  }
  assert.equal(await save(at, at + 1, 17), true)
  assert.deepEqual(await read(), [at, at + 1, 17])
  assert.equal(await save(at - 1, at + 2, 99), true)
  assert.deepEqual(await read(), [at, at + 2, 17])
  assert.equal(await save(at + 1, at + 3), true)
  assert.deepEqual(await read(), [at + 1, at + 3, 17])
  assert.equal(await save(at + 1, at + 3), false)
  assert.equal(await save(at + 1, at + 3, 24), true)
  assert.deepEqual(await read(), [at + 1, at + 3, 24])
})

await test('research combines fresh and archived desktop rankings and respects a later absence', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  const run = await w.start()
  const phrase = 'Kaffeemaschine'
  const save = async (device: string) => {
    const result = await importKeywords(
      t.app,
      owner,
      a,
      ImportKeywords.parse({
        ...market,
        device,
        entries: [{ phrase, topic: null }],
        source: 'manual',
        list: null,
        tracked: false,
        maximumCents: 0,
      }),
    )
    return result.ids[0]!
  }
  const desktop = await save('desktop')
  const mobile = await save('mobile')
  const now = Date.now()
  const insert = (id: string, at: number, position: number | null) =>
    t.admin.query(
      `INSERT INTO data.keyword_reading(workspace_id,keyword_id,kind,source,observed_at,value,depth,position,absolute)
       VALUES($1,$2,'serp','manual',$3,$4::jsonb,1,$5,$5)`,
      [
        a,
        id,
        at,
        { depth: 1, results: [{ absolute: 1, organic: 1, url: 'https://example.org/', title: null }] },
        position,
      ],
    )
  await t.admin.query(
    `INSERT INTO data.keyword_position(workspace_id,keyword_id,profile,observed_at,source,depth,position,absolute,archived_at)
     VALUES($1,$2,'',$3,'manual',10,7,7,$3),($1,$4,'',$3+1,'manual',10,3,3,$3+1)`,
    [a, desktop, now - 86400000, mobile],
  )
  const detail = async () => {
    await t.admin.query('UPDATE data.discovery_run SET enriched_at=NULL WHERE id=$1', [run.id])
    return w.discovery.detail(owner, a, run.number, { key: 'kaffeemaschine' })
  }
  await insert(desktop, now - 3, 1)
  await insert(mobile, now - 2, null)
  // The archive must return just the desktop row, before the outer sort or join.
  await moduleQuery('keywords', t.app, owner, a, z.null(), async (tx) => {
    const stored = await store.runById(tx, a, run.id)
    assert.ok(stored)
    const explain = {
      async execute(query: SQL) {
        const plan = await tx.execute(sql`EXPLAIN (ANALYZE, TIMING OFF, COSTS OFF) ${query}`)
        const scan = plan.rows.find((row) =>
          String(row['QUERY PLAN']).includes('Function Scan on keyword_positions'),
        )
        assert.match(String(scan?.['QUERY PLAN']), /actual rows=1(?:\.0+)? loops=1/)
        return { rows: [] }
      },
    }
    await store.savedPositions(explain as never, a, [desktop, mobile])
    await store.positionHistory(explain as never, a, stored, 'kaffeemaschine')
    return null
  })
  const current = await detail()
  assert.equal(current.candidate.position?.position, 1)
  assert.deepEqual(
    current.history.map((p) => p.position),
    [7, 1],
  )
  await insert(desktop, now - 1, null)
  assert.equal((await detail()).candidate.position, null)
})

await test('stopped lab preparation cannot issue a late page request', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const lab = answerLab(t.app)
  const { id } = await lab(owner, a, 'start', {
    request: randomUUID(),
    question: { text: 'Wo wächst Lavendel?' },
    own: { kind: 'draft', text: 'Lavendel wächst an sonnigen Plätzen.' },
  })
  const { rows } = await t.admin.query<{ job: Parameters<typeof runLabJob>[1] }>(
    'SELECT jobs.answer_lab_delivery(j) job FROM jobs.answer_lab j WHERE run_id=$1',
    [id],
  )
  const worker = await t.worker()
  try {
    const delivery = rows[0]!.job
    const lease = await labJobs.claim(worker, delivery)
    assert.ok(lease)
    assert.equal(await labJobs.allowed(worker, lease, false), true)
    assert.equal(await labJobs.allowed(worker, { ...lease, generation: randomUUID() }, false), false)
    await t.admin.query('UPDATE jobs.answer_lab SET lease_until=billing.now_ms()-1 WHERE id=$1', [
      lease.jobId,
    ])
    assert.equal(await labJobs.allowed(worker, lease, false), false)
    await lab(owner, a, 'stop', { id })
    await runLabJob(worker, rows[0]!.job, () => assert.fail('Stopped'), AbortSignal.timeout(2000), true)
    assert.equal((await lab(owner, a, 'read', { id })).state, 'stopped')
  } finally {
    await worker.close()
  }
})
