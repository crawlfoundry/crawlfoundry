import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  discoveryOrder,
  discoveryReceipt,
  type DiscoveryRequest,
  read,
} from '../../packages/core/src/providers/dataforseo-discovery.ts'
import { products } from '../../packages/core/src/providers/dataforseo-products.ts'

const path = 'dataforseo_labs/google/keyword_overview/live'
const tag = randomUUID()
const id = randomUUID()
const hash = createHash('sha256').update(id).digest('hex')
const order = discoveryOrder(
  { product: 'metrics', keywords: ['private term'] },
  { market: 'DE' },
  'de',
  tag,
)
const metadata = {
  api: 'dataforseo_labs',
  function: 'keyword_overview',
  se_type: 'google',
  ...order.sent,
}
const header = {
  id,
  status_code: 20000,
  cost: 0.012,
  data: metadata,
  path: ['v3', ...path.split('/')],
  result_count: 1,
}
const group = {
  location_code: 2276,
  language_code: 'de',
  items_count: 1,
  items: [{ keyword: 'Private term', keyword_info: { search_volume: 3 } }],
}
const parse = (change: object, top: object = {}) =>
  read(
    JSON.stringify({
      status_code: 20000,
      cost: 0.012,
      tasks_count: 1,
      tasks_error: 0,
      tasks: [{ ...header, result: [group], ...change }],
      ...top,
    }),
    order,
  )

await test('all Labs operations bind every submitted parameter and enforce the requested row ceiling', () => {
  const requests: DiscoveryRequest[] = [
    { product: 'metrics', keywords: ['private term'] },
    { product: 'relatedKeywords', keyword: 'seed', limit: 1 },
    { product: 'keywordSuggestions', keyword: 'seed', limit: 1 },
    { product: 'keywordIdeas', keywords: ['seed'], limit: 1 },
    { product: 'domainSnapshot', domain: 'rival.example', limit: 1 },
    { product: 'gap', domain: 'rival.example', own: 'own.example', limit: 1 },
  ]
  for (const request of requests) {
    const binding = discoveryOrder(request, { market: 'DE' }, 'de', tag)
    const operation = products[request.product]
    const data = { ...operation.metadata, ...binding.sent }
    const item = ['relatedKeywords', 'domainSnapshot', 'gap'].includes(request.product)
      ? { keyword_data: group.items[0] }
      : group.items[0]
    const delivered = (change: object, result: object = {}) =>
      read(
        JSON.stringify({
          status_code: 20000,
          cost: 0.012,
          tasks_count: 1,
          tasks_error: 0,
          tasks: [
            {
              ...header,
              path: ['v3', ...operation.path.split('/')],
              data: { ...data, ...change },
              result: [{ ...group, items: [item], ...result }],
            },
          ],
        }),
        binding,
      ).ok
    assert.equal(delivered({}), true, request.product)
    assert.equal(delivered({}, { total_count: null }), true, request.product)
    assert.equal(delivered({}, { total_count: 0 }), false, request.product)
    const empty = { total_count: null, items_count: 0, items: null }
    assert.equal(delivered({}, empty), true, request.product)
    assert.equal(delivered({}, { ...empty, items_count: 1 }), false, request.product)
    assert.equal(delivered({}, { items_count: 2, items: [item, item] }), false)
    for (const [k, v] of Object.entries<unknown>(data)) {
      assert.equal(delivered({ [k]: undefined }), false, request.product + '.' + k)
      const wrong =
        typeof v === 'boolean'
          ? !v
          : typeof v === 'number'
            ? v + 1
            : Array.isArray(v)
              ? ['unrelated']
              : 'unrelated'
      assert.equal(delivered({ [k]: wrong }), false, request.product + '.' + k)
    }
  }
})

