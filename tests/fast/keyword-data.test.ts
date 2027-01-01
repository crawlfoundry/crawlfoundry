import { logOutput } from '@crawlfoundry/core/log'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { eligibleKeywords, Keyword, Results, Statistics } from '@crawlfoundry/contracts/keywords'
import {
  prepareKeywordData,
  type KeywordDataRequest,
  type KeywordDataTicket,
  type ProviderRequest,
} from '@crawlfoundry/core/providers'

const tag = '11111111-2222-4333-a444-555555555555'
const taskId = '99999999-1111-0000-0000-111111111111'
const nextId = '99999999-1111-0000-0000-222222222222'
const stamp = '2025-08-25 16:40:00 +00:00'
const at = Date.UTC(2025, 7, 25, 16, 40)
const stored = Keyword.parse({
  id: '11111111-2222-4333-a444-666666666666',
  phrase: 'Testbegriff',
  topic: 'private-topic',
  lists: ['private-list'],
  market: 'AT',
  language: 'de',
  device: 'mobile',
  engine: 'google',
  location: null,
  tracked: true,
  version: 2,
  source: 'manual',
  createdAt: at,
  updatedAt: at,
})
const another = Keyword.parse({
  ...stored,
  id: '11111111-2222-4333-a444-777777777777',
  phrase: 'Testfall',
})
const input: KeywordDataRequest = { kind: 'metrics', keywords: [stored], tag }
const serp: KeywordDataRequest = { ...input, kind: 'serp', depth: 10 }
const labs = 'https://api.dataforseo.com/v3/dataforseo_labs/google/keyword_overview/live'
const organic = 'https://api.dataforseo.com/v3/serp/google/organic/'
type Row = Record<string, unknown>
function posted(request: ProviderRequest) {
  assert.equal(request.method, 'POST')
  assert.deepEqual(request.headers, { 'content-type': 'application/json' })
  assert.ok(request.body)
  assert.doesNotMatch(request.body, /private-|11111111-2222/)
  return z.array(z.record(z.string(), z.unknown())).parse(JSON.parse(request.body))
}
function first<T>(rows: T[]) {
  const item = rows[0]
  assert.ok(item)
  return item
}
function envelope(tasks: Row[], cost = 0.01) {
  return JSON.stringify({
    status_code: 20000,
    cost,
    tasks_count: tasks.length,
    tasks_error: tasks.filter((t) => t.status_code !== 20000 && t.status_code !== 20100).length,
    tasks,
    debug: 'raw-secret',
  })
}
const metricInfo = {
  search_volume: 0,
  competition: 0.73,
  cpc: 1.75,
  last_updated_time: stamp,
  monthly_searches: [
    { year: 2025, month: 7, search_volume: 0 },
    { year: 2025, month: 3, search_volume: 12 },
  ],
}
const fields = { se_type: 'google', location_code: 2040, language_code: 'de' }
const row = {
  ...fields,
  keyword: 'testbegriff',
  keyword_info: metricInfo,
  keyword_properties: { keyword_difficulty: 0 },
  search_intent_info: { main_intent: 'informational' },
  serp_info: { url: 'https://private.internal/?key=raw-secret' },
}
function overview(data: Row, items: Row[]) {
  return {
    id: taskId,
    cost: 0.01,
    status_code: 20000,
    data: { api: 'dataforseo_labs', function: 'keyword_overview', se_type: 'google', ...data },
    result_count: 1,
    result: [{ ...fields, items_count: items.length, items }],
  }
}
function submitted(data: Row, id = taskId) {
  return {
    id,
    cost: 0.01,
    status_code: 20100,
    result_count: 0,
    result: null,
    data: { api: 'serp', function: 'task_post', se: 'google', se_type: 'organic', ...data },
  }
}
function organicRows(depth = 10) {
  return Array.from({ length: depth }, (_, i) => ({
    type: 'organic',
    rank_group: i + 1,
    rank_absolute: i + 2,
    url: 'https://pages.example/item/' + String(i + 1),
    // Public provider text: titles of the first 20 results and page 1 keep it.
    title: 'Provider title ' + String(i + 1),
    description: 'Provider snippet',
  }))
}
function results(items: Row[] = organicRows()) {
  return {
    type: 'organic',
    keyword: stored.phrase,
    language_code: 'de',
    location_code: 2040,
    datetime: stamp,
    spell: null,
    check_url: 'https://private.internal/?key=raw-secret',
    items_count: items.length,
    items,
  }
}

async function order(request = serp) {
  let body: Row = {}
  const batch = await prepareKeywordData(request).submit((sent) => {
    assert.equal(sent.url, organic + 'task_post')
    body = first(posted(sent))
    return Promise.resolve(envelope([submitted(body)]))
  })
  const item = first(batch.items)
  assert.equal(item.state, 'pending')
  assert.ok(item.ticket)
  assert.deepEqual(item.ticket, { tag: body.tag, id: stored.id, taskId, costUsd: '0.01' })
  const saved = item.ticket
  const get = (value: Row = results()) => ({
    ...submitted(body),
    status_code: 20000,
    result_count: 1,
    result: [value],
    data: { ...submitted(body).data, function: 'task_get' },
  })
  const poll = (task: Row, ticket: KeywordDataTicket = saved) =>
    prepareKeywordData(request).poll((sent) => {
      assert.deepEqual(sent, { method: 'GET', url: organic + 'task_get/advanced/' + taskId })
      return Promise.resolve(envelope([task]))
    }, ticket)
  return { body, saved, get, poll }
}

