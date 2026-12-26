import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { importKeywords } from '@crawlfoundry/core'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { DomainSnapshot } from '@crawlfoundry/contracts/market-snapshots'
import { ImportKeywords } from '@crawlfoundry/contracts/keywords'
import { setup, type TestSystem } from '../setup.ts'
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
  // Two requests of one order share their time. The weaker one comes last.
  assert.deepEqual(
    await buy(
      { ...related(), modes: ['related', 'suggestions'] },
      [['mahl werk', 500]],
      [['mahl-werk', 5]],
    ),
    { state: 'completed', ...paid, charged: 3, cost: 3, sends: ['answered:true', 'answered:true'] },
  )
  assert.deepEqual(await row('mahl werk'), ['mahl werk', 500])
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
