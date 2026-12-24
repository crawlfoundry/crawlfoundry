import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findReceipts, searchReceipts } from '@crawlfoundry/core/dataforseo'
import type { ProviderRequest } from '@crawlfoundry/core/providers'

const labs = 'dataforseo_labs/google/ranked_keywords/live'
const backlinks = 'backlinks/backlinks/live'
const overview = 'dataforseo_labs/google/keyword_overview/live'
const serp = 'serp/google/organic/task_post'
const tag = '11111111-2222-4333-a444-555555555555'
const hash = 'a'.repeat(64)
const id = '02101736-4426-0400-0000-aa6be17ce590'
const otherId = '02101805-1535-0269-0000-1cd9cc52e418'
const sentAt = Date.UTC(2026, 11, 10, 15, 36, 17)
const datetime_posted = '2026-12-10 15:36:16 +00:00'
const metadata = {
  api: 'dataforseo_labs',
  function: 'ranked_keywords',
  se_type: 'google',
  tag,
  target: 'example.org',
}
const record = { id, url: 'v3/' + labs, datetime_posted, status: '20000', cost: 0.01, metadata }

function page(api: string, result: unknown[]) {
  const ok = { status_code: 20000, cost: 0 }
  return JSON.stringify({
    ...ok,
    tasks_count: 1,
    tasks_error: 0,
    tasks: [{ ...ok, path: ['v3', api, 'id_list'], result_count: result.length, result }],
  })
}

await test('receipt lookup posts only the free metadata query and keeps exact billing tokens', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: sentAt + 1_000 })
  const requests: ProviderRequest[] = []
  const receipts = await findReceipts(
    (request) => {
      requests.push(request)
      return Promise.resolve(
        page(metadata.api, [
          { ...record, id: otherId, metadata: { ...metadata, tag: 'unrelated' } },
          record,
        ]).replaceAll('0.01', '0.020000000000000004'),
      )
    },
    labs,
    [tag],
    sentAt,
  )
  assert.deepEqual(requests, [
    {
      method: 'POST',
      url: 'https://api.dataforseo.com/v3/dataforseo_labs/id_list',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify([
        {
          datetime_from: '2026-12-10 15:34:17 +00:00',
          datetime_to: '2026-12-10 15:36:18 +00:00',
          limit: 1000,
          include_metadata: true,
        },
      ]),
    },
  ])
  assert.deepEqual(receipts, [{ id, tag, status: '20000', costUsd: '0.020000000000000004', metadata }])
})

await test('all supported paths match the provider API and function and preserve input order', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: sentAt + 61_000 })
  for (const [path, data] of [
    [backlinks, { api: 'backlinks', function: 'backlinks', tag }],
    [overview, { api: 'dataforseo_labs', function: 'keyword_overview', se_type: 'google', tag: hash }],
    [serp, { api: 'serp', function: 'task_post', se: 'google', se_type: 'organic', tag: hash }],
  ] as const) {
    const row = { ...record, status: 20000, url: 'v3/' + path, metadata: data }
    const second = { ...row, id: otherId, metadata: { ...data, tag: 'b'.repeat(64) }, status: '20100' }
    const result = await findReceipts(
      (request) => {
        if (request.url !== 'https://api.dataforseo.com/v3/' + data.api + '/id_list') throw Error()
        return Promise.resolve(page(data.api, [second, row]))
      },
      path,
      [data.tag, second.metadata.tag],
      sentAt,
    )
    assert.deepEqual(
      result?.map((r) => [r.id, r.status]),
      [
        [id, '20000'],
        [otherId, '20100'],
      ],
    )
  }
})

await test('a completed organic order can list the final read URL with the original submission metadata', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: sentAt + 601_000 })
  const posted = { api: 'serp', function: 'task_post', se: 'google', se_type: 'organic', tag: hash }
  const url = 'v3/serp/google/organic/task_get/advanced'
  const receipt = { ...record, url, metadata: posted }
  const read = (line: typeof receipt) =>
    findReceipts(
      (request) => {
        assert.equal(request.url, 'https://api.dataforseo.com/v3/serp/id_list')
        return Promise.resolve(page('serp', [line]))
      },
      serp,
      [hash],
      sentAt,
    )
  assert.equal((await read(receipt))?.[0]?.id, id)
  for (const change of [
    { url: url + '/' + id },
    { url: url.replace('organic', 'maps') },
    { status: '20100' },
    { metadata: { ...posted, function: 'task_get' } },
    { metadata: { ...posted, se_type: 'maps' } },
  ])
    assert.equal(await read({ ...receipt, ...change }), null)
})

