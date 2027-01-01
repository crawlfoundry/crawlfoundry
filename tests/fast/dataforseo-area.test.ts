import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { collectSource, keywordSource } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import {
  mapsArea,
  organicArea,
  type AreaTarget,
} from '../../packages/core/src/providers/dataforseo-area.ts'
import { priceReply } from '../dataforseo-rates.ts'

const config = productionSupplier.parse({
  provider: 'dataforseo',
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  customerId: randomUUID(),
  grantId: randomUUID(),
  keepCopy: true,
  validUntil: Date.now() + 3600000,
  priceVersion: 1,
  dailyBudgetCents: 500,
  eurPerUsd: '0.95',
  login: 'test@example.org',
  password: 'simulation-only',
  keywords: true,
})
const allow = () => Promise.resolve(true)
const base = 'https://api.dataforseo.com/v3/'
const organic = 'serp/google/organic/'
const target: AreaTarget = {
  lat: 51.234567,
  lon: -0.000001,
  tag: 'a'.repeat(64),
  phrase: 'C++ 10%',
  device: 'mobile',
  depth: 10,
  language: 'de',
}
const metadata = { api: 'serp', function: 'task_post', se: 'google', se_type: 'organic' }
const params = {
  keyword: 'C%2B%2B 10%25',
  language_code: 'de',
  device: 'mobile',
  depth: 10,
  max_crawl_pages: 1,
  tag: target.tag,
  location_coordinate: '51.234567,-0.000001,200',
  priority: 1,
  resolve_poisoned_results: false,
  load_async_ai_overview: false,
}
const data = { ...metadata, ...params }
// Supplier task IDs are GUIDs without RFC UUID version bits.
const ticket = { taskId: '02101736-4426-0400-0000-aa6be17ce590', costUsd: '0.0006', tag: target.tag }
const task = { id: ticket.taskId, status_code: 20100, cost: 0.0006, data, result_count: 0, result: null }
const envelope = (tasks: unknown[], cost = 0.0006) =>
  JSON.stringify({ tasks, tasks_count: tasks.length, tasks_error: 0, status_code: 20000, cost })

function fixture(reply: (request: ProviderRequest) => string) {
  const calls: ProviderRequest[] = []
  const source = keywordSource(config, (req) => {
    calls.push(req)
    return Promise.resolve(reply(req))
  })
  assert.ok(source)
  return { source, calls }
}

await test('area submission binds each result to its own coordinate, depth and tag despite reordered tasks', async () => {
  const second: AreaTarget = {
    ...target,
    lat: 0,
    lon: 10,
    device: 'desktop',
    depth: 100,
    tag: 'b'.repeat(64),
  }
  const desktop = {
    ...params,
    location_coordinate: '0,10,200',
    tag: second.tag,
    depth: 100,
    max_crawl_pages: 10,
    device: 'desktop',
  }
  const other = {
    ...task,
    id: randomUUID(),
    cost: 0.00465,
    data: { ...metadata, ...desktop, resolve_goto_urls: true },
  }
  const { source, calls } = fixture((req) =>
    req.method === 'GET' ? priceReply() : envelope([other, task], 0.00525),
  )
  // An old approval based on a discount cannot authorize the higher ceiling.
  assert.equal((await organicArea.submit(source, [target, second], '0.00525', allow)).state, 'refused')
  assert.equal(calls.length, 0)
  const result = await organicArea.submit(source, [target, second], '0.0066', allow)
  assert.deepEqual(result, {
    state: 'submitted',
    costUsd: '0.00525',
    tickets: [ticket, { tag: second.tag, taskId: other.id, costUsd: '0.00465' }],
  })
  assert.deepEqual(
    calls.map((r) => r.url),
    [base + 'appendix/user_data', base + organic + 'task_post'],
  )
  assert.deepEqual(
    JSON.parse(calls[1]?.body ?? ''),
    [params, desktop].map((row) => ({ ...row, resolve_goto_urls: true })),
  )
  const full = fixture((req) =>
    req.method === 'GET' ? priceReply() : envelope([{ ...other, cost: 0.006 }], 0.006),
  )
  assert.deepEqual(await organicArea.submit(full.source, [second], '0.006', allow), {
    state: 'submitted',
    costUsd: '0.006',
    tickets: [{ tag: second.tag, taskId: other.id, costUsd: '0.006' }],
  })
})

