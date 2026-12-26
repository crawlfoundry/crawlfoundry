import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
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
    ...{ resolve_poisoned_results: false, load_async_ai_overview: false },
  })
  assert.equal('people_also_ask_click_depth' in ask(page).order.sent, false)
})

await test('a page is read with its places, whatever order its path has', () => {
  const { order, sent } = ask(page)
  const at = Math.floor(Date.now() / 1000) * 1000 - 60_000
  const text = resultPage(sent, usualHits(domain), at)
  for (const answer of [text, text.replace('"live","advanced"', '"advanced","live"')]) {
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

await test('an answer to another question is never taken', () => {
  const { order, sent } = ask(page)
  const text = resultPage(sent, usualHits(domain))
  for (const [from, to] of [
    ['"device":"mobile"', '"device":"desktop"'],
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