await test('incomplete or ambiguous pages and mismatched evidence remain unresolved', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: sentAt + 121_000 })
  const raw = page(metadata.api, [record])
  let reads = 0
  const fixtures = [
    raw.replace('"result_count":1', '"result_count":2'),
    raw.replace('"cost":0,', '"cost":1,'),
    raw.replace('"status_code":20000', '"status_code":40000'),
    ...['20000.0', '2e4', '" 20000"', '"020000"', 'true', '60000'].map((value) =>
      raw.replace('"status":"20000"', '"status":' + value),
    ),
    raw.replace('"cost":0.01', '"cost":0.01,"cost":0.02'),
    raw.replace('0.01', '"0.01"'),
    raw.replace('0.01', '1e-2'),
    raw.replace('0.01', '0.0000000000000000001'),
    raw.replace('0.01', '-0.01'),
    raw.replace(datetime_posted, '2026-12-10 15:49:17 +00:00'),
    raw.replace('v3/' + labs, 'v3/' + overview),
    raw.replace('"google"', '"bing"'),
    raw.replace('"tag":"' + tag + '"', '"tag":12'),
    raw.replace('"function":"ranked_keywords"', '"function":"keyword_overview"'),
    page('backlinks', [record]),
    page(metadata.api, [record, { ...record, id: otherId }]),
    page(metadata.api, [record, { ...record, metadata: { ...metadata, tag: hash } }]),
    page(metadata.api, [
      record,
      ...Array.from({ length: 999 }, (_, i) => ({
        ...record,
        id: '02101736-4426-0400-0000-' + String(i).padStart(12, '0'),
        metadata: { ...metadata, tag: String(i) },
      })),
    ]),
  ]
  for (const fixture of fixtures) {
    t.mock.timers.tick(60_000)
    assert.equal(
      await findReceipts(
        () => {
          reads++
          return Promise.resolve(fixture)
        },
        labs,
        [tag],
        sentAt,
      ),
      null,
    )
  }
  assert.equal(reads, fixtures.length)
  const send = () => Promise.resolve(raw)
  assert.equal(await findReceipts(send, labs, [tag, hash], sentAt), null)
  assert.equal(await findReceipts(send, labs, [tag, tag], sentAt), null)
  assert.equal(await findReceipts(send, labs, [], sentAt), null)
  assert.equal(await findReceipts(send, labs, [tag], Number.NaN), null)
  assert.equal(await findReceipts(() => Promise.reject(new Error('private')), labs, [tag], sentAt), null)
})

await test('failed attempts count against the rolling limit per API without retrying paid calls', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: sentAt + 3_600_000 })
  let reads = 0
  const send = () => {
    reads++
    return Promise.resolve('invalid')
  }
  for (let i = 0; i < 10; i++) assert.equal(await findReceipts(send, labs, [tag], sentAt), null)
  t.mock.timers.tick(59_999)
  assert.equal(await findReceipts(send, overview, [hash], sentAt), null)
  assert.equal(reads, 10)
  assert.equal(await findReceipts(send, backlinks, [tag], sentAt), null)
  assert.equal(reads, 11)
  t.mock.timers.tick(1)
  assert.equal(await findReceipts(send, labs, [tag], sentAt), null)
  assert.equal(reads, 12)
})

await test('an overprecise SERP listing needs a matching final GET before assigning any cost', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: sentAt + 7_200_000 })
  const data = { api: 'serp', function: 'task_post', se: 'google', se_type: 'organic', tag: hash }
  const line = { ...record, url: 'v3/' + serp, metadata: data }
  const paid = '0.0014999999999999996'
  const calls: string[] = []
  async function check(amount: number, ref = id, status = '20000', errors = 0) {
    return findReceipts(
      (req) => {
        calls.push(req.method ?? '')
        if (req.method === 'POST')
          return Promise.resolve(page('serp', [{ ...line, status }]).replace('0.01', paid))
        assert.equal(
          req.url,
          'https://api.dataforseo.com/v3/serp/google/organic/task_get/advanced/' + id,
        )
        const ok = { status_code: 20000, cost: amount }
        return Promise.resolve(
          JSON.stringify({
            ...ok,
            tasks_count: 1,
            tasks_error: errors,
            tasks: [
              {
                ...ok,
                id: ref,
                result_count: 0,
                result: null,
                data: { ...data, function: 'task_get', language_code: 'de', keyword: 'garten' },
              },
            ],
          }),
        )
      },
      serp,
      [hash],
      sentAt,
    )
  }
  assert.equal((await check(0.0015))?.[0]?.costUsd, '0.0015')
  assert.equal(await check(0.0014), null)
  assert.equal(await check(0.0015, otherId), null)
  assert.equal(await check(0), null)
  assert.equal(await check(0.0015, id, '20000', 1), null)
  assert.equal(await check(0.0015, id, '20100'), null)
  assert.deepEqual(calls, [
    ...Array<string>(5)
      .fill('POST')
      .flatMap((v) => [v, 'GET']),
    'POST',
  ])
})

