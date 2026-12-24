import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import type { DiscoveryPreview } from '@crawlfoundry/contracts/keyword-discovery'
import { setup, type TestSystem } from '../setup.ts'
import { code, overview, world, type Live } from './keyword-discovery-fixture.ts'

const kind = 'related' as const
const modes = ['related', 'suggestions', 'ideas'] as const
const related = { kind, modes }
const phrase = (i: number) => 'kiosk ' + String(i).padStart(3, '0')
// Rows of the run as if the free sources had found them.
async function candidates(t: TestSystem, count: number) {
  await t.admin.query(
    `INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,question,sources,provenance,created_at)
     SELECT r.id,r.workspace_id,p,p,2,NULL,ARRAY['autocomplete'],'[]'::jsonb,1
     FROM data.discovery_run r CROSS JOIN LATERAL
       (SELECT 'kiosk '||lpad(i::text,3,'0') AS p FROM generate_series(0,$1::int-1) i) x
     WHERE r.number=1`,
    [count],
  )
  return Array.from({ length: count }, (_, i) => phrase(i))
}
// Fills the run to its last row.
const fillRun = (t: TestSystem) =>
  t.admin.query(
    `INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,question,sources,provenance,created_at)
     SELECT r.id,r.workspace_id,'voll '||i,'voll '||i,2,NULL,ARRAY['autocomplete'],'[]'::jsonb,1
     FROM data.discovery_run r CROSS JOIN LATERAL generate_series(1,5000-(SELECT count(*)::int
       FROM data.discovery_candidate c WHERE c.run_id=r.id)) i WHERE r.number=1`,
  )
type Sent = { keyword?: string; keywords?: string[]; limit: number }
const sent = (request: ProviderRequest) => (JSON.parse(request.body ?? '[]') as Sent[])[0]!
const live = (requests: ProviderRequest[]) => requests.filter((r) => r.url.endsWith('/live'))
const word = (request: ProviderRequest) => sent(request).keyword ?? sent(request).keywords!.join('+')
// The answer of the supplier for a term nobody searches for.
function nothing(request: ProviderRequest) {
  const answer = JSON.parse(overview(request)) as Live & { cost: number }
  const [task] = answer.tasks
  answer.cost = task.cost = 0.012
  task.result = [
    { location_code: null, language_code: null, total_count: null, items_count: 0, items: null },
  ]
  return JSON.stringify(answer)
}
function refused(request: ProviderRequest) {
  const answer = JSON.parse(overview(request)) as Live & { cost: number; tasks_error: number }
  const [task] = answer.tasks
  answer.cost = task.cost = 0
  answer.tasks_error = 1
  Object.assign(task, { status_code: 40501, result_count: 0, result: null })
  return JSON.stringify(answer)
}

await test('100 selected keywords are expanded in one purchase, terms without data included', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await using w = await world(t, {
    dataforseo: (request) => {
      const term = word(request)
      if (term === phrase(1)) return Promise.resolve(nothing(request))
      if (term === phrase(2)) return Promise.resolve(refused(request))
      return Promise.resolve(overview(request, [term.slice(0, 60) + ' neu']))
    },
  })
  await w.start()
  const keys = await candidates(t, 140)
  const preview: DiscoveryPreview = await w.discovery.preview(owner, a, 1, { ...related, keys })
  assert.deepEqual(preview.subjects, keys.slice(0, 100))
  assert.deepEqual(preview.omitted, { count: 40, phrases: keys.slice(100), reason: 'purchase' })
  const items = new Map(preview.lines.map((l) => [l.id, l.quantity]))
  assert.deepEqual(
    ['relatedKeywords', 'keywordSuggestions', 'keywordIdeas'].map((id) => items.get(id + ':request')),
    [100, 100, 5],
  )
  // The binding maximum is the sum of all requests and rows, rounded up once.
  const usd = preview.lines.reduce((sum, l) => sum + l.quantity * Number(l.unitPrice), 0)
  assert.equal(Number(preview.externalUsd).toFixed(6), usd.toFixed(6))
  assert.equal(preview.maximumCents, Math.ceil(usd * 0.9 * 100 - 1e-9))

  const quote = await w.discovery.quote(owner, a, 1, { ...related, keys })
  const queued = await w.confirm(owner, a, 1, quote)
  assert.deepEqual(queued.progress, { done: 0, total: 205 })
  await w.drain()
  const order = (await w.discovery.orders(owner, a, 1)).orders.find((o) => o.id === quote.id)!
  // Two refused requests of one term cost nothing and stop nothing.
  assert.deepEqual([order.state, order.heldCents, order.issue], ['partial', 0, 'busy'])
  assert.deepEqual(order.progress, { done: 203, total: 205 })
  // One new keyword per term plus those of the five groups.
  assert.ok(order.found >= 98)
  assert.ok(order.chargedCents! > 0 && order.chargedCents! <= order.maximumCents)
  assert.equal(live(w.supplier).length, 205)
  // One free account check covers a minute of requests.
  assert.ok(w.supplier.filter((r) => r.method === 'GET').length <= 3)

  // The same selection goes on with what is missing and never repeats an answer.
  const before = live(w.supplier).map((r) => r.url + word(r))
  const next = await w.discovery.quote(owner, a, 1, { ...related, keys })
  assert.deepEqual(next.subjects, [phrase(2), ...keys.slice(100)])
  assert.deepEqual([next.reused, next.omitted], [99, null])
  await w.confirm(owner, a, 1, next)
  await w.drain()
  const after = live(w.supplier)
    .slice(before.length)
    .map((r) => r.url + word(r))
  const twice = after.filter((id) => before.includes(id))
  assert.equal(twice.length, 2)
  assert.ok(twice.every((id) => id.endsWith(phrase(2))))
})

