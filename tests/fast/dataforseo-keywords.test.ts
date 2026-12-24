import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Keyword } from '@crawlfoundry/contracts/keywords'
import { keywordSource, recoverKeywords } from '@crawlfoundry/core/dataforseo'
import { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { prepareKeywordData, type ProviderRequest } from '@crawlfoundry/core/providers'
import { accountPace, dataAccount } from '../../packages/core/src/providers/dataforseo-client.ts'
import { ProviderResponse } from '../../packages/core/src/providers/provider-http.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { checkedSource } from '@crawlfoundry/core/worker'

const profile = {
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
  login: 'user@example.org',
  password: 'simulation-only',
  keywords: true,
  domainSnapshot: { rows: 50 },
}
await test('one preflight allows a single purchase of the selected product, including on an uncertain POST', async () => {
  const calls: string[] = []
  const account = dataAccount(productionSupplier.parse(profile), (request) => {
    calls.push(request.url)
    assert.ok(request.headers?.authorization?.startsWith('Basic '))
    if (request.method === 'GET') return Promise.resolve(priceReply())
    return Promise.reject(new Error('lost response'))
  })
  const permit = () => Promise.resolve(true)
  const base = 'https://api.dataforseo.com/v3/'
  const request = {
    method: 'POST' as const,
    url: base + 'dataforseo_labs/google/keyword_overview/live',
    body: '[{}]',
  }
  assert.equal(await account.prepare('marketLinks', '0.02418', permit), 'tariff')
  const submit = await account.prepare('metrics', '0.01212', permit)
  assert.ok(typeof submit === 'function')
  await assert.rejects(
    submit({ ...request, url: base + 'serp/google/organic/task_post' }),
    /Invalid purchase/,
  )
  const first = assert.rejects(submit(request), /lost response/)
  await assert.rejects(submit(request), /Invalid purchase/)
  await first
  const review = account.review('metrics', permit)
  await assert.rejects(review(request), /Invalid receipt/)
  await assert.rejects(review({ ...request, url: base + 'backlinks/id_list' }), /Invalid receipt/)
  assert.deepEqual(calls, [base + 'appendix/user_data', request.url])
})

await test('ambiguous invoices and changed tariffs fail closed before dispatch', async () => {
  const permit = () => Promise.resolve(true)
  const normal = priceReply()
  for (const raw of [
    normal.replace('"cost":0,', '"cost":1,"cost":0,'),
    normal.replace('"balance":10', '"balance":"10"'),
    normal.replace('0.0006', '0.000600000000000001'),
    normal.replace(
      '"advanced":{"priority_normal":[{"cost":0,',
      '"advanced":{"priority_normal":[{"cost":0.001,',
    ),
  ]) {
    assert.notEqual(raw, normal)
    const account = dataAccount(productionSupplier.parse(profile), () => Promise.resolve(raw))
    assert.equal(await account.prepare('serp', '0.0006', permit), 'rates')
  }
  {
    const account = dataAccount(productionSupplier.parse(profile), () =>
      Promise.resolve(priceReply(0.00059)),
    )
    assert.equal(await account.prepare('serp', '0.0006', permit), 'balance')
  }
})

await test('the account check names its refusal and waits out a rate limit', async () => {
  const permit = () => Promise.resolve(true)
  const waits: number[] = []
  const sleep = accountPace.sleep
  accountPace.sleep = (ms) => {
    waits.push(ms)
    return Promise.resolve()
  }
  try {
    const reply = (status: number, task = 20000) =>
      JSON.stringify({
        status_code: status,
        cost: 0,
        tasks: [{ status_code: task, cost: 0, result: null }],
      })
    const check = (answers: string[]) => {
      const calls: string[] = []
      const account = dataAccount(productionSupplier.parse(profile), (request) => {
        calls.push(request.url)
        return Promise.resolve(answers.shift() ?? priceReply())
      })
      return { account, calls }
    }
    // A throttled check (top or task level) asks again after a pause.
    for (const throttled of [reply(40202), reply(20000, 40202), reply(40209)]) {
      waits.length = 0
      const { account, calls } = check([throttled])
      assert.equal(typeof (await account.prepare('metrics', '0.01212', permit)), 'function')
      assert.equal(calls.length, 2)
      assert.deepEqual(waits, [accountPace.retries[0]])
    }
    // Still throttled after every retry: busy, never a purchase.
    const busy = check(Array.from({ length: 5 }, () => reply(40202)))
    assert.equal(await busy.account.prepare('metrics', '0.01212', permit), 'busy')
    assert.equal(busy.calls.length, accountPace.retries.length + 1)
    // Payment and account codes end at once with their own reason.
    assert.equal(await check([reply(40200)]).account.prepare('metrics', '0.01212', permit), 'balance')
    assert.equal(await check([reply(40201)]).account.prepare('metrics', '0.01212', permit), 'account')
    assert.equal(await check([reply(40100)]).account.prepare('metrics', '0.01212', permit), 'account')
    // A balance below the maximum is a short balance, not a tariff problem.
    assert.equal(
      await check([priceReply(0.01)]).account.prepare('metrics', '0.01212', permit),
      'balance',
    )
    // An error page, a cut answer or a server fault is an outage, never a changed tariff.
    const page = '<html><body><h1>502 Bad Gateway</h1></body></html>'
    for (const failure of [page, '', priceReply().slice(0, -1), reply(50000), reply(20000, 50000)]) {
      const down = check(Array.from({ length: 5 }, () => failure))
      assert.equal(await down.account.prepare('metrics', '0.01212', permit), 'busy')
      assert.equal(down.account.limited(), false)
      assert.equal(down.calls.length, accountPace.retries.length + 1)
      assert.ok(down.calls.every((url) => url.endsWith('/appendix/user_data')))
      const back = check([failure])
      assert.equal(typeof (await back.account.prepare('metrics', '0.01212', permit)), 'function')
      assert.equal(back.calls.length, 2)
    }
    const refused = dataAccount(productionSupplier.parse(profile), () =>
      Promise.reject(new ProviderResponse(503)),
    )
    assert.equal(await refused.prepare('metrics', '0.01212', permit), 'busy')
    assert.equal(refused.limited(), false)
    // Valid JSON with another tariff still ends at once.
    const tariff = check([priceReply().replaceAll('0.00012', '0.00013')])
    assert.equal(await tariff.account.prepare('metrics', '0.01212', permit), 'rates')
    assert.equal(tariff.calls.length, 1)
    // An unreadable answer is not retried.
    const unreadable = check(['{}'])
    assert.equal(await unreadable.account.prepare('metrics', '0.01212', permit), 'busy')
    assert.equal(unreadable.calls.length, 1)
  } finally {
    accountPace.sleep = sleep
  }
})

const unused = () => Promise.reject(new Error('Unexpected request'))
await test('only an explicitly enabled account supplies a live keyword worker', () => {
  const source = (changes: Partial<typeof profile> = {}) => {
    const mounted: unknown = productionSupplier.parse({ ...profile, ...changes })
    return keywordSource(MarketSupplier.parse(mounted), unused)
  }
  assert.equal(source({ keywords: false }), undefined)
  const original = source()
  assert.ok(original)
  assert.equal(checkedSource(checkedSource(original)), original)
  assert.doesNotMatch(JSON.stringify(original), /simulation-only|user@example/)
  const { rates } = original
  assert.equal(rates.simulated, false)
  assert.equal(rates.direct?.customerId, profile.customerId)
  assert.equal(rates.accountId, source({ priceVersion: 2 })?.rates.accountId)
  assert.notEqual(rates.accountId, source({ login: 'other@example.org' })?.rates.accountId)
  assert.notEqual(rates.accountId, source({ grantId: randomUUID() })?.rates.accountId)
  assert.throws(() => checkedSource({ ...original }))
  assert.throws(() => checkedSource({ rates, simulate: unused }))
  assert.throws(() => checkedSource({ rates: { ...rates, simulated: true }, simulate: unused }))
})

const sentAt = Date.now() - 15000
const term = (phrase: string) =>
  Keyword.parse({
    id: randomUUID(),
    phrase,
    topic: null,
    lists: [],
    market: 'DE',
    language: 'de',
    device: 'desktop',
    engine: 'google',
    location: null,
    tracked: true,
    version: 1,
    source: 'manual',
    createdAt: sentAt,
    updatedAt: sentAt,
  })
const keywords = [term('Pflanzen'), term('Garten')]
const tag = randomUUID()

await test('SERP modifiers cannot add unconfirmed charges through URL escaping', () => {
  for (const phrase of ['site%3Ashop.example', '%73ite%253aexample.org', 'In%54itle:Test'])
    assert.throws(() => prepareKeywordData({ kind: 'serp', tag, keywords: [term(phrase)] }))
})

function history(
  api: 'serp' | 'dataforseo_labs',
  tags: string[],
  status = '20000',
  change: Record<string, unknown> = {},
) {
  const metrics = api === 'dataforseo_labs'
  const ok = { status_code: 20000, cost: 0 }
  const result = tags
    .map((tag, index) => ({
      id: randomUUID(),
      url:
        'v3/' +
        (metrics ? 'dataforseo_labs/google/keyword_overview/live' : 'serp/google/organic/task_post'),
      status,
      cost: 0.01,
      datetime_posted: new Date(sentAt).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
      metadata: {
        tag,
        api,
        language_code: 'de',
        location_code: 2276,
        ...(metrics
          ? {
              function: 'keyword_overview',
              se_type: 'google',
              keywords: ['garten', 'PFLANZEN'],
              include_clickstream_data: false,
            }
          : {
              function: 'task_post',
              se: 'google',
              se_type: 'organic',
              keyword: keywords[index]?.phrase,
              depth: 10,
              device: 'desktop',
              priority: 1,
              max_crawl_pages: 1,
              resolve_poisoned_results: false,
              load_async_ai_overview: false,
            }),
        ...change,
      },
    }))
    .reverse()
  return (req: ProviderRequest) => {
    assert.equal(req.method, 'POST')
    assert.equal(req.url, 'https://api.dataforseo.com/v3/' + api + '/id_list')
    assert.doesNotMatch(req.body ?? '', /Pflanzen|Garten/)
    return Promise.resolve(
      JSON.stringify({
        ...ok,
        tasks_count: 1,
        tasks_error: 0,
        tasks: [{ ...ok, path: ['v3', api, 'id_list'], result_count: result.length, result }],
      }).replaceAll('0.01', '0.010000000000000004'),
    )
  }
}

await test('one lost Labs response records one exact invoice and no observations', async () => {
  const request = prepareKeywordData({ kind: 'metrics', tag, keywords })
  const { tags } = request
  const unique = [...new Set(tags.map((t) => t.tag))]
  assert.equal(unique.length, 1)
  const batch = await recoverKeywords(history('dataforseo_labs', unique), request, sentAt)
  assert.equal(batch?.costUsd, '0.010000000000000004')
  assert.deepEqual(
    batch.items.map((row) => row.state),
    ['failed', 'failed'],
  )
  assert.equal(batch.items[0]?.ticket?.taskId, batch.items[1]?.ticket?.taskId)
  assert.ok(batch.items.every((row) => !row.metrics && !row.serp))
})

await test('SERP receipt lookup recovers original tasks for GET only and rejects incomplete evidence', async () => {
  const request = prepareKeywordData({ kind: 'serp', tag, keywords })
  const { tags } = request
  const keys = tags.map((row) => row.tag)
  assert.equal(await recoverKeywords(history('serp', keys.slice(1)), request, sentAt), null)
  const batch = await recoverKeywords(history('serp', keys, '20100'), request, sentAt)
  assert.equal(batch?.costUsd, '0.020000000000000008')
  const calls: ProviderRequest[] = []
  for (const item of batch.items) {
    assert.equal(item.state, 'pending')
    assert.ok(item.ticket)
    await request.poll((req) => {
      calls.push(req)
      return Promise.reject(new Error('Offline'))
    }, item.ticket)
    assert.equal(
      calls.at(-1)?.url,
      'https://api.dataforseo.com/v3/serp/google/organic/task_get/advanced/' + item.ticket.taskId,
    )
  }
  assert.deepEqual(
    calls.map((req) => req.method),
    ['GET', 'GET'],
  )
})

await test('running Labs requests and altered task metadata cannot settle an invoice', async () => {
  const labs = prepareKeywordData({ kind: 'metrics', tag, keywords })
  const unique = [...new Set(labs.tags.map((row) => row.tag))]
  for (const status of ['20100', '40601', '40602', '50000'])
    assert.equal(await recoverKeywords(history('dataforseo_labs', unique, status), labs, sentAt), null)
  for (const change of [
    { keywords: ['garten', 'fremd'] },
    { include_clickstream_data: true },
    { location_code: 2840 },
  ])
    assert.equal(
      await recoverKeywords(history('dataforseo_labs', unique, '20000', change), labs, sentAt),
      null,
    )
  const serp = prepareKeywordData({ kind: 'serp', tag, keywords })
  const keys = serp.tags.map((row) => row.tag)
  for (const change of [
    { keyword: 'wrong' },
    { device: 'mobile' },
    { priority: 2 },
    { max_crawl_pages: 2 },
    { depth: 100 },
    { calculate_rectangles: true },
  ])
    assert.equal(await recoverKeywords(history('serp', keys, '20000', change), serp, sentAt), null)
  assert.equal(await recoverKeywords(history('serp', keys, '50000'), serp, sentAt), null)
})