await test('preparation rejects unsupported scope and paid modifiers before I/O', () => {
  const keywords = Array.from({ length: 101 }, (_, index) =>
    Keyword.parse({
      ...stored,
      id: '11111111-2222-4333-a444-' + String(index).padStart(12, '0'),
      phrase: 'Test ' + String(index),
    }),
  )
  const hundred = keywords.slice(0, 100)
  assert.equal(prepareKeywordData({ ...input, keywords: hundred }).tags.length, 100)
  assert.equal(
    new Set(prepareKeywordData({ ...serp, keywords: hundred }).tags.map((item) => item.tag)).size,
    100,
  )
  const unsupported: KeywordDataRequest[] = [
    { ...input, tag: 'private-list' },
    { ...input, keywords: [] },
    { ...input, depth: 10 },
    { ...input, keywords: [stored, stored] },
    { ...input, keywords: [stored, { ...another, phrase: ' TESTBEGRIFF ' }] },
    { ...input, keywords: [stored, { ...another, language: 'en' }] },
    { ...input, keywords: [stored, { ...another, market: 'DE' }] },
    { ...input, keywords: [{ ...stored, location: 'City' }] },
    { ...serp, keywords: [{ ...stored, location: '20,10,200' }] },
    { ...input, keywords: [{ ...stored, phrase: 'a'.repeat(81) }] },
    { ...input, keywords: [{ ...stored, phrase: 'aa '.repeat(11) }] },
    { ...input, keywords },
    { ...serp, keywords },
    { ...serp, kind: 'tracking', keywords: [{ ...stored, tracked: false }] },
    ...['site:example.org', 'query FiLeTyPe :pdf', 'intext：term', 'allin\u200Btitle:foo'].map(
      (phrase) => ({ ...serp, keywords: [{ ...stored, phrase }] }),
    ),
  ]
  for (const item of unsupported) assert.throws(() => prepareKeywordData(item), { issue: 'invalid' })
})

await test('one market-specific overview batch keeps cost precision, real zeros and genuine missing months', async () => {
  const third = Keyword.parse({
    ...another,
    id: '11111111-2222-4333-a444-888888888888',
    phrase: 'Weiterer Test',
  })
  const plan = prepareKeywordData({ ...input, keywords: [stored, another, third] })
  assert.equal(new Set(plan.tags.map((item) => item.tag)).size, 1)
  assert.deepEqual(
    plan.tags.map((item) => item.id),
    [stored.id, another.id, third.id],
  )
  let calls = 0
  const amount = '0.010000000000000019'
  const result = await plan.submit((request) => {
    calls++
    assert.equal(request.url, labs)
    const data = first(posted(request))
    assert.deepEqual(data, {
      keywords: ['Testbegriff', 'Testfall', 'Weiterer Test'],
      language_code: 'de',
      location_code: 2040,
      tag: first(plan.tags).tag,
      include_clickstream_data: false,
    })
    const response = overview(data, [
      { ...fields, keyword: another.phrase, keyword_info: { search_volume: 10 } },
      row,
    ])
    return Promise.resolve(envelope([response]).replaceAll('"cost":0.01', '"cost":' + amount))
  })
  assert.equal(calls, 1)
  assert.equal(result.costUsd, amount)
  assert.deepEqual(
    result.items.map((item) => [item.id, item.state, item.ticket?.taskId, item.ticket?.costUsd]),
    [
      [stored.id, 'complete', taskId, amount],
      [another.id, 'partial', taskId, amount],
      [third.id, 'empty', taskId, amount],
    ],
  )
  assert.equal(first(result.items).observedAt, at)
  assert.deepEqual(Statistics.parse(first(result.items).metrics), {
    volume: 0,
    competition: 73,
    difficulty: 0,
    cpc: { currency: 'USD', minor: 175 },
    intent: 'informational',
    trend: [
      { month: '2025-03-01', volume: 12 },
      { month: '2025-07-01', volume: 0 },
    ],
  })
  assert.deepEqual(result.items[1]?.metrics, {
    volume: 10,
    difficulty: null,
    cpc: null,
    intent: null,
    competition: null,
    trend: [],
  })
  assert.equal(result.items[2]?.metrics, undefined)
  assert.doesNotMatch(JSON.stringify(result), /raw-secret|private|Testbegriff|Testfall|Weiterer Test/)
  await assert.rejects(
    plan.submit(() => {
      calls++
      return Promise.resolve('')
    }),
    { issue: 'invalid' },
  )
  assert.equal(calls, 1)
})