await test('area orders refuse invalid, unpriced or unauthorized requests before any paid dispatch', async () => {
  const { source, calls } = fixture(() => priceReply())
  for (const rows of [
    [target, { ...target, lat: 10 }],
    [target, { ...target, tag: 'b'.repeat(64) }],
    [{ ...target, phrase: '%73ite%3Aexample.org' }],
    [{ ...target, lat: 91 }],
    [{ ...target, lon: 0.12345678 }],
    [{ ...target, language: 'invalid' }],
  ]) {
    const cap = rows.length === 2 ? '0.0012' : '0.0006'
    assert.equal((await organicArea.submit(source, rows, cap, allow)).state, 'refused')
  }
  assert.equal((await organicArea.submit(source, [target], '0.0005', allow)).state, 'refused')
  assert.equal((await organicArea.submit({ ...source }, [target], '0.0006', allow)).state, 'refused')
  assert.equal(calls.length, 0)
  const deny = () => Promise.resolve(false)
  assert.equal((await organicArea.submit(source, [target], '0.0006', deny, allow)).state, 'refused')
  assert.deepEqual(
    calls.map((r) => r.method),
    ['GET'],
  )
  const poor = fixture(() => priceReply(0.00059))
  assert.deepEqual(await organicArea.submit(poor.source, [target], '0.0006', allow), {
    state: 'refused',
    reason: 'balance',
  })
  assert.equal(poor.calls.length, 1)
})

await test('ambiguous invoices never establish an unpaid or accepted area purchase', async () => {
  // A readable answer that does not fit is final, asking again brings the same.
  for (const raw of [
    envelope([{ ...task, cost: 0.00061 }], 0.00061),
    envelope([{ ...task, data: { ...data, resolve_goto_urls: false } }]),
    envelope([{ ...task, data: { ...data, location_coordinate: '51,0,200' } }]),
    envelope([{ ...task, data: { ...data, device: 'desktop' } }]),
    envelope([{ ...task, data: { ...data, priority: 2 } }]),
  ]) {
    const { source } = fixture((req) => (req.method === 'GET' ? priceReply() : raw))
    assert.deepEqual(await organicArea.submit(source, [target], '0.0006', allow), { state: 'conflict' })
  }
  for (const raw of [
    envelope([task], 0),
    envelope([task, task], 0.0012),
    envelope([task]).replace('"cost":0.0006', '"cost":0,"cost":0.0006'),
  ]) {
    const { source } = fixture((req) => (req.method === 'GET' ? priceReply() : raw))
    const { state } = await organicArea.submit(source, [target], '0.0006', allow)
    assert.ok(state === 'unknown' || state === 'conflict')
  }
})

await test('a lost area submission recovers only its matching receipt and never resends', async () => {
  const sentAt = Date.now() - 10000
  const posted = new Date(sentAt).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00'
  let metadata = data
  const { source, calls } = fixture((req) => {
    if (req.method === 'GET') return priceReply()
    if (req.url.endsWith('task_post')) throw new Error('Dropped response')
    const receipt = {
      metadata,
      datetime_posted: posted,
      status: '20000',
      cost: task.cost,
      id: task.id,
      url: 'v3/' + organic + 'task_post',
    }
    return envelope(
      [
        {
          status_code: 20000,
          cost: 0,
          path: ['v3', 'serp', 'id_list'],
          result_count: 1,
          result: [receipt],
        },
      ],
      0,
    )
  })
  assert.deepEqual(await organicArea.submit(source, [target], '0.0006', allow), { state: 'unknown' })
  assert.deepEqual(await organicArea.recover(source, [target], sentAt, allow), {
    state: 'submitted',
    tickets: [ticket],
    costUsd: '0.0006',
  })
  metadata = { ...data, location_coordinate: '0,0,200' }
  assert.deepEqual(await organicArea.recover(source, [target], sentAt, allow), { state: 'conflict' })
  assert.deepEqual(
    calls.map((r) => r.url),
    [
      base + 'appendix/user_data',
      base + organic + 'task_post',
      base + 'serp/id_list',
      base + 'serp/id_list',
    ],
  )
})

