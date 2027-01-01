// What an AI answer through Connect does with every reply of the relay. No network, no purchases.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { LinkCall, QuestionSourceQuery, type RefusalReason } from '@crawlfoundry/contracts/connect-link'
import type { connectLinks, Database } from '@crawlfoundry/database'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import {
  googleQuestionFields,
  questionMarkets,
} from '../../packages/core/src/providers/dataforseo-questions.ts'
import { answerRounding, type VisibilityOffer } from '@crawlfoundry/contracts/visibility'
import type { Client } from '../../packages/core/src/connect-relay/account.ts'
import { answerAccount } from '../../packages/core/src/connect-relay/answers.ts'
import { chatUrl, linkClient, RelayUnavailable } from '../../packages/core/src/connect-relay/client.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'
import { toolPaths } from '../../packages/core/src/providers/dataforseo-lookup.ts'
import { checkRequest, sold } from '../../packages/core/src/connect-relay/catalogue.ts'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { ownTags, supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import { askAi } from '../../packages/core/src/providers/ai-check-account.ts'
import { digest } from '../../packages/core/src/digest.ts'
import {
  judgementRequest,
  liveAnswerRequest,
  readStoredAnswers,
  storedAnswersRequest,
  webMoodRequest,
} from '../../packages/core/src/providers/dataforseo-ai-tools.ts'
import {
  discoveryOrder,
  maximumUsd,
  type PaidRequest,
} from '../../packages/core/src/providers/dataforseo-discovery.ts'
import { mapsRequest } from '../../packages/core/src/providers/dataforseo-maps.ts'
import { apiRoot, appPosts, products } from '../../packages/core/src/providers/dataforseo-products.ts'
import { localVolumeBody } from '../../packages/core/src/providers/local-volume-protocol.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { envelope } from '../keyword-supplier.ts'
import { asJson } from '../../packages/core/src/providers/provider-http.ts'
import { createVisibilityRegistry } from '../../packages/core/src/providers/visibility-providers.ts'
import { directPayer } from '../../apps/web/src/visibility-payer.ts'

type Reply = Awaited<ReturnType<Client['part']>>
type Opened = Awaited<ReturnType<Client['open']>>
const place = { operation: randomUUID(), part: 3, usd: '0.5', maximumCents: 100, priceVersion: 2 }
const question = { method: 'POST', url: chatUrl, ...asJson({ model: 'x' }) } as const

function relay(parts: (Reply | Error)[], opened: Opened | Error = { state: 'open' }) {
  const calls: string[] = []
  const client: Pick<Client, 'open' | 'part'> = {
    open: () => {
      calls.push('open')
      return opened instanceof Error ? Promise.reject(opened) : Promise.resolve(opened)
    },
    part: ({ action, part }) => {
      calls.push(action + ' ' + String(part))
      const next = parts.shift()
      assert.ok(next, 'one call too many')
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
    },
  }
  return { calls, account: (clock?: () => number) => answerAccount('', client, clock) }
}
const answered = (answer: string) => ({ state: 'answered' as const, answer, costUsd: '0.0041' })
const refused = (reason: RefusalReason) => ({ state: 'refused' as const, reason })

await test('an answer is sent once and fetched until it is there', async () => {
  const { calls, account } = relay([
    { state: 'pending' },
    { state: 'pending' },
    answered('{"ok":1}'),
    answered('{"ok":2}'),
  ])
  const own = account()
  assert.equal(await own.buy('openrouter', place).send(question), '{"ok":1}')
  await own.buy('openrouter', { ...place, part: 4 }).send(question)
  assert.deepEqual(calls, ['open', 'send 3', 'fetch 3', 'fetch 3', 'send 4'], 'the order opens once')
})

function overviewRequest() {
  const { path, body } = liveAnswerRequest(
    'aiOverview',
    'Gartenhaus',
    { market: 'DE', language: 'de' },
    digest('order'),
  )
  assert.ok(checkRequest('visibility', 'dataforseo', path, body))
  return { method: 'POST' as const, url: apiRoot + path, ...asJson(body) }
}

await test('a 260 second organic answer is collected from the same part', async () => {
  const { calls, account } = relay([{ state: 'pending' }, answered('{}')])
  let now = 0
  const line = account(() => (now += 260_000)).buy('dataforseo', place)
  assert.equal(await line.send(overviewRequest()), '{}')
  assert.deepEqual(calls, ['open', 'send 3', 'fetch 3'])
})

await test('an old relay refusing the new field never receives a second order', async () => {
  const { calls, account } = relay([refused('invalid')])
  const line = account().buy('dataforseo', place)
  await assert.rejects(line.send(overviewRequest()))
  assert.deepEqual(line.nothing(), { issue: 'invalid', receipt: { httpStatus: 400 } })
  assert.deepEqual(calls, ['open', 'send 3'])
})

await test('only a certain refusal counts as not bought', async () => {
  for (const [reason, receipt] of [
    ['balance', { limit: 'balance' }],
    ['limit', { limit: 'limit' }],
    ['blocked', { limit: 'blocked' }],
    ['link', { httpStatus: 403 }],
    ['changed', { httpStatus: 400 }],
    ['price', { httpStatus: 429 }],
  ] as const) {
    const line = relay([refused(reason)])
      .account()
      .buy('openrouter', place)
    await assert.rejects(line.send(question))
    assert.deepEqual(line.nothing()?.receipt, receipt, reason)
    const first = relay([], refused(reason))
    const closed = first.account().buy('openrouter', place)
    await assert.rejects(closed.send(question))
    assert.deepEqual(closed.nothing()?.receipt, receipt, reason)
    assert.deepEqual(first.calls, ['open'], 'nothing is sent without an order')
  }
  const failed = relay([{ state: 'failed' }])
    .account()
    .buy('openrouter', place)
  await assert.rejects(failed.send(question))
  assert.ok(failed.nothing())

  const silent = relay([], new RelayUnavailable('no reply')).account().buy('openrouter', place)
  await assert.rejects(silent.send(question))
  assert.ok(silent.nothing(), 'an order that never opened')
  const lost = relay([new RelayUnavailable('no reply')])
    .account()
    .buy('openrouter', place)
  await assert.rejects(lost.send(question))
  assert.equal(lost.nothing(), undefined, 'the request may have been carried out')
  let now = 0
  const slow = relay([{ state: 'pending' }])
    .account(() => (now += 60_000))
    .buy('openrouter', place)
  await assert.rejects(slow.send(question))
  assert.equal(slow.nothing(), undefined, 'still on its way')
})

await test('a missing answer is only read again', async () => {
  const look = (reply: Reply) => {
    const { calls, account } = relay([reply])
    return { calls, line: account().look(place) }
  }
  const found = look(answered('{}'))
  assert.equal(await found.line.send(question), '{}')
  assert.deepEqual(found.calls, ['fetch 3'])
  const unknown = look(refused('unknown'))
  await assert.rejects(unknown.line.send(question))
  assert.ok(unknown.line.nothing())
  const busy = look(refused('busy'))
  await assert.rejects(busy.line.send(question))
  assert.equal(busy.line.nothing(), undefined, 'a refusal to read says nothing about the purchase')
  // Another lookup at the supplier has no counterpart.
  const other = look(refused('unknown'))
  await assert.rejects(other.line.send({ method: 'GET', url: apiRoot + 'serp/id_list' }))
  assert.deepEqual(other.calls, [])
})

await test('the offers name who pays, and only two suppliers can cost one more cent', () => {
  const binding = {
    grantId: randomUUID(),
    version: 2,
    priceVersion: 2,
    validUntil: Date.now() + 86_400_000,
  }
  const key = exportKey(identity().privateKey)
  const secret = JSON.stringify({
    link: randomUUID(),
    installation: randomUUID(),
    epoch: randomUUID(),
    priceVersion: 2,
    key,
  })
  const offers = (google: boolean, models: boolean, own = {}) => {
    const registry = createVisibilityRegistry()
    registry.configure({ ...own, connect: { binding, eurPerUsd: '1.8', google, models, secret } })
    return registry.offersForScope()
  }
  const payer = (lines: VisibilityOffer[]) => directPayer(lines)
  const all = offers(true, true)
  assert.ok(all.length >= 5 && all.every((o) => o.via === 'connect' && o.payer === 'operator'))
  assert.equal(payer(all), 'cnFromFoundry')
  assert.equal(answerRounding(all), 1)
  const google = offers(true, false)
  assert.deepEqual(google.map((o) => o.provider).sort(), ['google_ai_mode', 'google_ai_overview'])
  assert.equal(answerRounding(google), 0)
  const mixed = offers(true, false, { openai: { apiKey: 'simulated-simulated', eurPerUsd: '1' } })
  assert.equal(mixed.find((o) => o.provider === 'openai')?.via, undefined)
  assert.equal(payer(mixed), 'cnFromBoth')
  assert.equal(payer(mixed.filter((o) => o.provider === 'openai')), 'visOperatorPays')
})

const config = relayConfig({
  cloud: 'https://app.example.com',
  key: exportKey(identity().privateKey),
  nextPublicKey: null,
  priceVersion: 2,
  eurPerUsd: '1',
  rateValidUntil: '2099-01-01',
  dataforseo: { login: 'test@example.com', password: 'not-real' },
  openrouter: null,
})
const tag = digest('check')
const de = { market: 'DE', language: 'de' } as const
type Example = {
  product: string
  path: string
  body: Record<string, unknown>[]
  maximumUsd: string
  metadata: { api: string; function: string }
  read?: string
}
function example(product: string, request: PaidRequest, read?: string): Example {
  const { path, metadata } = products[request.product]
  const { sent } = discoveryOrder(request, de, 'de', tag)
  return {
    product,
    path,
    metadata,
    body: [sent],
    maximumUsd: maximumUsd(request),
    ...(read && { read }),
  }
}
const listing = { cid: '123456789' }
const cases: Example[] = [
  example('businessProfiles', { product: 'businessProfile', place: listing }),
  example(
    'businessProfiles',
    {
      product: 'businessReviews',
      place: { placeId: 'ChIJabcdefgh' },
      depth: 30,
    },
    'business_data/google/reviews/task_get/',
  ),
  example('organic', {
    product: 'liveSerp',
    phrase: 'C++',
    location: null,
    device: 'desktop',
    depth: 30,
  }),
  example('organic', {
    product: 'historicalSerps',
    phrase: 'seo',
    from: '2025-11-01',
    to: '2026-11-01',
    limit: 60,
  }),
  example('keywordDiscovery', { product: 'searchHistory', keywords: ['seo', 'suche'] }),
  ...(['bulkTraffic', 'bulkLinks', 'bulkReferrers', 'bulkRanks', 'bulkSpam'] as const).map((product) =>
    example(product === 'bulkTraffic' ? 'domainSnapshot' : 'marketLinks', {
      product,
      targets: ['example.com', 'https://example.com/page'],
    }),
  ),
  {
    ...products.localKeywordMetrics,
    product: 'localKeywordMetrics',
    maximumUsd: '0.09',
    body: localVolumeBody({
      id: randomUUID(),
      language: 'de',
      locationCode: 1003854,
      phrases: ['seo', 'suche'].map((phrase) => ({ key: phrase, phrase })),
    }),
  },
  {
    ...products.maps,
    product: 'areaMaps',
    maximumUsd: '0.0006',
    body: [
      mapsRequest({
        tag,
        phrase: 'C++',
        at: { lat: 48.14, lon: 11.57, zoom: 14 },
        depth: 20,
        language: 'de',
        device: 'mobile',
      }),
    ],
    read: 'serp/google/maps/task_get/advanced/',
  },
]
const prompts = [
  storedAnswersRequest({ topic: 'C++' }, de, 100, tag),
  webMoodRequest('C++', 'example.com', tag),
  judgementRequest(
    {
      brand: 'A',
      domain: 'example.com',
      facts: [{ label: 'Name', value: 'A' }],
      questions: { known: 'A', facts: 'B', tone: 'C', advice: 'D' },
      answers: { known: [], facts: [], tone: [], advice: [] },
    },
    'de',
    tag,
  ),
  ...(['claude', 'perplexity', 'gemini', 'chatgpt', 'aiMode', 'aiOverview'] as const).map((engine) =>
    liveAnswerRequest(engine, 'C++?', de, tag),
  ),
]
for (const prompt of prompts) {
  const [api, group, method] = prompt.path.split('/')
  const metadata =
    api === 'serp'
      ? { api, function: 'live', se: 'google', se_type: method }
      : { api: api!, function: api === 'content_analysis' ? group! : method! }
  cases.push({ product: 'visibility', metadata, ...prompt })
}

await test('Connect product names for tool, bulk, local and result paths are explicit', () => {
  const paths = {
    areaMaps: ['serp/google/maps/task_post'],
    businessProfiles: [
      'business_data/google/my_business_info/live',
      'business_data/google/reviews/task_post',
    ],
    domainSnapshot: ['dataforseo_labs/google/bulk_traffic_estimation/live'],
    keywordDiscovery: ['dataforseo_labs/google/historical_search_volume/live'],
    localKeywordMetrics: ['keywords_data/google_ads/search_volume/live'],
    marketLinks: [
      'backlinks/bulk_backlinks/live',
      'backlinks/bulk_ranks/live',
      'backlinks/bulk_referring_domains/live',
      'backlinks/bulk_spam_score/live',
    ],
    organic: ['dataforseo_labs/google/historical_serps/live', 'serp/google/organic/live/advanced'],
    visibility: [
      'ai_optimization/chat_gpt/llm_responses/live',
      'ai_optimization/chat_gpt/llm_scraper/live/advanced',
      'ai_optimization/claude/llm_responses/live',
      'ai_optimization/gemini/llm_scraper/live/advanced',
      'ai_optimization/llm_mentions/search_mentions/live',
      'ai_optimization/perplexity/llm_responses/live',
      'content_analysis/summary/live',
      'serp/google/ai_mode/live/advanced',
      'serp/google/organic/live/advanced',
    ],
  }
  assert.deepEqual(Object.values(toolPaths).sort(), paths.visibility.slice(0, -1))
  assert.deepEqual(appPosts.map((app) => app.post).sort(), [
    'ai_optimization/chat_gpt/llm_scraper/task_post',
    'ai_optimization/gemini/llm_scraper/task_post',
  ])
  const actual = Object.groupBy(cases, (entry) => entry.product)
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(paths).sort())
  for (const [product, expected] of Object.entries(paths))
    assert.deepEqual(actual[product]?.map((entry) => entry.path).sort(), expected)
  for (const { product, path, body } of cases)
    assert.deepEqual(
      Object.keys(sold).filter((key) => checkRequest(key, 'dataforseo', path, body)),
      [product],
      path,
    )
})