await test('literal plus and percent survive the task encoding and display metrics use decimal rounding', async () => {
  const phrase = 'C++ 100%'
  const target = { ...stored, phrase }
  const response = await prepareKeywordData({ ...input, keywords: [target] }).submit((request) => {
    const data = first(posted(request))
    assert.deepEqual(data.keywords, ['C%2B%2B 100%25'])
    const result = overview(data, [
      {
        ...row,
        keyword: phrase.toLowerCase(),
        keyword_info: { ...metricInfo, cpc: 1.005, competition: 0.145 },
      },
    ])
    return Promise.resolve(envelope([result]))
  })
  const reading = first(response.items)
  assert.equal(reading.state, 'complete')
  assert.equal(reading.metrics?.competition, 15)
  assert.equal(reading.metrics?.cpc?.minor, 101)
  const { body, poll, get } = await order({ ...serp, keywords: [target] })
  assert.equal(body.keyword, 'C%2B%2B 100%25')
  const result = await poll(get({ ...results(), keyword: phrase }))
  assert.equal(first(result.items).state, 'complete')
  assert.equal(first(result.items).urlsReduced, undefined)
})

await test('market targets are explicit and unknown or contradictory rows are never reassigned', async () => {
  const locations = {
    ...{ DE: 2276, AT: 2040, CH: 2756, GB: 2826, US: 2840, CA: 2124, AU: 2036, IE: 2372 },
    ...{ FR: 2250, ES: 2724, IT: 2380, NL: 2528, BE: 2056, PT: 2620 },
  }
  for (const key of Object.keys(locations)) {
    const market = Keyword.shape.market.parse(key)
    const task = prepareKeywordData({ ...input, keywords: [{ ...stored, market, language: 'en' }] })
    const result = await task.submit((request) => {
      const data = first(posted(request))
      assert.equal(data.location_code, locations[market])
      assert.equal(data.language_code, 'en')
      const response = overview(data, [row])
      return Promise.resolve(
        envelope([
          {
            ...response,
            result: [{ ...response.result[0], language_code: 'en', location_code: locations[market] }],
          },
        ]),
      )
    })
    assert.equal(first(result.items).state, 'failed')
  }
  for (const items of [
    [{ ...row, keyword: 'foreign-keyword' }],
    [row, row],
    [{ ...row, location_code: null }],
    [{ ...row, language_code: 'en' }],
    [{ ...row, se_type: 'bing' }],
  ]) {
    const value = await prepareKeywordData(input).submit((req) =>
      Promise.resolve(envelope([overview(first(posted(req)), items)])),
    )
    assert.equal(first(value.items).state, 'failed')
    assert.doesNotMatch(JSON.stringify(value), /foreign-keyword|raw-secret/)
  }
})

await test('an empty overview still needs a bound market, counts and base charge', async () => {
  const read = async (result: unknown, result_count = 1, cost = 0.01) => {
    const response = await prepareKeywordData(input).submit((req) => {
      const task = overview(first(posted(req)), [])
      return Promise.resolve(envelope([{ ...task, cost, result_count, result }], cost))
    })
    return first(response.items).state
  }
  const empty = { ...fields, total_count: null, items_count: 0, items: null }
  const missing = { ...empty, location_code: null, language_code: null }
  for (const group of [empty, missing]) {
    assert.equal(await read([group]), 'empty')
    assert.equal(await read([group], 1, 0.01212), 'failed')
    assert.equal(await read([{ ...group, items_count: 1 }]), 'failed')
  }
  assert.equal(await read([{ ...empty, location_code: 2276 }]), 'failed')
  assert.equal(await read([{ ...empty, items_count: 1, items: [row] }]), 'complete')
  assert.equal(await read([{ ...missing, items_count: 1, items: [row] }]), 'failed')
  for (const result of [null, [], undefined]) {
    assert.equal(await read(result, 0), 'empty')
    assert.equal(await read(result, 1), 'acceptance_unknown')
  }
})

await test('malformed measurements do not become zeroes or duplicate months', async () => {
  for (const info of [
    { competition: 40 },
    { search_volume: -1 },
    { cpc: 1000001 },
    { search_volume: '2' },
    { monthly_searches: [...metricInfo.monthly_searches, ...metricInfo.monthly_searches] },
    { monthly_searches: [{ month: 10, year: 2025, search_volume: 0 }] },
    { last_updated_time: '2025-02-31 01:00:00 +00:00' },
  ]) {
    const response = await prepareKeywordData(input).submit((req) =>
      Promise.resolve(
        envelope([overview(first(posted(req)), [{ ...row, keyword_info: { ...metricInfo, ...info } }])]),
      ),
    )
    assert.equal(first(response.items).state, 'partial')
    assert.equal(first(response.items).metrics, undefined)
  }
})

await test('SERP task IDs are associated by tag, not response order, before any GET', async () => {
  const plan = prepareKeywordData({
    ...serp,
    keywords: [stored, { ...another, device: 'desktop', language: 'en', market: 'GB' }],
  })
  const calls: string[] = []
  const batch = await plan.submit((request) => {
    calls.push(request.url)
    const body = posted(request)
    const a = first(body)
    const b = first(body.slice(1))
    assert.deepEqual(a, {
      keyword: 'Testbegriff',
      location_code: 2040,
      language_code: 'de',
      device: 'mobile',
      depth: 10,
      max_crawl_pages: 1,
      tag: a.tag,
      priority: 1,
      resolve_goto_urls: true,
      resolve_poisoned_results: false,
      load_async_ai_overview: false,
    })
    assert.deepEqual(b, {
      ...a,
      tag: b.tag,
      keyword: another.phrase,
      location_code: 2826,
      language_code: 'en',
      device: 'desktop',
    })
    assert.notEqual(a.tag, b.tag)
    return Promise.resolve(envelope([submitted(b, nextId), submitted(a)], 0.02))
  })
  assert.deepEqual(calls, [organic + 'task_post'])
  assert.equal(batch.costUsd, '0.02')
  assert.deepEqual(
    batch.items.map((item) => [item.id, item.state, item.ticket?.taskId]),
    [
      [stored.id, 'pending', taskId],
      [another.id, 'pending', nextId],
    ],
  )
})