await test('only contiguous public organic URLs enter an area reading and polling never adds a second charge', async () => {
  const one = {
    type: 'organic',
    rank_group: 1,
    url: 'https://example.org/a?tracking=private#hidden',
    page: 1,
  }
  const two = { type: 'organic', rank_group: 2, url: 'https://shop.example.org/b', page: 1 }
  const first = { type: 'local_pack', page: 1 }
  const result = {
    type: 'organic',
    keyword: target.phrase,
    datetime: '2025-01-01 00:00:00 +00:00',
    language_code: 'de',
    location_code: 2276,
    pages_count: 1,
  }
  const get = { ...task, data: { ...data, function: 'task_get' }, status_code: 20000, result_count: 1 }
  const poll = async (items: unknown[], overrides: Record<string, unknown> = {}) => {
    const { source, calls } = fixture(() =>
      envelope([{ ...get, result: [{ ...result, items_count: items.length, items }], ...overrides }]),
    )
    const reading = await organicArea.poll(source, target, ticket, allow)
    assert.deepEqual(
      calls.map((r) => [r.method, r.url]),
      [['GET', base + organic + 'task_get/advanced/' + task.id]],
    )
    return reading
  }
  assert.deepEqual(await poll([first, one, two]), {
    state: 'complete',
    costUsd: '0.0006',
    value: ['https://example.org/a', 'https://shop.example.org/b'],
  })
  const known = { ...one, url: 'https://shop.example/garden' }
  assert.deepEqual(await poll([first, known, { ...two, url: '/goto?url=opaque' }]), {
    state: 'complete',
    costUsd: '0.0006',
    value: [known.url],
  })
  const nine = Array.from({ length: 9 }, (_, i) => ({
    ...one,
    rank_group: i + 1,
    url: 'https://example.org/result/' + (i === 8 ? 6 : i + 1) + '?variant=' + i,
  }))
  const prefix = {
    state: 'complete',
    costUsd: '0.0006',
    value: Array.from({ length: 8 }, (_, i) => 'https://example.org/result/' + (i + 1)),
  }
  assert.deepEqual(await poll(nine), prefix)
  // The result after the collision is never promoted into the ninth position.
  assert.deepEqual(await poll([...nine, { ...two, rank_group: 10 }]), prefix)
  for (const items of [
    [...nine, { ...two, rank_group: 11 }],
    [...nine, { ...two, rank_group: 10, url: 'http://127.0.0.1/' }],
    [...nine, { ...two, rank_group: 10 }, { ...one, rank_group: 11, url: 'https://example.org/extra' }],
    [two],
    [one, { ...two, url: one.url }],
    [one, { ...two, url: 'http://127.0.0.1/' }],
    [one, { ...two, domain: 'foreign.org' }],
    [first],
  ]) {
    assert.deepEqual(await poll(items), { state: 'complete', costUsd: '0.0006', value: null })
  }
  for (const change of [
    { id: randomUUID() },
    { data: { ...get.data, location_coordinate: '1,2,200' } },
    { status_code: 20100 },
    { status_code: 40601 },
    { status_code: 40602 },
  ]) {
    assert.deepEqual(await poll([one], change), { state: 'pending' })
  }
  const { source, calls } = fixture(() => envelope([task]))
  assert.deepEqual(await organicArea.poll(source, target, { ...ticket, tag: 'b'.repeat(64) }, allow), {
    state: 'pending',
  })
  assert.equal(calls.length, 0)
})

await test('area page ceilings bind the request and reject excess or mismatched receipts', async () => {
  for (const [depth, price] of [
    [20, '0.0012'],
    [30, '0.0018'],
  ] as const) {
    const row = { ...target, depth }
    const pages = depth / 10
    const sent = { ...params, depth, max_crawl_pages: pages, resolve_goto_urls: true }
    for (const [count, cost, state] of [
      [pages, Number(price), 'submitted'],
      [pages, 0.0024, 'conflict'],
      [1, Number(price), 'conflict'],
    ] as const) {
      const receipt = { ...task, cost, data: { ...metadata, ...sent, max_crawl_pages: count } }
      const { source, calls } = fixture((req) =>
        req.method === 'GET' ? priceReply() : envelope([receipt], cost),
      )
      assert.equal((await organicArea.submit(source, [row], '0.0006', allow)).state, 'refused')
      assert.equal(calls.length, 0)
      assert.equal((await organicArea.submit(source, [row], price, allow)).state, state)
      assert.deepEqual(JSON.parse(calls[1]?.body ?? ''), [sent])
    }
  }
})

await test('what was sent is collected at the price of its approval', async () => {
  const items = [{ type: 'organic', rank_group: 1, page: 1, url: 'https://example.org/' }]
  const result = {
    type: 'organic',
    keyword: target.phrase,
    datetime: '2025-01-01 00:00:00 +00:00',
    language_code: 'de',
    pages_count: 1,
    items_count: 1,
    items,
  }
  const read = async (cost: number, unitUsd?: string) => {
    const get = { ...task, cost, data: { ...data, function: 'task_get' }, status_code: 20000 }
    const { source } = fixture(() => envelope([{ ...get, result_count: 1, result: [result] }], cost))
    // The receipt names what was paid when the point was sent.
    const paid = { ...ticket, costUsd: String(cost) }
    return (await organicArea.poll(source, target, paid, allow, undefined, undefined, unitUsd)).state
  }
  assert.equal(await read(0.0006), 'complete')
  // Today's price is 0.0006. A cheaper approval refuses it, a dearer one takes more.
  assert.equal(await read(0.0006, '0.0005'), 'pending')
  assert.equal(await read(0.0007), 'pending')
  assert.equal(await read(0.0007, '0.0007'), 'complete')
})