await test('only the ordered product and exact task pass at the installation ceiling', () => {
  for (const { product, path, body, maximumUsd } of cases) {
    const [task] = body
    const check = (changed: object) =>
      checkRequest(product, 'dataforseo', path, [{ ...task, ...changed }])
    assert.equal(check({})?.maximumUsd, String(Number(maximumUsd)), path)
    if (path === products.liveSerp.path) {
      assert.equal(task?.resolve_goto_urls, true)
      const older = Object.fromEntries(
        Object.entries(task).filter(([key]) => key !== 'resolve_goto_urls'),
      )
      assert.deepEqual(checkRequest(product, 'dataforseo', path, [older]), check({}))
      assert.equal(check({ resolve_goto_urls: false }), null)
    } else assert.equal(task?.resolve_goto_urls, undefined)
    assert.equal(check({ postback_url: 'https://example.com' }), null, path)
    assert.equal(checkRequest('area', 'dataforseo', path, body), null, path)
    if ('max_output_tokens' in task!) {
      assert.equal(check({ max_output_tokens: 4097 }), null)
      assert.equal(check({ model_name: 'other' }), null)
      assert.equal(check({ user_prompt: 'x'.repeat(240001) }), null)
    }
    if ('system_message' in task!) assert.equal(check({ system_message: 'other' }), null)
    if ('target' in task!) assert.equal(check({ limit: 101 }), null)
    if ('targets' in task!) assert.equal(check({ targets: Array(1001).fill('example.com') }), null)
    if (product === 'localKeywordMetrics') assert.equal(check({ keywords: ['10%'] }), null)
    if (product === 'areaMaps') {
      const batch = (size: number) =>
        checkRequest(
          product,
          'dataforseo',
          path,
          Array.from({ length: size }, (_, i) => ({ ...task, tag: digest(String(i)) })),
        )
      assert.equal(batch(0), null)
      assert.equal(batch(100)?.maximumUsd, '0.06')
      assert.equal(batch(101), null)
      assert.equal(checkRequest(product, 'dataforseo', path, [task, task]), null)
      assert.equal(check({ location_coordinate: '91,0,14z' }), null)
      assert.equal(check({ location_code: 2276 }), null)
      assert.equal(check({ priority: 2 }), null)
    }
    if (path === products.businessReviews.path) assert.equal(check({ priority: 1 }), null)
  }
})