await test('tracking accepts only a complete verified organic order and safely reduces URLs', async () => {
  const { body, get, poll } = await order({ ...serp, kind: 'tracking', depth: 100 })
  assert.equal(body.max_crawl_pages, 10)
  assert.equal(body.priority, 1)
  assert.equal(body.resolve_goto_urls, true)
  const pages = organicRows(100)
  assert.ok(pages[4])
  pages[4].url = 'https://shop.example/shop?key=raw-secret#details'
  const result = await poll(
    get(results([{ type: 'paid', rank_absolute: 1, url: 'https://private.internal/' }, ...pages])),
  )
  const value = first(result.items)
  assert.equal(value.state, 'complete')
  assert.equal(value.observedAt, at)
  assert.equal(value.urlsReduced, true)
  const ranking = Results.parse(value.serp)
  assert.equal(ranking.depth, 100)
  assert.equal(ranking.results.length, 100)
  assert.deepEqual(ranking.results[4], {
    organic: 5,
    absolute: 6,
    title: 'Provider title 5',
    url: 'https://shop.example/shop',
  })
  // Titles stop after position 20.
  assert.equal(ranking.results[19]?.title, 'Provider title 20')
  assert.equal(ranking.results[20]?.title, null)
  assert.equal(ranking.results[99]?.absolute, 101)
  assert.doesNotMatch(JSON.stringify(result), /raw-secret|private|details|Testbegriff/)
})

await test('a capped, contiguous search page proves only its organic depth', async () => {
  const { get, poll } = await order()
  const pages = organicRows(8).map((item) => ({ ...item, page: 1, domain: 'pages.example' }))
  const firstItem = {
    ...first(pages),
    url: 'https://pages.example/item/9876543210987654/?key=raw-secret',
  }
  const page = (firstRow: Row, count = 1) => ({
    ...results([{ type: 'images', rank_absolute: 1, page: 1 }, firstRow, ...pages.slice(1)]),
    pages_count: count,
  })
  const item = first((await poll(get(page(firstItem)))).items)
  assert.equal(item.state, 'partial')
  assert.equal(item.serp?.depth, 8)
  assert.equal(item.serp?.results.length, 8)
  assert.equal(item.serp?.results[0]?.url, 'https://pages.example/item/9876543210987654/')
  assert.equal(item.urlsReduced, true)
  assert.doesNotMatch(JSON.stringify(item), /raw-secret/)
  for (const bad of [
    page(firstItem, 2),
    ...[{ page: 2 }, { page: undefined }, { rank_group: 2 }].map((change) =>
      page({ ...firstItem, ...change }),
    ),
  ]) {
    const missing = first((await poll(get(bad))).items)
    assert.notEqual(missing.state, 'complete')
    assert.equal(missing.serp, undefined)
  }
  // Digit ids are ordinary paths since rule set 7, so the indexed host no longer
  // has to vouch for them. Sensitive segments and long tokens keep the host only.
  for (const url of [
    'https://pages.example/token/9876543210987654/',
    'https://pages.example/item/9876543210987654/token',
    'https://pages.example/item/' + 'abc9876543210987654'.repeat(3) + '/',
  ]) {
    const kept = first((await poll(get(page({ ...firstItem, url })))).items)
    // Eight results on one page never end a list. They count to their last place.
    assert.equal(kept.state, 'partial')
    assert.equal(kept.serp?.depth, 8)
    assert.equal(kept.serp?.results[0]?.url, 'https://pages.example/')
    assert.equal(kept.serp?.results[0]?.cut, true)
  }
})

await test('an unpublishable path keeps the place and the host, never the path', async () => {
  const { get, poll } = await order({ ...serp, depth: 100 })
  const rows = organicRows(26).map((item, i) => ({
    ...item,
    page: Math.floor(i / 10) + 1,
    ...(i === 4 && { url: 'https://shop.example/token/secret', domain: 'shop.example' }),
  }))
  const item = first((await poll(get({ ...results(rows), pages_count: 3 }))).items)
  assert.equal(item.state, 'complete')
  assert.equal(item.serp?.results.length, 26)
  assert.deepEqual(item.serp?.results[4], {
    organic: 5,
    absolute: 6,
    url: 'https://shop.example/',
    title: 'Provider title 5',
    cut: true,
  })
  assert.equal(item.serp?.results[3]?.cut, undefined)
  const shown = item.serp?.page?.find((e) => e.organic === 5)
  assert.deepEqual([shown?.host, shown?.url], ['shop.example', null])
  assert.doesNotMatch(JSON.stringify(item), /secret|token/)
})

