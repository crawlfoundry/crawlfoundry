import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { providerHttp } from '../../packages/core/src/providers/provider-http.ts'
import { organicLiveMs } from '../../packages/core/src/providers/dataforseo-products.ts'
import {
  discoveryOrder,
  maximumUsd,
  read,
} from '../../packages/core/src/providers/dataforseo-discovery.ts'
import type { SerpRequest } from '../../packages/core/src/providers/dataforseo-serps.ts'
import { monthsAgo, noResults, pastPages, resultPage, usualHits } from '../serp-supplier.ts'

// Answers of both endpoints for result pages, in the shape of the official documentation.
const domain = 'garten.example'
const page = {
  ...{ product: 'liveSerp', phrase: 'Gartenhaus 50% Rabatt', device: 'mobile' },
  ...{ location: null, depth: 20 },
} as const satisfies SerpRequest
const course = {
  ...{ product: 'historicalSerps', phrase: 'gartenhaus', limit: 60 },
  ...{ from: '2025-12-26', to: '2026-12-25' },
} as const satisfies SerpRequest
const ask = (request: SerpRequest) => {
  const order = discoveryOrder(request, { market: 'DE' }, 'de', 'tag-1')
  const path =
    request.product === 'liveSerp'
      ? 'serp/google/organic/live/advanced'
      : 'dataforseo_labs/google/historical_serps/live'
  const sent: ProviderRequest = {
    ...{ url: 'https://api.dataforseo.com/v3/' + path, method: 'POST', headers: {} },
    body: JSON.stringify([order.sent]),
  }
  return { order, sent }
}

await test('a request names what it costs and nothing that costs extra', () => {
  assert.deepEqual([maximumUsd(page), maximumUsd(course)].map(Number), [0.004, 0.0072])
  assert.partialDeepStrictEqual(ask(page).order.sent, {
    ...{ depth: 20, max_crawl_pages: 2, device: 'mobile', location_code: 2276 },
    ...{ resolve_goto_urls: true, resolve_poisoned_results: false, load_async_ai_overview: false },
  })
  assert.equal('resolve_goto_urls' in ask(course).order.sent, false)
  assert.equal('people_also_ask_click_depth' in ask(page).order.sent, false)
})

await test('only live organic can outlast the one minute transport deadline', async (t) => {
  const timers = new Map<AbortSignal, number>()
  let limits: number[] = []
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    const { signal } = new AbortController()
    timers.set(signal, ms)
    return signal
  })
  t.mock.method(AbortSignal, 'any', (signals: AbortSignal[]) => {
    limits = signals.map((signal) => timers.get(signal) ?? 0)
    return AbortSignal.abort()
  })
  const post = providerHttp(undefined, organicLiveMs)
  await assert.rejects(post(ask(page).sent), { name: 'AbortError' })
  assert.ok(Math.min(...limits) > 260_000 && limits.includes(organicLiveMs))
  await assert.rejects(post(ask(course).sent), { name: 'AbortError' })
  assert.equal(Math.min(...limits), 60_000)
})

await test('a page is read with its places, whatever order its path has', () => {
  const { order, sent } = ask(page)
  const at = Math.floor(Date.now() / 1000) * 1000 - 60_000
  const text = resultPage(sent, usualHits(domain), at)
  const unknown = text.replace('"items_count":', '"total_count":null,"items_count":')
  for (const answer of [
    text,
    unknown,
    text.replace('"resolve_goto_urls":true,', ''),
    text.replace('"live","advanced"', '"advanced","live"'),
  ]) {
    const found = read(answer, order, domain)
    assert.ok(found.ok && found.bought?.kind === 'page' && found.bought.value)
    assert.deepEqual(
      [found.bought.measuredAt, found.bought.depth, found.bought.types],
      [at, 20, ['people_also_ask']],
    )
    assert.equal(
      found.bought.value.results.find(({ organic }) => organic === 3)?.url,
      `https://${domain}/gartenhaus`,
    )
  }
})

await test('redirects leave the other places and the questions intact', () => {
  const { order, sent } = ask(page)
  const hidden = { domain: 'shop.example', url: '/goto?url=opaque' }
  for (const count of [1, 20]) {
    const hits = Array.from({ length: count }, () => hidden)
    const found = read(resultPage(sent, hits), order, domain)
    assert.ok(found.ok && found.bought?.kind === 'page' && found.bought.value)
    const { unknown, results, questions } = found.bought.value
    assert.deepEqual(
      unknown,
      hits.map((_, i) => i + 1),
    )
    assert.equal(results.length, 20 - count)
    assert.equal(results[0]?.organic, count === 1 ? 2 : undefined)
    assert.deepEqual(questions, ['Was kostet ein Gartenhaus?'])
    assert.deepEqual(found.bought.types, ['people_also_ask'])
    assert.doesNotMatch(JSON.stringify(found), /opaque|shop\.example/)
  }
})

await test('an answer to another question is never taken', () => {
  const { order, sent } = ask(page)
  const text = resultPage(sent, usualHits(domain))
  for (const [from, to] of [
    ['"device":"mobile"', '"device":"desktop"'],
    ['"resolve_goto_urls":true', '"resolve_goto_urls":false'],
    ['"depth":20', '"depth":100'],
    ['"language_code":"de"', '"language_code":"en"'],
    ['"tag":"tag-1"', '"tag":"tag-2"'],
    ['"serp","google"', '"serp/google"'],
  ] as const) {
    assert.ok(text.includes(from), from)
    assert.equal(read(text.replace(from, to), order, domain).ok, false)
  }
})

await test('no result is an answer that costs', () => {
  const { order, sent } = ask(page)
  const noHits = JSON.parse(resultPage(sent, [], Date.now())) as {
    cost: number
    tasks: [{ cost: number; result: [Record<string, unknown>] }]
  }
  noHits.cost = 0.002
  noHits.tasks[0].cost = noHits.cost
  Object.assign(noHits.tasks[0].result[0], { total_count: null, items_count: 0, items: null })
  const empty = read(JSON.stringify(noHits), order, domain)
  assert.ok(empty.ok && empty.bought?.kind === 'page')
  assert.equal(empty.bought.value, null)
  const found = read(noResults(sent), order, domain)
  assert.ok(found.ok && found.bought?.kind === 'page')
  assert.deepEqual([found.bought.value, Number(found.costUsd)], [null, 0.002])
})

await test('months come newest first, without a device and with the first places', () => {
  const { order, sent } = ask(course)
  const months = [3, 1, 2].map((n) => ({
    at: Math.floor(monthsAgo(n) / 1000) * 1000,
    hits: usualHits(domain),
  }))
  const blank = pastPages(sent, []).replace('"items":[]', '"items":null')
  const empty = read(blank, order, domain)
  assert.ok(empty.ok && empty.bought?.kind === 'history')
  assert.deepEqual(empty.bought.months, [])
  const found = read(pastPages(sent, months), order, domain)
  assert.ok(found.ok && found.bought?.kind === 'history')
  assert.deepEqual(
    found.bought.months.map(({ at }) => at),
    [months[1]!.at, months[2]!.at, months[0]!.at],
  )
  assert.deepEqual(found.bought.months[0]?.hits[2], {
    ...{ position: 3, host: domain, url: `https://${domain}/gartenhaus` },
  })
  assert.equal(Number(found.costUsd), 0.00036)
})