await test('Google AI tools only accept questions without search commands', () => {
  for (const engine of ['aiMode', 'aiOverview'] as const) {
    const accepted = (question: string) => {
      const { path, body } = liveAnswerRequest(engine, question, de, tag)
      return checkRequest('visibility', 'dataforseo', path, body)
    }
    assert.ok(accepted('Android: Welche App ist gut?'))
    assert.equal(accepted('Suche,site:example.org'), null)
    assert.equal(accepted('id%3A123'), null)
  }
})

await test('stored questions keep their ceiling with either platform and positive demand', () => {
  const topic = { topic: 'garten' }
  const old = storedAnswersRequest(topic, de, 100, tag)
  assert.throws(() => storedAnswersRequest({ topic: ' ' }, de, 1, tag, { platform: 'google' }))
  assert.equal('platform' in old.body[0], false)
  assert.equal('filters' in old.body[0], false)
  const check = (change: object) =>
    checkRequest('visibility', 'dataforseo', old.path, [{ ...old.body[0], ...change }])
  assert.equal(check({})?.maximumUsd, '0.2')
  for (const platform of ['google', 'chat_gpt'] as const) {
    const request = storedAnswersRequest(topic, de, 100, tag, { platform, onlyWithRequests: true })
    assert.deepEqual(request.body[0].filters, ['ai_search_volume', '>', 0])
    assert.deepEqual(request.body[0].order_by, ['ai_search_volume,desc'])
    assert.equal(request.body[0].platform, platform)
    assert.equal(request.maximumUsd, '0.200')
    assert.equal(check(request.body[0])?.maximumUsd, '0.2')
    assert.equal(check({ platform, limit: 1 })?.maximumUsd, '0.101')
    assert.equal(checkRequest('keywordDiscovery', 'dataforseo', request.path, request.body), null)
  }
  assert.ok(check({ filters: ['ai_search_volume', '>', 0] }))
  const filtered = { filters: ['ai_search_volume', '>', 0] }
  assert.equal(check({ ...filtered, limit: 250 })?.maximumUsd, '0.35')
  assert.equal(check({ ...filtered, limit: 251 }), null)
  assert.equal(check({ ...filtered, limit: 1000 }), null)
  assert.equal(check({ ...filtered, limit: 1001 }), null)
  assert.equal(check({ ...filtered, limit: 1.5 }), null)
  assert.equal(check({ target: [{ ...(old.body[0].target as object[])[0], keyword: '' }] }), null)
  for (const change of [
    { platform: '' },
    { platform: 'chatgpt' },
    { platform: ['google'] },
    { target: [] },
    { limit: 0 },
    { limit: 101 },
    { filters: [] },
    { filters: ['keyword_info.search_volume', '>', 0] },
    { filters: ['ai_search_volume', '>=', 0] },
    { filters: ['ai_search_volume', '>', 1] },
    { order_by: ['ai_search_volume,asc'] },
    { filters: ['ai_search_volume', '>', 0, 'or', 'x'] },
    { offset: 1 },
  ])
    assert.equal(check(change), null)
})