await test('an unsafe later URL keeps its place as unknown and every result around it', async () => {
  const { get, poll } = await order({ ...serp, depth: 100 })
  const rows = organicRows(26).map((item, i) => ({
    ...item,
    page: Math.floor(i / 10) + 1,
    ...(i === 17 && { url: 'https://private.lan/token/secret' }),
  }))
  const item = first((await poll(get({ ...results(rows), pages_count: 3 }))).items)
  assert.equal(item.state, 'complete')
  assert.equal(item.urlsReduced, true)
  assert.equal(item.serp?.depth, 100)
  assert.deepEqual(item.serp?.unknown, [18])
  assert.equal(item.serp?.results.length, 25)
  assert.equal(
    item.serp?.results.some((row) => row.organic === 18),
    false,
  )
  assert.equal(item.serp?.results.at(-1)?.organic, 26)
  assert.equal(item.serp?.ended, true)
  assert.equal(item.serp?.features, undefined)
  assert.doesNotMatch(JSON.stringify(item), /secret|token/)
  const broken = rows.map((row, i) => (i === 4 ? { ...row, rank_absolute: 1 } : row))
  assert.equal(first((await poll(get({ ...results(broken), pages_count: 3 }))).items).serp, undefined)
})

await test('a deep search that ends early is checked to the ordered depth', async () => {
  // The live case: 27 organic results on three of ten ordered pages.
  const { get, poll } = await order({ ...serp, depth: 100 })
  const rows = organicRows(27).map((item, i) => ({
    ...item,
    page: Math.floor(i / 10) + 1,
    domain: 'pages.example',
  }))
  const ended = first((await poll(get({ ...results(rows), pages_count: 3 }))).items)
  assert.equal(ended.state, 'complete')
  assert.deepEqual([ended.serp?.depth, ended.serp?.ended, ended.serp?.results.length], [100, true, 27])
  assert.ok(Results.safeParse(ended.serp).success)
  // All ten pages crawled, or a missing page: no proof of the end.
  for (const value of [
    { ...results(rows), pages_count: 10 },
    { ...results(rows.slice(0, 20)), pages_count: 3 },
  ]) {
    const item = first((await poll(get(value))).items)
    assert.notEqual(item.state, 'complete')
    assert.equal(item.serp?.ended, undefined)
  }
})

// A list of 30 can also be one the supplier delivered short. Only a last page
// clearly shorter than every page before it proves the end of the results.
await test('ten results on the last page never prove the end of the list', async () => {
  const { get, poll } = await order({ ...serp, kind: 'tracking', depth: 100 })
  const listed = async (pages: number[]) => {
    let place = 0
    const rows = pages.flatMap((hits, page) =>
      hits
        ? Array.from({ length: hits }, () => ({ ...organicRows(++place).at(-1)!, page: page + 1 }))
        : [{ type: 'video', page: page + 1, rank_group: 1, rank_absolute: place + 5 }],
    )
    const read = first((await poll(get({ ...results(rows), pages_count: pages.length }))).items)
    return [read.state, read.serp?.depth, read.serp?.ended]
  }
  assert.deepEqual(await listed([10, 10, 10]), ['partial', 30, undefined])
  assert.deepEqual(await listed([10, 10, 7]), ['complete', 100, true])
  assert.deepEqual(await listed([10, 10, 8]), ['partial', 28, undefined])
  assert.deepEqual(await listed([7, 10, 7]), ['partial', 24, undefined])
  assert.deepEqual(await listed([10, 7, 5]), ['complete', 100, true])
  assert.deepEqual(await listed([10, 10, 0]), ['complete', 100, true])
})

await test('complete pages with too few results are marked, a missing page is not', async () => {
  const { get, poll } = await order({ ...serp, kind: 'tracking', depth: 10 })
  const read = async (hits: number, pages: number) => {
    const rows = organicRows(hits).map((item) => ({ ...item, page: 1 }))
    return first((await poll(get({ ...results(rows), pages_count: pages }))).items).serp
  }
  const eight = await read(8, 1)
  assert.deepEqual([eight?.depth, eight?.whole, eight?.ended], [8, true, undefined])
  assert.ok(Results.safeParse(eight).success)
  assert.equal(Results.safeParse({ ...eight, ended: true }).success, false)
  assert.equal((await read(10, 1))?.whole, undefined)

  const deep = await order({ ...serp, kind: 'tracking', depth: 30 })
  const rows = organicRows(18).map((item, i) => ({ ...item, page: i < 9 ? 1 : 2 }))
  const short = first((await deep.poll(deep.get({ ...results(rows), pages_count: 2 }))).items)
  assert.equal(short.serp?.whole, undefined)
})

await test('the optional redirect receipt cannot contradict the organic task', async () => {
  for (const flag of [undefined, true, false]) {
    const batch = await prepareKeywordData(serp).submit((sent) => {
      const body = { ...first(posted(sent)), resolve_goto_urls: flag }
      return Promise.resolve(envelope([submitted(body)]))
    })
    assert.equal(first(batch.items).state, flag === false ? 'acceptance_unknown' : 'pending')
  }
})