await test('a lost answer keeps what arrived, names the held amount and is not bought twice', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  let calls = 0
  let lookups = 0
  await using w = await world(t, {
    receiptDelays: [1, 1],
    dataforseo: (request) => {
      if (request.url.endsWith('/id_list')) {
        lookups++
        return Promise.reject(Error('list unavailable'))
      }
      if (++calls === 4) return Promise.reject(Error('answer lost'))
      return Promise.resolve(overview(request, [word(request) + ' neu']))
    },
  })
  await w.start()
  const keys = await candidates(t, 5)
  const quote = await w.discovery.quote(owner, a, 1, { ...related, keys })
  assert.equal(quote.purchased, 11 * 100)
  await w.confirm(owner, a, 1, quote)
  await w.drain()
  const order = (await w.discovery.orders(owner, a, 1)).orders.find((o) => o.id === quote.id)!
  assert.equal(order.state, 'unresolved')
  assert.deepEqual(order.progress, { done: 3, total: 11 })
  assert.ok(order.found >= 3 && order.chargedCents! > 0 && order.heldCents > 0)
  assert.ok(order.chargedCents! + order.heldCents <= order.maximumCents)
  // The free listing is asked again after a moment before the order gives up.
  assert.equal(lookups, 3)
  assert.equal(calls, 4)
  const next = await w.discovery.preview(owner, a, 1, { ...related, keys })
  assert.equal(next.purchased, 8 * 100)
  // The open order does not stand in the way of buying the rest.
  const rest = await w.discovery.quote(owner, a, 1, { ...related, keys })
  await w.confirm(owner, a, 1, rest)
  await w.drain()
  const orders = (await w.discovery.orders(owner, a, 1)).orders
  const states = new Map(orders.map((o) => [o.id, o.state]))
  assert.deepEqual([states.get(quote.id), states.get(rest.id)], ['unresolved', 'completed'])
  assert.equal(calls, 4 + 8)
})

await test('every filtered result can be expanded, and a full research refuses a purchase', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await using w = await world(t)
  await w.start()
  await candidates(t, 300)
  const filter = { include: ['kiosk'], sort: 'phrase', desc: false }
  const all = await w.discovery.preview(owner, a, 1, { ...related, filter })
  assert.equal(all.subjects[0], phrase(0))
  assert.deepEqual([all.subjects.length, all.omitted?.count], [100, 200])
  assert.equal(
    await code(() => w.discovery.preview(owner, a, 1, { ...related, filter, keys: ['x'] })),
    'invalid_request',
  )
  await fillRun(t)
  assert.equal(
    await code(() => w.discovery.preview(owner, a, 1, { ...related, filter })),
    'limit_reached',
  )
  assert.equal(live(w.supplier).length, 0)
})
await test('questions for many selected keywords name those one purchase leaves out', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  await using w = await world(t)
  await w.start()
  const keys = await candidates(t, 70)
  const models = (await w.discovery.models(owner, a)).models.map(({ provider, model }) => ({
    provider,
    model,
  }))
  const ask = (scope: 'compact' | 'extended', list = keys) =>
    w.discovery.preview(owner, a, 1, { kind: 'fanout', scope, models, keys: list })
  // One question for one keyword: at most 11 cents for GPT and one for Gemini.
  const one = await ask('compact', keys.slice(0, 1))
  assert.deepEqual([one.purchased, one.maximumCents, one.estimatedCents], [2, 12, 2])
  const three = await ask('extended', keys.slice(0, 1))
  assert.deepEqual([three.purchased, three.maximumCents], [6, 36])
  assert.ok(three.estimatedCents! < three.maximumCents)
  const compact = await ask('compact')
  assert.deepEqual([compact.subjects.length, compact.omitted?.count], [60, 10])
  assert.deepEqual(compact.omitted?.phrases, keys.slice(60))
  const extended = await ask('extended')
  assert.deepEqual(
    [extended.subjects.length, extended.purchased, extended.omitted?.count],
    [20, 120, 50],
  )
})