await test('only a fixed Google question pattern can accompany the volume filter', () => {
  const { path } = products.keywordSuggestions
  const { sent } = discoveryOrder(
    { product: 'keywordSuggestions', keyword: 'garten', limit: 100 },
    de,
    'de',
    tag,
  )
  const check = (change: object) =>
    checkRequest('keywordDiscovery', 'dataforseo', path, [{ ...sent, ...change }])
  const fields = googleQuestionFields('de')
  const [pattern, , volume] = fields.filters
  assert.deepEqual(volume, ['keyword_info.search_volume', '>', 0])
  assert.deepEqual(fields.order_by, ['keyword_info.search_volume,desc'])
  assert.equal(check({})?.maximumUsd, '0.024')
  assert.equal(check({ filters: ['keyword', 'regex', '^(wie|was) '] })?.maximumUsd, '0.024')
  assert.equal(check({ filters: ['keyword', 'regex', 'a'.repeat(255)] })?.maximumUsd, '0.024')
  assert.equal(check({ filters: pattern })?.maximumUsd, '0.024')
  const legacy = discoveryOrder(
    { product: 'keywordSuggestions', keyword: 'garten', limit: 100, questions: 'pattern' },
    de,
    'de',
    tag,
  )
  assert.equal(check(legacy.sent)?.maximumUsd, '0.024')
  assert.equal(check({ filters: pattern, order_by: fields.order_by })?.maximumUsd, '0.024')
  assert.equal(check({ filters: pattern, order_by: fields.order_by, language_code: 'en' }), null)
  assert.equal(check({ filters: ['keyword', 'regex', '.*'], order_by: fields.order_by }), null)
  assert.equal(check({ filters: pattern, order_by: ['keyword_info.search_volume,asc'] }), null)
  assert.equal(check({ order_by: fields.order_by }), null)
  assert.equal(check({ filters: fields.filters }), null)
  for (const language_code of ['de', 'en', 'fr', 'es'] as const)
    assert.equal(check({ language_code, ...googleQuestionFields(language_code) })?.maximumUsd, '0.024')
  assert.equal(check({ ...fields, limit: 1000 })?.maximumUsd, '0.132')
  assert.equal(checkRequest('visibility', 'dataforseo', path, [{ ...sent, ...fields }]), null)
  for (const filters of [
    [],
    ['keyword', 'regex', ''],
    ['keyword', 'regex', 'a'.repeat(256)],
    ['domain', 'regex', 'x'],
    [['keyword', 'regex', '.*'], 'and', volume],
    [pattern, 'or', volume],
    [pattern, 'and', ['keyword_info.search_volume', '>', 1]],
    [pattern, 'and', ['cpc', '>', 0]],
    [pattern, 'and', volume, 'and', volume],
    [[pattern], 'and', volume],
  ])
    assert.equal(check({ ...fields, filters }), null)
  for (const change of [
    { keyword: ' ' },
    { limit: 1001 },
    { language_code: 'en' },
    { order_by: ['search_volume,desc'] },
    { order_by: ['cpc,desc'] },
    { include_clickstream_data: true },
  ])
    assert.equal(check({ ...fields, ...change }), null)
})