await test('a protected request accepts a receipt with or without the flag, an old one only without it', async () => {
  const accepts = async (protect: boolean, flag: boolean | undefined) => {
    const batch = await prepareKeywordData({ ...serp, ...(protect && { protect: true }) }).submit(
      (sent) => {
        const body = { ...first(posted(sent)) }
        if (flag === undefined) delete body.resolve_poisoned_results
        else body.resolve_poisoned_results = flag
        return Promise.resolve(envelope([submitted(body)]))
      },
    )
    return first(batch.items).state
  }
  assert.equal(await accepts(true, true), 'pending')
  assert.equal(await accepts(true, undefined), 'pending')
  assert.equal(await accepts(true, false), 'acceptance_unknown')
  assert.equal(await accepts(false, false), 'pending')
  assert.equal(await accepts(false, true), 'acceptance_unknown')
})

await test('one purchase keeps every element type, feature hosts and page 1', async () => {
  const { get, poll } = await order()
  const rows = organicRows(10).map((item) => ({ ...item, page: 1, domain: 'pages.example' }))
  const value = {
    ...results([
      {
        type: 'ai_overview',
        rank_absolute: 1,
        page: 1,
        references: [
          { domain: 'rival.example', url: 'https://rival.example/a' },
          { domain: 'own.example', url: 'https://own.example/b' },
        ],
      },
      {
        type: 'featured_snippet',
        rank_absolute: 2,
        page: 1,
        domain: 'rival.example',
        url: 'https://rival.example/snippet',
        title: 'Snippet title',
        description: 'x'.repeat(400),
      },
      {
        type: 'local_pack',
        rank_absolute: 3,
        page: 1,
        domain: 'maps.example',
        url: 'https://maps.example/',
      },
      { type: 'unknown_widget', rank_absolute: 4, page: 1 },
      ...rows.map((row, i) => ({ ...row, rank_absolute: i + 5, links: i === 0 ? [{}] : undefined })),
      { type: 'people_also_ask', rank_absolute: 15, page: 2 },
    ]),
    item_types: [
      'ai_overview',
      'featured_snippet',
      'local_pack',
      'organic',
      'people_also_ask',
      'unknown_widget',
    ],
  }
  const item = first((await poll(get(value))).items)
  const serp = Results.parse(item.serp)
  assert.deepEqual(serp.types, [
    'ai_overview',
    'featured_snippet',
    'people_also_ask',
    'local_pack',
    'sitelinks',
  ])
  assert.deepEqual(serp.hosts, {
    ai: ['rival.example', 'own.example'],
    snippet: ['rival.example'],
    local: ['maps.example'],
  })
  // Page 1 in order, the page-2 element left out, texts cut to 300 characters.
  assert.deepEqual(
    serp.page?.map((e) => [e.type, e.absolute, e.organic]),
    [
      ['ai_overview', 1, null],
      ['featured_snippet', 2, null],
      ['local_pack', 3, null],
      ['unknown_widget', 4, null],
      ...rows.map((_, i) => ['organic', i + 5, i + 1]),
    ],
  )
  assert.equal(serp.page?.[1]?.text?.length, 300)
  assert.equal(serp.page?.[1]?.host, 'rival.example')
  assert.equal(serp.page?.[4]?.title, 'Provider title 1')
  // A type list without known features is a known empty page. Without a
  // type list and without a known type the page stays unknown.
  const only = { ...results(rows), item_types: ['organic'] }
  assert.deepEqual(Results.parse(first((await poll(get(only))).items).serp).types, [])
  assert.equal(Results.parse(first((await poll(get(results(rows)))).items).serp).types, undefined)
})

await test('SERP never persists a shortened or gapped ranking as a loss', async (t) => {
  const events: string[] = []
  t.mock.method(logOutput, 'write', (line: string) => void events.push(line))
  const { get, poll } = await order()
  for (const rows of [
    organicRows(9),
    organicRows().slice(1),
    [
      ...organicRows(),
      { type: 'organic', rank_group: null, rank_absolute: 20, url: 'https://pages.example/missing' },
    ],
    ...[{ rank_group: 2 }, { rank_absolute: 0 }, { rank_absolute: 3 }, { rank_group: null }].map(
      (change) => [{ ...first(organicRows()), ...change }, ...organicRows().slice(1)],
    ),
  ]) {
    const batch = await poll(get(results(rows)))
    assert.equal(first(batch.items).state, 'partial')
    assert.equal(first(batch.items).serp, undefined)
    assert.doesNotMatch(JSON.stringify(batch), /secret|token|private/)
  }
  const rows = organicRows().map((item) => ({ ...item, url: 'https://private.lan/path' }))
  const hidden = first((await poll(get(results(rows)))).items)
  assert.equal(hidden.state, 'complete')
  assert.deepEqual(
    hidden.serp?.unknown,
    rows.map((row) => row.rank_group),
  )
  assert.deepEqual(hidden.serp?.results, [])
  assert.doesNotMatch(JSON.stringify(hidden), /secret|token|private/)
  assert.ok(!events.some((s) => s.includes('result_url')))
  assert.ok(events.some((s) => s.includes('rank_sequence')))
  assert.doesNotMatch(events.join(''), /secret|token|private|pages\.example/)
})