await test('Discovery separates the actual live statement from missing results, ambiguous replies and pending prices', () => {
  const complete = parse({})
  assert.equal(complete.ok, true)
  assert.deepEqual(complete.receipt, { provider: 'dataforseo', hash, usd: '0.012' })
  assert.equal(complete.ok && complete.rows[0]?.stats?.volume, 3)
  assert.equal(parse({ result: [{ ...group, items_count: 0, items: null }] }).ok, true)
  for (const result of [null, [], undefined]) {
    const empty = { result_count: 0, result }
    const out = parse(empty)
    assert.ok(out.ok)
    assert.deepEqual(out.rows, [])
    assert.deepEqual(out.receipt, complete.receipt)
    assert.equal(parse(empty, { tasks_error: 1 }).ok, false)
  }
  const failed = parse({ result: 'bad' })
  assert.equal(failed.ok, false)
  assert.equal(failed.costUsd, null)
  assert.deepEqual(failed.receipt, { provider: 'dataforseo', hash, usd: '0.012' })
  assert.deepEqual(parse({ status_code: 20100 }).receipt, { provider: 'dataforseo', hash, usd: null })
  for (const change of [
    { cost: 0.011 },
    { cost: undefined },
    { id: undefined },
    { id: 'invalid' },
    { id: '00000000-0000-0000-0000-000000000000' },
    { path: undefined },
    { path: ['v3', path] },
    { data: undefined },
    { data: { ...metadata, tag: undefined } },
    { data: { ...metadata, function: 'keyword_ideas' } },
    { data: { ...metadata, language_code: 'fr' } },
    { data: { ...metadata, location_code: 2840 } },
    { data: { ...metadata, keywords: ['other'] } },
    { data: { ...metadata, include_clickstream_data: true } },
    { result_count: undefined },
    { result_count: 2 },
    { result: undefined },
    { result: [] },
    { result: null },
    { result: [group, group] },
    { result_count: 0, result: [group] },
    { status_code: 40102 },
    { status_code: 40106 },
    { data: { tag: randomUUID() } },
    { path: ['v3', 'unrelated'] },
  ]) {
    const refused = parse(change)
    assert.equal(refused.ok, false)
    assert.equal(refused.costUsd, null)
  }
  for (const top of [
    { tasks_count: 0 },
    { tasks_count: undefined },
    { tasks_error: 1 },
    { tasks_error: undefined },
    { cost: undefined },
    { status_code: 40000 },
    { tasks: [header, header] },
  ]) {
    assert.equal(parse({}, top).ok, false)
  }
  assert.equal(parse({ cost: 0.01213 }, { cost: 0.01213 }).ok, false)
  assert.equal(read('invalid', order).costUsd, null)
})

await test('a malformed or unrelated row cannot turn the whole batch into no-data measurements', () => {
  for (const item of [
    { keyword: 'other' },
    { keyword: 'private term', language_code: 'en' },
    { keyword: 'private term', location_code: 2840 },
    { keyword: 'private term', keyword_info: { search_volume: -1 } },
    { keyword_data: { keyword: 'private term' } },
    {},
  ]) {
    assert.equal(parse({ result: [{ ...group, items: [item] }] }).ok, false)
  }
  for (const change of [
    { items_count: 0 },
    { items_count: undefined },
    { items: undefined },
    { total_count: 0 },
    { items_count: 2, items: [...group.items, ...group.items] },
    { location_code: 2840 },
    { language_code: 'en' },
    { se_type: 'bing' },
  ]) {
    assert.equal(parse({ result: [{ ...group, ...change }] }).ok, false)
  }
})

await test('a free status lookup requires one matching final task, metadata and original search', async () => {
  const start = Date.now() - 1_000
  const row = {
    id,
    url: 'v3/' + path,
    cost: 0.012,
    status: '20000',
    metadata,
    datetime_posted: new Date(start).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
  }
  const free = { status_code: 20000, cost: 0 }
  const recover = (result: object[], cost = 0, prior = parse({ result: undefined }).receipt) =>
    discoveryReceipt(
      (request) => {
        assert.equal(request.method, 'POST')
        assert.ok(request.url.endsWith('/dataforseo_labs/id_list'))
        assert.ok(!request.body?.includes('private term'))
        return Promise.resolve(
          JSON.stringify({
            ...free,
            cost,
            tasks_count: 1,
            tasks_error: 0,
            tasks: [
              {
                ...free,
                path: ['v3', 'dataforseo_labs', 'id_list'],
                result_count: result.length,
                result,
              },
            ],
          }),
        )
      },
      order,
      start,
      prior,
    )
  assert.deepEqual(await recover([row]), { provider: 'dataforseo', hash, usd: '0.012' })
  assert.equal(await recover([row], 0.01), null)
  assert.equal(await recover([row, { ...row, id: randomUUID() }]), null)
  assert.equal(await recover([row], 0, parse({ cost: 0.02 }, { cost: 0.02 }).receipt), null)
  for (const change of [
    { status: '20100' },
    { id: randomUUID() },
    { cost: 0.011 },
    { cost: 0.02 },
    { metadata: { ...metadata, tag: randomUUID() } },
    { metadata: { ...metadata, keywords: ['other'] } },
  ]) {
    assert.equal(await recover([{ ...row, ...change }]), null)
  }
})