const freeMarkets = (cost = 0) =>
  JSON.stringify({
    status_code: 20000,
    cost: 0,
    tasks_error: 0,
    tasks_count: 1,
    tasks: [
      {
        status_code: 20000,
        cost,
        result: [
          {
            location_code: 2276,
            private: 'omit',
            languages: [
              { language_code: 'de', platforms: ['google', 'chat_gpt', 'unknown'] },
              { language_code: 'en', platforms: ['google'] },
            ],
          },
          { location_code: 9999, languages: [{ language_code: 'en', platforms: ['google'] }] },
        ],
      },
    ],
  })
const markets = [
  { market: 'DE', language: 'de', platforms: ['google', 'chat_gpt'] },
  { market: 'DE', language: 'en', platforms: ['google'] },
]
await test('market failures last a minute, free replies an hour and concurrent reads share a GET', async () => {
  let time = 0
  let reads = 0
  const available = questionMarkets(
    ({ method, url, body }) => {
      assert.equal(method, 'GET')
      assert.equal(url, apiRoot + 'ai_optimization/llm_mentions/locations_and_languages')
      assert.equal(body, undefined)
      return Promise.resolve(freeMarkets(++reads === 1 ? 0.001 : 0))
    },
    () => time,
  )
  await assert.rejects(available())
  time += 59_999
  await assert.rejects(available())
  assert.equal(reads, 1)
  time++
  assert.deepEqual(await Promise.all([available(), available()]), [markets, markets])
  time += 3_599_999
  assert.deepEqual(await available(), markets)
  assert.equal(reads, 2)
  time++
  assert.deepEqual(await available(), markets)
  assert.equal(reads, 3)
})

await test('empty availability grants no platform and malformed replies do not populate the cache', async () => {
  const replies = [
    '',
    freeMarkets().replace('"cost":0', '"cost":0.001'),
    freeMarkets().replace('"platforms"', '"unknown"'),
    JSON.stringify({
      status_code: 20000,
      cost: 0,
      tasks_error: 0,
      tasks_count: 1,
      tasks: [{ status_code: 20000, cost: 0, result: [] }],
    }),
  ]
  let time = 0
  const read = questionMarkets(
    () => Promise.resolve(replies.shift() ?? freeMarkets()),
    () => time,
  )
  for (let i = 0; i < 3; i++) {
    await assert.rejects(read())
    time += 60_000
  }
  assert.deepEqual(await read(), [])
  assert.deepEqual(await read(), [])
})