await test('a page of redirects keeps the overview and related searches without guessing owners', async () => {
  const { get, poll } = await order()
  const rows = organicRows().map((item) => ({
    ...item,
    url: '/url?q=opaque',
    domain: 'shop.example',
    website_name: 'Shop',
    breadcrumb: 'https://shop.example › blog',
  }))
  const page = results([
    {
      type: 'ai_overview',
      rank_absolute: 1,
      items: [{ type: 'ai_overview_element', text: 'Ein Gartenhaus braucht ein Fundament.' }],
    },
    ...rows,
    { type: 'related_searches', rank_absolute: 12, items: ['Gartenhaus bauen'] },
  ])
  const item = first((await poll(get(page))).items)
  assert.equal(item.state, 'complete')
  assert.deepEqual(
    item.serp?.unknown,
    rows.map((row) => row.rank_group),
  )
  assert.deepEqual(item.serp?.results, [])
  assert.deepEqual(item.serp?.related, ['Gartenhaus bauen'])
  assert.match(item.serp?.overview?.response ?? '', /Fundament/)
  assert.doesNotMatch(JSON.stringify(item), /shop\.example|opaque/)
})

await test('an unreadable address keeps its place as unknown, never its text', async () => {
  const { get, poll } = await order()
  for (const url of [
    'http://127.0.0.1/',
    'https://private.lan/path',
    'https://a.internal',
    'https://acct:secrets@pages.example/',
    'javascript:void(0)',
  ]) {
    const rows = [{ ...first(organicRows()), url }, ...organicRows().slice(1)]
    const item = first((await poll(get(results(rows)))).items)
    assert.equal(item.state, 'complete')
    assert.equal(item.serp?.depth, 10)
    assert.deepEqual(item.serp?.unknown, [1])
    assert.deepEqual(
      item.serp?.results.map((row) => row.organic),
      [2, 3, 4, 5, 6, 7, 8, 9, 10],
    )
    assert.doesNotMatch(JSON.stringify(item), /127\.0|internal|secret|private|javascript/)
  }
})

await test('a corrected search is kept and names the phrase that was searched', async () => {
  const { get, poll } = await order()
  const spell = { type: 'showing_results_for', keyword: 'foreign-keyword' }
  const item = first((await poll(get({ ...results(), spell }))).items)
  assert.equal(item.state, 'complete')
  assert.deepEqual(item.serp?.searched, { kind: 'replaced', phrase: 'foreign-keyword' })
})

await test('mismatched responses never establish a measurement', async () => {
  const { get, poll } = await order()
  const base = get()
  for (const task of [
    { ...base, id: nextId },
    ...[
      { device: 'desktop' },
      { depth: 100 },
      { language_code: 'en' },
      { tag: 'a'.repeat(64) },
      { keyword: 'foreign-keyword' },
      { se: 'bing' },
    ].map((data) => ({ ...base, data: { ...base.data, ...data } })),
    ...[
      { keyword: 'foreign-keyword' },
      { type: 'paid' },
      { location_code: 2276 },
      { language_code: 'en' },
      { device: 'desktop' },
      { datetime: 'wrong' },
    ].map((data) => get({ ...results(), ...data })),
  ]) {
    const batch = await poll(task)
    assert.equal(first(batch.items).state, 'failed')
    assert.equal(first(batch.items).serp, undefined)
    assert.doesNotMatch(JSON.stringify(batch), /foreign-keyword|raw-secret/)
  }
})

await test('polling preserves acceptance across a worker restart and validates the exact saved ticket before I/O', async () => {
  const { saved, get, poll } = await order()
  let calls = 0
  const broken = () => {
    calls++
    return Promise.reject(new Error('raw-secret'))
  }
  const plan = prepareKeywordData(serp)
  const batch = await plan.poll(broken, saved)
  assert.deepEqual(batch, { costUsd: null, items: [{ id: stored.id, ticket: saved, state: 'pending' }] })
  for (const altered of [
    { taskId: '../../other' },
    { id: another.id },
    { tag: 'a'.repeat(64) },
    { costUsd: '1e2' },
  ]) {
    await assert.rejects(plan.poll(broken, { ...saved, ...altered }), { issue: 'invalid' })
  }
  for (const changed of [
    input,
    { ...serp, tag: stored.id },
    { ...serp, depth: 100 } as const,
    { ...serp, keywords: [{ ...stored, market: 'DE' }] } as const,
  ]) {
    await assert.rejects(prepareKeywordData(changed).poll(broken, saved), { issue: 'invalid' })
  }
  assert.equal(calls, 1)
  for (const [code, state] of [
    [20100, 'pending'],
    [40601, 'pending'],
    [40602, 'pending'],
    [40102, 'empty'],
    [40106, 'partial'],
    [40103, 'failed'],
  ] as const) {
    const result = await poll({ ...get(), status_code: code, result_count: 0, result: null })
    assert.deepEqual(result.items, [{ id: stored.id, ticket: saved, state }])
  }
  assert.equal(first((await poll(get(results([])))).items).state, 'empty')
  for (const items of [[], organicRows()]) {
    const answer = await poll(get({ ...results(items), total_count: null }))
    assert.equal(first(answer.items).state, items.length ? 'complete' : 'empty')
  }
})