await test('an account whose price expired or whose search data is off collects but never buys', async () => {
  const items = [{ type: 'organic', rank_group: 1, page: 1, url: 'https://example.org/' }]
  const result = {
    type: 'organic',
    keyword: target.phrase,
    datetime: '2025-01-01 00:00:00 +00:00',
    language_code: 'de',
    pages_count: 1,
    items_count: 1,
    items,
  }
  const calls: ProviderRequest[] = []
  const source = collectSource(
    { ...config, validUntil: 1, dataforseo: { ...config.dataforseo!, keywords: false } },
    (req) => {
      calls.push(req)
      const get = { ...task, data: { ...data, function: 'task_get' }, status_code: 20000 }
      return Promise.resolve(
        req.method === 'GET' && req.url.includes('task_get')
          ? envelope([{ ...get, result_count: 1, result: [result] }])
          : priceReply(),
      )
    },
  )
  assert.ok(source)
  assert.deepEqual(await organicArea.submit(source, [target], '0.0006', allow), {
    state: 'refused',
    reason: 'tariff',
  })
  assert.equal(calls.length, 0)
  const reading = await organicArea.poll(source, target, ticket, allow, undefined, undefined, '0.0006')
  assert.equal(reading.state, 'complete')
})

const mapsTarget = {
  tag: 'c'.repeat(64),
  phrase: 'garden',
  language: 'de',
  device: 'mobile',
  depth: 20,
  at: { lat: 52.51, lon: 13.4, zoom: 13 },
} as const
const mapsData = {
  api: 'serp',
  function: 'task_post',
  se: 'google',
  se_type: 'maps',
  keyword: 'garden',
  location_coordinate: '52.51,13.4,13z',
  language_code: 'de',
  device: 'mobile',
  depth: 20,
  search_places: false,
  tag: mapsTarget.tag,
  priority: 1,
}
const mapsTask = { ...task, status_message: 'Task Created.', data: mapsData }

await test('a Maps point is bought at its one price and a refused field costs nothing', async () => {
  const { source, calls } = fixture((req) =>
    req.method === 'GET' ? priceReply() : envelope([mapsTask]),
  )
  const sent = await mapsArea.submit(source, [mapsTarget], '0.0006', allow)
  assert.deepEqual(sent, {
    state: 'submitted',
    costUsd: '0.0006',
    tickets: [{ ...ticket, tag: mapsTarget.tag }],
  })
  assert.equal(calls[1]?.url, base + 'serp/google/maps/task_post')
  assert.doesNotMatch(calls[1]?.body ?? '', /resolve_goto_urls/)
  assert.equal((await mapsArea.submit(source, [mapsTarget], '0.0012', allow)).state, 'refused')
  const refusal = {
    ...mapsTask,
    status_code: 40501,
    status_message: "Invalid Field: 'keyword'.",
    cost: 0,
  }
  const free = fixture((req) => (req.method === 'GET' ? priceReply() : envelope([refusal], 0)))
  const kept = await mapsArea.submit(free.source, [mapsTarget], '0.0006', allow)
  assert.equal(kept.state, 'submitted')
  const [saved] = kept.state === 'submitted' ? kept.tickets : []
  assert.equal(saved?.refused, true)
  // Nothing is asked again for a point that was refused without a charge.
  const asked = free.calls.length
  assert.deepEqual(await mapsArea.poll(free.source, mapsTarget, saved, allow), {
    state: 'complete',
    value: null,
    costUsd: null,
  })
  assert.equal(free.calls.length, asked)
})

await test('an empty Maps result is an answer, a broken one is a failed point', async () => {
  const read = async (row: object) => {
    const { source } = fixture(() =>
      envelope([{ ...mapsTask, data: { ...mapsData, function: 'task_get' }, ...row }]),
    )
    return mapsArea.poll(source, mapsTarget, { ...ticket, tag: mapsTarget.tag }, allow)
  }
  assert.deepEqual(await read({ status_code: 40102, status_message: 'No Search Results.' }), {
    state: 'complete',
    value: [],
    costUsd: '0.0006',
  })
  const result = {
    type: 'maps',
    keyword: 'garden',
    language_code: 'de',
    datetime: '2026-12-24 01:09:49 +00:00',
    items_count: 1,
  }
  const listed = (rank: number) => ({
    status_code: 20000,
    status_message: 'Ok.',
    result_count: 1,
    result: [{ ...result, items: [{ type: 'maps_search', rank_group: rank, cid: '7' }] }],
  })
  const found = await read(listed(1))
  assert.equal(found.state === 'complete' && found.value?.[0]?.cid, '7')
  const gap = await read(listed(2))
  assert.equal(gap.state === 'complete' && gap.value, null)
  assert.equal((await read({ status_code: 40602, status_message: 'Task In Queue.' })).state, 'pending')
})