const partial = <T>(value: Partial<T>) => value as T
type Status = Awaited<ReturnType<connectLinks.RelayStore['status']>>
const installation = () => ({
  installation: randomUUID(),
  epoch: randomUUID(),
  link: randomUUID(),
  key: identity(),
})
function questionClient(
  me: ReturnType<typeof installation>,
  store: Partial<connectLinks.RelayStore>,
  supplier: ReturnType<typeof supplierAccount>,
) {
  const { app } = createRelay({
    config,
    db: partial<Database>({}),
    store: partial<connectLinks.RelayStore>({
      signer: (caller) => Promise.resolve(caller.link === me.link ? me.key.publicKey : null),
      seen: () => Promise.resolve('active'),
      ...store,
    }),
    supplier,
  })
  return (link = me.link) =>
    linkClient(
      async (path, body) => {
        const reply = await app.request(path, { method: 'POST', body: JSON.stringify(body) })
        return { status: reply.status, body: (await reply.json()) as unknown }
      },
      [config.identity],
      { ...me, link },
    )
}

await test('empty availability needs a list or an explicit zero count', async () => {
  for (const result of [null, [], undefined]) {
    const read = (result_count: number) => {
      const task = { status_code: 20000, cost: 0, result_count, result }
      return questionMarkets(() => Promise.resolve(envelope([task])))()
    }
    assert.deepEqual(await read(0), [])
    await assert.rejects(read(1))
  }
})

await test('the relay accepts empty and populated questions without a supplier total', async () => {
  const request = storedAnswersRequest({ topic: 'Rosen' }, de, 2, tag, { onlyWithRequests: true })
  const part = {
    saleId: randomUUID(),
    n: 1,
    path: request.path,
    tags: [digest(tag)],
    supplier: 'dataforseo' as const,
  }
  const row = { platform: 'google', question: 'Welche Rosen?', answer: 'Alte Sorten.' }
  for (const items of [null, [row]]) {
    const cost = items ? 0.101 : 0.1
    const supplier = supplierAccount(config, ({ body }) => {
      const [data] = JSON.parse(body!) as object[]
      const line = {
        id: randomUUID(),
        data,
        status_code: 20000,
        cost,
        path: ['v3', ...part.path.split('/')],
        result_count: 1,
        result: [{ total_count: null, items_count: items?.length ?? 0, items }],
      }
      return Promise.resolve(envelope([line]))
    })
    const answer = await supplier.send(part, request.body, () => Promise.resolve(true))
    assert.ok(answer?.state === 'answered')
    assert.equal(answer.costUsd, String(cost))
  }
})

await test('a signed partial question delivery is readable twice with one supplier call', async () => {
  const request = storedAnswersRequest({ topic: 'Rosen' }, de, 2, tag, { onlyWithRequests: true })
  const operation = randomUUID()
  const task = randomUUID()
  const part = {
    saleId: randomUUID(),
    n: 1,
    path: request.path,
    tags: [digest(tag)],
    supplier: 'dataforseo' as const,
  }
  let calls = 0
  const supplier = supplierAccount(config, ({ body }) => {
    calls++
    const [data] = JSON.parse(body!) as object[]
    const row = { platform: 'google', question: 'Welche Rosen?', answer: 'Alte Sorten.' }
    const items = [row, { ...row, answer: '' }]
    const line = {
      id: task,
      data,
      status_code: 20000,
      cost: 0.102,
      path: ['v3', ...part.path.split('/')],
      result: [{ total_count: 2, items }],
    }
    return Promise.resolve(envelope([line]))
  })
  const result = await supplier.send(part, request.body, () => Promise.resolve(true))
  assert.ok(result?.state === 'answered')
  assert.equal(result.costUsd, '0.102')
  const store: Partial<connectLinks.RelayStore> = {
    partRead: (_, id, n) => {
      assert.equal(id, operation)
      assert.equal(n, 1)
      return Promise.resolve({
        ...part,
        state: 'answered',
        answer: result.answer,
        costUsd: result.costUsd,
      })
    },
  }
  const client = questionClient(installation(), store, supplier)()
  const read = async () => {
    const reply = await client.part({ action: 'fetch', operation, part: 1 })
    assert.ok(reply.state === 'answered')
    return reply.answer
  }
  for (let i = 0; i < 2; i++) {
    const delivery = await askAi(
      partial<Parameters<typeof askAi>[0]>({}),
      request,
      tag,
      () => Promise.resolve(true),
      read,
      true,
    )
    assert.ok(delivery.state === 'answered')
    assert.equal(delivery.task, task)
    assert.equal(delivery.usd, '0.102')
    const { report } = readStoredAnswers(delivery.value, null, true)
    assert.equal(report.skipped, 1)
    assert.equal(report.rows[0]?.answer, 'Alte Sorten.')
  }
  assert.equal(calls, 1)
})