await test('the original tag survives a lost POST and maps to the same target after resumption', async () => {
  const plan = prepareKeywordData({ ...serp, keywords: [stored, another] })
  const saved = plan.tags
  let delivered: unknown[] = []
  const response = await plan.submit((request) => {
    delivered = posted(request).map((t) => t.tag)
    return Promise.reject(new Error('connection lost'))
  })
  assert.deepEqual(
    delivered,
    saved.map((t) => t.tag),
  )
  assert.equal(first(response.items).state, 'acceptance_unknown')
  assert.deepEqual(prepareKeywordData(serp).tags, [first(saved)])
  assert.notDeepEqual(prepareKeywordData({ ...serp, depth: 100 }).tags, [first(saved)])
  assert.notDeepEqual(prepareKeywordData({ ...serp, kind: 'tracking' }).tags, [first(saved)])
  assert.notDeepEqual(prepareKeywordData({ ...serp, tag: stored.id }).tags, [first(saved)])
  assert.doesNotMatch(JSON.stringify(saved), /Testfall|Testbegriff|private-list|private-topic/)
})

await test('an open order with a decomposed umlaut keeps its tags and sends the composed form', async () => {
  const phrase = 'Mu\u0308ller'
  const old = Keyword.parse({ ...stored, phrase })
  assert.equal(old.phrase, phrase)
  const plan = prepareKeywordData({ ...serp, keywords: [old] })
  // The tag is made of the stored text. A changed text would lose the paid result.
  const composed = { ...old, phrase: phrase.normalize('NFC') }
  assert.notDeepEqual(plan.tags, prepareKeywordData({ ...serp, keywords: [composed] }).tags)
  let sent: Row | undefined
  await plan.submit((request) => {
    sent = first(posted(request))
    return Promise.reject(new Error('connection lost'))
  })
  assert.equal(sent?.keyword, 'M\u00fcller')
  assert.equal(sent.tag, first(plan.tags).tag)
})

await test('a malformed or ambiguous POST is never retried, trusted as free or reflected into responses', async () => {
  const responses = [
    () => Promise.reject(new Error('raw-secret')),
    () => Promise.resolve('not JSON'),
    ...['-0.01', '1e-2', '"0.01"', '0.1111111111111111111', 'null'].map(
      (cost) => (request: ProviderRequest) =>
        Promise.resolve(
          envelope([submitted(first(posted(request)))]).replaceAll('"cost":0.01', '"cost":' + cost),
        ),
    ),
    ...[{ status_code: 50000 }, { id: 'invalid' }, { data: { tag: 'bad' } }, { status_code: 40501 }].map(
      (change) => (request: ProviderRequest) =>
        Promise.resolve(envelope([{ ...submitted(first(posted(request))), ...change }])),
    ),
  ]
  for (const transport of responses) {
    let calls = 0
    const batch = await prepareKeywordData(serp).submit((req) => {
      calls++
      return transport(req)
    })
    assert.equal(calls, 1)
    assert.equal(batch.costUsd, null)
    assert.equal(first(batch.items).state, 'acceptance_unknown')
    assert.doesNotMatch(JSON.stringify(batch), /raw-secret|not JSON|invalid/)
  }
})

await test('known refusals, omitted tasks and duplicate tickets remain isolated in a batch', async () => {
  const multi = { ...serp, keywords: [stored, another] }
  for (const variant of ['rejected', 'omitted', 'duplicate-id', 'duplicate-tag', 'bad-cost']) {
    const batch = await prepareKeywordData(multi).submit((request) => {
      const body = posted(request)
      const a = submitted(first(body))
      const b = submitted(first(body.slice(1)), nextId)
      if (variant === 'omitted') return Promise.resolve(envelope([a]))
      if (variant === 'rejected')
        return Promise.resolve(envelope([a, { ...b, cost: 0, status_code: 40501 }]))
      if (variant === 'duplicate-id') return Promise.resolve(envelope([a, { ...b, id: a.id }], 0.02))
      if (variant === 'duplicate-tag')
        return Promise.resolve(envelope([a, { ...b, data: { ...b.data, tag: first(body).tag } }], 0.02))
      return Promise.resolve(envelope([a, b], 0.03))
    })
    assert.equal(batch.costUsd, variant === 'rejected' ? '0.01' : null)
    assert.deepEqual(
      batch.items.map((item) => item.state),
      [
        variant.startsWith('duplicate') ? 'acceptance_unknown' : 'pending',
        variant === 'rejected' ? 'failed' : variant === 'bad-cost' ? 'pending' : 'acceptance_unknown',
      ],
    )
  }
})

await test('a mixed selection keeps the same keywords for preview and provider', () => {
  const rows = [
    stored,
    ...['a'.repeat(81), 'b'.repeat(78) + '+', 'rot '.repeat(10) + 'blau'].map((phrase) => ({
      ...another,
      phrase,
    })),
  ]
  const { eligible, skipped } = eligibleKeywords(rows, 'metrics')
  assert.deepEqual(skipped, { length: 2, words: 1, operator: 0 })
  assert.deepEqual(eligible, [stored])
  assert.doesNotThrow(() => prepareKeywordData({ ...input, keywords: eligible }))
  for (const keyword of rows.slice(1))
    assert.throws(() => prepareKeywordData({ ...input, keywords: [keyword] }))
})