await test('a term without observations is a delivered empty answer, a refused term costs nothing', () => {
  const requests: DiscoveryRequest[] = [
    { product: 'relatedKeywords', keyword: 'seed', limit: 10 },
    { product: 'keywordSuggestions', keyword: 'seed', limit: 10 },
    { product: 'keywordIdeas', keywords: ['seed', 'other'], limit: 10 },
  ]
  for (const request of requests) {
    const binding = discoveryOrder(request, { market: 'DE' }, 'de', tag)
    const { path: route, metadata: method } = products[request.product]
    const answer = (task: object, cost = 0.012, top: object = {}) =>
      read(
        JSON.stringify({
          status_code: 20000,
          cost,
          tasks_count: 1,
          tasks_error: 0,
          tasks: [
            {
              ...header,
              cost,
              path: ['v3', ...route.split('/')],
              data: { ...method, ...binding.sent },
              ...task,
            },
          ],
          ...top,
        }),
        binding,
      )
    const nothing = {
      location_code: null,
      language_code: null,
      total_count: 0,
      items_count: 0,
      items: null,
    }
    const located = { ...nothing, location_code: 2276, language_code: 'de', total_count: null }
    for (const task of [
      { result: [nothing] },
      { result: [{ ...nothing, total_count: null, items: [] }] },
      { result: [{ ...nothing, total_count: undefined }] },
      { result: [located] },
      { result_count: 0, result: null },
      { status_code: 40102, result_count: 0, result: null },
    ])
      assert.deepEqual(
        answer(task),
        {
          ok: true,
          costUsd: '0.012',
          rows: [],
          receipt: { provider: 'dataforseo', hash, usd: '0.012' },
        },
        request.product + JSON.stringify(task),
      )
    // Nothing found never bills rows, and no other market may hide behind it.
    for (const [task, cost] of [
      [{ result: [nothing] }, 0.01212],
      [{ result_count: 0, result: null }, 0.01212],
      [{ result: [{ ...nothing, items_count: 1 }] }, 0.012],
      [{ result: [{ ...nothing, location_code: 2840 }] }, 0.012],
      [{ result: [{ ...located, language_code: 'en' }] }, 0.012],
      [{ result: null }, 0.012],
      [{ status_code: 40601, result_count: 0, result: null }, 0.012],
    ] as const)
      assert.equal(answer(task, cost).ok, false, JSON.stringify(task))
    const refused = answer({ status_code: 40501, result_count: 0, result: null }, 0, { tasks_error: 1 })
    assert.deepEqual(refused, {
      ok: false,
      costUsd: '0',
      code: 40501,
      receipt: { provider: 'dataforseo', hash, usd: '0' },
    })
    // A refusal that names a price, and an error we do not know, stay open.
    for (const [code, cost] of [
      [40501, 0.012],
      [50000, 0],
    ] as const) {
      const open = answer({ status_code: code, result_count: 0, result: null }, cost, { tasks_error: 1 })
      assert.deepEqual([open.ok, open.costUsd], [false, null])
    }
    // One phrase without readable figures keeps the rest of a paid list.
    const item = (keyword: string, volume: number) => {
      const data = { keyword, keyword_info: { search_volume: volume } }
      return request.product === 'relatedKeywords' ? { keyword_data: data } : data
    }
    const mixed = answer({
      result: [{ ...group, items_count: 2, items: [item('good', 5), item('odd', -1)] }],
    })
    assert.ok(mixed.ok)
    assert.deepEqual(
      mixed.rows.map((r) => [r.phrase, r.stats?.volume ?? null]),
      [
        ['good', 5],
        ['odd', null],
      ],
    )
  }
})