await test('signed question sources enforce the current grant even with a warm cache', async () => {
  const me = installation()
  const pins = [config.identity]
  const legacy = linkClient(() => Promise.resolve({ status: 400, body: null }), pins, me)
  assert.equal(await legacy.questionSources(true), null)
  assert.equal(LinkCall.safeParse({ action: 'question-sources' }).success, false)
  assert.equal(QuestionSourceQuery.safeParse({ ai: '' }).success, false)
  assert.equal(LinkCall.safeParse({ action: 'question-sources', ai: true, url: 'x' }).success, false)
  assert.equal(QuestionSourceQuery.safeParse({ ai: '', filters: [] }).success, false)
  let reads = 0
  let blocked = true
  let active = true
  let exported = true
  const right = { link: me.link, version: 1, effectiveFrom: 0, keep: true, export: true }
  const store: Partial<connectLinks.RelayStore> = {
    seen: () => Promise.resolve(active ? 'active' : 'paused'),
    status: () =>
      Promise.resolve(
        partial<Status>({
          rights: [
            { ...right, product: 'visibility', version: 2, export: exported },
            { ...right, product: 'visibility' },
            { ...right, product: 'keywordDiscovery' },
          ],
          products: [
            { product: 'visibility', supplier: 'openrouter', blocked: false },
            { product: 'visibility', supplier: 'dataforseo', blocked },
            { product: 'keywordDiscovery', supplier: 'dataforseo', blocked: false },
          ],
        }),
      ),
  }
  const supplier = supplierAccount(config, ({ method }) => {
    assert.equal(method, 'GET')
    reads++
    return Promise.resolve(freeMarkets())
  })
  const client = questionClient(me, store, supplier)
  const google = { googleQuestions: true, aiMarkets: [] }
  await assert.rejects(client(randomUUID()).questionSources(true))
  assert.deepEqual(await client().questionSources(true), google)
  blocked = false
  assert.deepEqual(await client().questionSources(false), google)
  assert.equal(reads, 0)
  assert.deepEqual(await client().questionSources(true), { ...google, aiMarkets: markets })
  exported = false
  assert.deepEqual(await client().questionSources(true), google)
  exported = true
  blocked = true
  assert.deepEqual(await client().questionSources(true), google)
  active = false
  assert.equal(await client().questionSources(true), null)
  assert.equal(reads, 1)
})

await test('unavailable AI markets stop before the price check and dispatch', async () => {
  const store: Partial<connectLinks.RelayStore> = {
    sale: () =>
      Promise.resolve(
        partial<connectLinks.SaleView>({
          product: 'visibility',
          state: 'sent',
          parts: [],
          offer: { supplier: 'dataforseo', externalUsd: '0.2', eurPerUsd: '1', maximumCents: 28 },
        }),
      ),
  }
  const calls: string[] = []
  const supplier = supplierAccount(config, ({ url }) => {
    calls.push(url)
    return Promise.resolve(url.endsWith('locations_and_languages') ? freeMarkets() : priceReply())
  })
  const client = questionClient(installation(), store, supplier)()
  const send = (platform?: 'chat_gpt' | 'google') => {
    const { path, body } = storedAnswersRequest(
      { topic: 'garden' },
      { ...de, language: 'en' },
      100,
      tag,
      platform && { platform },
    )
    return client.part({ action: 'send', operation: randomUUID(), part: 1, path, body })
  }
  // The legacy request needs no market lookup. This fixture has no AI price.
  assert.deepEqual(await send(), { state: 'refused', reason: 'supplier' })
  assert.deepEqual(calls, [apiRoot + 'appendix/user_data'])
  assert.deepEqual(await send('chat_gpt'), { state: 'refused', reason: 'invalid' })
  assert.deepEqual(await send('google'), { state: 'refused', reason: 'supplier' })
  assert.deepEqual(calls, [
    apiRoot + 'appendix/user_data',
    apiRoot + 'ai_optimization/llm_mentions/locations_and_languages',
  ])
})

const paid = (cost: number, row?: number) => ({
  priority_normal: [
    { cost, cost_type: 'per_request' },
    ...(row ? [{ cost: row, cost_type: 'per_result' }] : []),
  ],
})
await test('the relay requires the rate of that service, including the free result read', async () => {
  const live = (cost: number) => ({ live: paid(cost) })
  const ai = {
    llm_mentions: { search_mentions: { live: paid(0.1, 0.001) } },
    chat_gpt: { llm_responses: live(0.002), llm_scraper: { live: { advanced: paid(0.004) } } },
    gemini: { llm_scraper: { live: { advanced: paid(0.004) } } },
    claude: { llm_responses: live(0.005) },
    perplexity: { llm_responses: live(0.001) },
  }
  const rates = {
    ai_optimization: ai,
    content_analysis: { summary: live(0.03) },
    keywords_data: { google_ads: { search_volume: live(0.09) } },
  }
  const raw = priceReply().replace('"price":{', '"price":{' + JSON.stringify(rates).slice(1, -1) + ',')
  const seller = supplierAccount(config, () => Promise.resolve(raw))
  for (const [path, base, rate, maximum] of [
    [toolPaths.storedAnswers, 0.1, 0.001, '0.2'],
    [products.keywordSuggestions.path, 0.012, 0.00012, '0.024'],
  ] as const) {
    assert.ok(await seller.covers('dataforseo', path, maximum))
    for (const expected of [base, rate])
      for (const changed of [expected / 2, expected * 2]) {
        const wrong = raw.replaceAll('"cost":' + expected + ',', '"cost":' + changed + ',')
        assert.equal(
          await supplierAccount(config, () => Promise.resolve(wrong)).covers(
            'dataforseo',
            path,
            maximum,
          ),
          false,
        )
      }
  }
  const cheaper = supplierAccount(config, () =>
    Promise.resolve(raw.replaceAll('"cost":0.004,', '"cost":0.003,')),
  )
  const fixed = liveAnswerRequest('gemini', 'C++?', de, tag)
  assert.equal(await cheaper.covers('dataforseo', fixed.path, fixed.maximumUsd), false)
  const expensive = supplierAccount(config, () =>
    Promise.resolve(raw.replaceAll(/"cost":([0-9.e-]+),"cost_type"/g, '"cost":1,"cost_type"')),
  )
  for (const { path, maximumUsd } of cases) {
    assert.ok(await seller.covers('dataforseo', path, maximumUsd), path)
    assert.equal(await expensive.covers('dataforseo', path, maximumUsd), false, path)
  }
  assert.equal(await seller.covers('dataforseo', 'unknown/live', '0.002'), false)
  const missing = supplierAccount(config, () => Promise.resolve(priceReply()))
  for (const { path, maximumUsd } of cases.filter((entry) => !entry.path.startsWith('serp/'))) {
    if (
      path === products.localKeywordMetrics.path ||
      path.startsWith('ai_optimization/') ||
      path.startsWith('content_analysis/')
    )
      assert.equal(await missing.covers('dataforseo', path, maximumUsd), false, path)
  }
  const paidRead = supplierAccount(config, () =>
    Promise.resolve(raw.replaceAll('"cost":0,"cost_type"', '"cost":1,"cost_type"')),
  )
  for (const { path, maximumUsd } of cases.filter((entry) => entry.read))
    assert.equal(await paidRead.covers('dataforseo', path, maximumUsd), false, path)
})