await test('delayed settlement checks the later price without extending the accepted submission window', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: sentAt + 86_500_000 })
  const posted = { api: 'serp', function: 'task_post', se: 'google', se_type: 'organic', tag: hash }
  const read = (at: string) =>
    findReceipts(
      ({ body }) => {
        const delayed = body?.includes('2026-12-11 15:36:17 +00:00')
        return Promise.resolve(
          page('serp', [
            {
              ...record,
              metadata: posted,
              datetime_posted: at,
              url: delayed ? 'v3/serp/google/organic/task_get/advanced' : 'v3/' + serp,
              status: delayed ? 20000 : 20100,
              cost: delayed ? 0.0042 : 0.00465,
            },
          ]),
        )
      },
      serp,
      [hash],
      sentAt,
      'settlement',
    )
  const result = await read(datetime_posted)
  assert.equal(result?.[0]?.status, '20000')
  assert.equal(result?.[0]?.costUsd, '0.0042')
  assert.equal(await read('2026-12-10 15:46:18 +00:00'), null)
})

// The rows an account posted, one list answer never has more than a thousand.
function longList(rows: { at: number; tag: string; id?: string }[]) {
  const state = { reads: 0, down: false }
  const stamp = (at: number) => new Date(at).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00'
  const lines = rows.map((row, i) => ({
    id: row.id ?? '02101736-4426-0400-0000-' + String(i).padStart(12, '0'),
    url: 'v3/' + serp,
    datetime_posted: stamp(row.at),
    status: '20100',
    cost: 0.0006,
    metadata: { api: 'serp', function: 'task_post', se: 'google', se_type: 'organic', tag: row.tag },
  }))
  const send = (request: ProviderRequest) => {
    state.reads++
    if (state.down) return Promise.reject(new Error('No connection'))
    const [range] = JSON.parse(request.body ?? '[]') as { datetime_from: string; datetime_to: string }[]
    assert.ok(range)
    const { datetime_from: from, datetime_to: to } = range
    const found = lines.filter((line) => line.datetime_posted >= from && line.datetime_posted <= to)
    return Promise.resolve(page('serp', found.slice(0, 1000)))
  }
  return { state, send }
}
const filler = (count: number, seconds: number) =>
  Array.from({ length: count }, (_, i) => ({ at: sentAt + (i % seconds) * 1000, tag: 'other-' + i }))

await test('a full receipt list is split until every part is complete', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: sentAt + 30 * 86_400_000 })
  const search = (list: ReturnType<typeof longList>, account: string, after = 0) =>
    searchReceipts(list.send, serp, [hash], sentAt, { account, after })
  const wanted = { at: sentAt + 1000, tag: hash, id }

  const list = longList([...filler(1500, 500), wanted])
  const found = await search(list, 'split')
  assert.equal(found.state, 'found')
  assert.equal(found.state === 'found' && found.receipts[0]?.id, id)
  assert.ok(list.state.reads > 1)

  // Read to its end, but without the tag.
  t.mock.timers.tick(60_000)
  assert.deepEqual(await search(longList(filler(1500, 500)), 'absent'), { state: 'missing' })

  // The same task or tag in two parts proves nothing.
  for (const [account, twin] of [
    ['same-tag', { at: sentAt + 499_000, tag: hash, id: otherId }],
    ['same-task', { at: sentAt + 499_000, tag: 'other', id }],
  ] as const) {
    t.mock.timers.tick(60_000)
    const twice = longList([...filler(1500, 500), wanted, twin])
    assert.deepEqual(await search(twice, account), { state: 'conflict' })
  }

  // One second with a thousand rows cannot be split any further.
  t.mock.timers.tick(60_000)
  const dense = longList([...filler(1100, 1), wanted])
  let state = 'unread'
  for (let i = 0; i < 3; i++) {
    state = (await search(dense, 'dense')).state
    t.mock.timers.tick(60_000)
  }
  assert.equal(state, 'unread')
})

await test('a long receipt list is read over several tries and again once a part is too old', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: sentAt + 60 * 86_400_000 })
  const list = longList([...filler(6000, 600), { at: sentAt + 599_000, tag: hash, id }])
  const search = (after = 0) =>
    searchReceipts(list.send, serp, [hash], sentAt, { account: 'long', after })
  // Ten reads a minute are not enough for the first try.
  assert.deepEqual(await search(), { state: 'unread' })
  assert.equal(list.state.reads, 10)
  t.mock.timers.tick(60_000)
  assert.equal((await search()).state, 'found')
  const complete = list.state.reads
  assert.ok(complete > 10 && complete <= 20)
  // Everything is known by now, unless the caller wants a newer reading.
  assert.equal((await search()).state, 'found')
  assert.equal(list.state.reads, complete)
  t.mock.timers.tick(60_000)
  await search(Date.now())
  assert.ok(list.state.reads > complete)

  t.mock.timers.tick(3_600_000)
  list.state.down = true
  assert.deepEqual(await search(), { state: 'unread' })
})