await test('lost answers use only the receipt list and the ordered result endpoint', async () => {
  for (const { path, body, metadata, maximumUsd, read } of cases) {
    const id = randomUUID()
    const part = {
      saleId: randomUUID(),
      n: 1,
      supplier: 'dataforseo' as const,
      path,
      tags: [String(body[0]!.tag)],
      sentAt: Date.now() - 1000,
      maximumUsd,
    }
    const calls: string[] = []
    let sent: object = {}
    const account = supplierAccount(config, (request) => {
      calls.push(request.url)
      if (request.url === apiRoot + path) {
        sent = (JSON.parse(request.body!) as object[])[0]!
        return Promise.reject(new Error('lost'))
      }
      if (request.method === 'GET') return Promise.resolve('read')
      const row = {
        id,
        status: 20000,
        cost: Number(maximumUsd),
        url: 'v3/' + path,
        metadata: { ...metadata, ...sent },
        datetime_posted: new Date().toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
      }
      const list = { path: ['v3', metadata.api, 'id_list'], result_count: 1, result: [row] }
      return Promise.resolve(envelope([{ cost: 0, status_code: 20000, ...list }]))
    })
    assert.equal(await account.send(part, body, () => Promise.resolve(true)), null)
    const result = await account.lookup(part)
    assert.equal(result?.state, read ? 'answered' : 'failed', path)
    assert.equal(result?.receipts[0]?.id, id, path)
    assert.equal(result?.costUsd, String(Number(maximumUsd)), path)
    if (result?.state === 'answered') assert.ok(ownTags(result.answer, part).includes(part.tags[0]!))
    assert.equal(await account.read(path, id), read ? 'read' : null)
    assert.deepEqual(calls, [
      apiRoot + path,
      apiRoot + metadata.api + '/id_list',
      ...(read ? [apiRoot + read + id] : []),
    ])
  }
})

await test('app orders bind the engine, queue, tags, options and maximum', () => {
  for (const app of appPosts) {
    const tag = randomUUID()
    const question = {
      keyword: 'garden sheds',
      location_code: 2840,
      language_code: 'en',
      tag,
      priority: 1,
      ...(app.engine === 'chat_gpt' && { force_web_search: false }),
    }
    const price = (change: object) =>
      checkRequest('visibility_app', 'dataforseo', app.post, [{ ...question, ...change }])
    assert.deepEqual(
      Object.keys(sold).filter((key) => checkRequest(key, 'dataforseo', app.post, [question])),
      ['visibility_app'],
    )
    assert.deepEqual(price({}), { maximumUsd: app.standard, tags: [tag] })
    assert.equal(price({ priority: 2 })?.maximumUsd, app.priority)
    const german = { ...question, language_code: 'de', location_code: 2276, tag: randomUUID() }
    const mixed = checkRequest('visibility_app', 'dataforseo', app.post, [question, german])
    if (app.engine === 'gemini') assert.equal(mixed, null)
    else assert.deepEqual(mixed?.tags, [tag, german.tag])
    for (const change of [
      { priority: 3 },
      { force_web_search: true },
      { postback_url: 'https://example.com' },
      { tag: 'other' },
    ])
      assert.equal(price(change), null)
    assert.equal(checkRequest('visibility', 'dataforseo', app.post, [question]), null)
    assert.equal(checkRequest('visibility_app', 'dataforseo', app.post, [question, question]), null)
    assert.equal(
      checkRequest(
        'visibility_app',
        'dataforseo',
        app.post,
        Array.from({ length: 101 }, () => ({ ...question, tag: randomUUID() })),
      ),
      null,
    )
  }
  assert.equal(
    answerRounding([
      { provider: 'google_ai_mode', via: 'connect' },
      { provider: 'chatgpt_app', via: 'connect' },
      { provider: 'gemini_app', via: 'connect' },
      { provider: 'openrouter', via: 'connect' },
    ]),
    2,
  )
})
