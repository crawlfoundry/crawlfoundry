// Everything of the relay that needs no database. No network, no purchases.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { finishPurchases } from '@crawlfoundry/core/purchase-stop'
import {
  ProviderResponse,
  type ProviderRequest,
  type Transport,
} from '../../packages/core/src/providers/provider-http.ts'
import { apiRoot, products } from '../../packages/core/src/providers/dataforseo-products.ts'
import { prepareKeywordData } from '../../packages/core/src/providers/keyword-data.ts'
import { discoveryOrder, maximumUsd } from '../../packages/core/src/providers/dataforseo-discovery.ts'
import { domainReportParams } from '../../packages/core/src/providers/dataforseo-domain-report.ts'
import { linkReportParams } from '../../packages/core/src/providers/dataforseo-link-report.ts'
import { targetRequest } from '../../packages/core/src/providers/dataforseo-target.ts'
import { linkGapParams } from '../../packages/core/src/providers/dataforseo-link-gap.ts'
import { askDataForSeoVisibility } from '../../packages/core/src/providers/visibility-dataforseo.ts'
import { askOpenRouterVisibility } from '../../packages/core/src/providers/visibility-openrouter.ts'
import { digest } from '../../packages/core/src/digest.ts'
import { ProviderError } from '../../packages/core/src/fault.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { envelope, rankings } from '../keyword-supplier.ts'
import { textBodies } from '../../packages/core/src/connect-relay/texts.ts'
import { checkRequest } from '../../packages/core/src/connect-relay/catalogue.ts'
import { linkClient, pairing, RelayUnavailable } from '../../packages/core/src/connect-relay/client.ts'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { relayAccount } from '../../packages/core/src/connect-relay/account.ts'
import { gate, limiter, once } from '../../packages/core/src/connect-relay/gate.ts'
import { settlement } from '../../packages/core/src/connect-relay/purchase.ts'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'
import type { connectLinks, Database } from '@crawlfoundry/database'
import {
  ownTags,
  readInvoice,
  relayTags,
  supplierAccount,
} from '../../packages/core/src/connect-relay/supplier.ts'

const secret = identity()
const settings = {
  cloud: 'https://app.crawlfoundry.com',
  key: exportKey(secret.privateKey),
  nextPublicKey: null,
  priceVersion: 2,
  eurPerUsd: '0.9',
  rateValidUntil: '2099-01-01',
  dataforseo: { login: 'test@example.com', password: 'not-real' },
  openrouter: { apiKey: 'simulated-simulated' },
}
const config = relayConfig(settings)
const tag = digest('order'),
  market = { location_code: 2276, language_code: 'de' }
const keyword = (phrase: string, more = {}) =>
  ({
    id: randomUUID(),
    phrase,
    language: 'de',
    market: 'DE',
    device: 'desktop',
    location: null,
    topic: null,
    source: 'manual',
    lists: [],
    tracked: true,
    engine: 'google',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    version: 1,
    ...more,
  }) as never
async function captured(run: (send: Transport) => Promise<unknown>) {
  const sent: ProviderRequest[] = []
  await run((request) => {
    if (request.method === 'GET') return Promise.resolve(priceReply(100))
    sent.push(request)
    return Promise.reject(new Error('only listening'))
  }).catch(() => undefined)
  assert.equal(sent.length, 1)
  return { path: sent[0]!.url, body: JSON.parse(sent[0]!.body!) as unknown }
}
const at = (url: string) => (url.startsWith(apiRoot) ? url.slice(apiRoot.length) : 'chat/completions')

await test('the catalogue accepts the real requests of every product at the right maximum', async () => {
  const check = (
    product: string,
    path: string,
    body: unknown,
    usd: string,
    supplier: 'dataforseo' | 'openrouter' = 'dataforseo',
  ) =>
    assert.equal(
      checkRequest(product, supplier, path, body)?.maximumUsd,
      usd,
      product + ' ' + path + ' ' + JSON.stringify(body),
    )
  const words = [keyword('seo tool'), keyword('website prüfen 50%')]
  const metrics = await captured((send) =>
    prepareKeywordData({ kind: 'metrics', tag: randomUUID(), keywords: words }).submit(send),
  )
  check('keywordMetrics', at(metrics.path), metrics.body, '0.01224')
  for (const [depth, usd] of [
    [10, '0.0012'],
    [100, '0.012'],
  ] as const) {
    const serp = await captured((send) =>
      prepareKeywordData({ kind: 'tracking', tag: randomUUID(), keywords: words, depth }).submit(send),
    )
    check('organic', at(serp.path), serp.body, usd)
    assert.equal(checkRequest('area', 'dataforseo', at(serp.path), serp.body), null, 'wrong product')
  }
  const local = await captured((send) =>
    prepareKeywordData({
      kind: 'serp',
      tag: randomUUID(),
      keywords: [keyword('zahnarzt', { location: 'Munich,Bavaria,Germany' })],
    }).submit(send),
  )
  check('organic', at(local.path), local.body, '0.0006')
  for (const request of [
    { product: 'metrics', keywords: ['a b', 'c'] },
    { product: 'relatedKeywords', keyword: 'seo', limit: 100 },
    { product: 'keywordSuggestions', keyword: 'seo', limit: 50 },
    { product: 'keywordIdeas', keywords: ['seo'], limit: 1000 },
    { product: 'domainSnapshot', domain: 'example.com', limit: 200 },
    { product: 'gap', domain: 'a.example', own: 'b.example', limit: 100 },
  ] as const) {
    const { sent } = discoveryOrder(request as never, { market: 'DE' } as never, 'de', tag)
    check('keywordDiscovery', products[request.product].path, [sent], maximumUsd(request as never))
  }
  const day = '2026-12-23'
  for (const [type, rows, usd] of [
    ['totals', 1, '0.01212'],
    ['history', 12, '0.1344'],
    ['pages', 100, '0.024'],
    ['rivals', 100, '0.024'],
    ['gap', 100, '0.024'],
  ] as const) {
    const { body } = domainReportParams(
      type,
      'example.com',
      rows,
      day,
      type === 'gap' ? 'rival.example' : undefined,
      type === 'rivals' ? ['rival.example'] : undefined,
    )
    check('domainSnapshot', products[type].path, [{ ...body, ...market, tag }], usd)
  }
  for (const [type, rows, usd] of [
    ['linkTotals', 1, '0.024036'],
    ['anchors', 100, '0.0276'],
    ['referrers', 100, '0.0276'],
    ['linkPages', 100, '0.0276'],
    ['linkHistory', 12, '0.024432'],
    ['linkDays', 30, '0.02508'],
    ['linkChanges', 30, '0.02508'],
  ] as const)
    check(
      'marketLinks',
      products[type].path,
      [{ ...linkReportParams(type, 'example.com', rows, day).body, tag }],
      usd,
    )
  check(
    'marketLinks',
    products.linkGap.path,
    [{ ...linkGapParams('example.com', 'rival.example', 100).body, tag }],
    '0.0276',
  )
  const point = {
    keyword: 'zahnarzt',
    location_coordinate: '48.1371079,11.5753822,200',
    language_code: 'de',
    device: 'mobile',
    depth: 20,
    max_crawl_pages: 2,
    tag,
    priority: 1,
    resolve_poisoned_results: false,
    load_async_ai_overview: false,
  }
  check('area', products.serp.path, [point], '0.0012')
  assert.equal(checkRequest('organic', 'dataforseo', products.serp.path, [point]), null, 'wrong product')

  const prompt = {
    id: randomUUID(),
    text: 'Welches SEO-Tool ist gut?',
    brand: 'Crawl Foundry',
    market: 'DE',
    language: 'de',
  } as never
  for (const kind of ['google_ai_overview', 'google_ai_mode'] as const) {
    const ask = await captured((send) =>
      askDataForSeoVisibility(
        { login: 'x', password: 'y' },
        kind,
        prompt,
        randomUUID(),
        () => Promise.resolve(true),
        send,
      ),
    )
    check('visibility', at(ask.path), ask.body, '0.01')
    if (kind === 'google_ai_overview') {
      const [sent] = ask.body as Record<string, unknown>[]
      assert.equal(sent?.resolve_poisoned_results, false)
      assert.equal(sent.resolve_goto_urls, true)
      const older = Object.fromEntries(
        Object.entries(sent).filter(
          ([key]) => key !== 'resolve_poisoned_results' && key !== 'resolve_goto_urls',
        ),
      )
      check('visibility', at(ask.path), [older], '0.01')
      assert.equal(
        checkRequest('visibility', 'dataforseo', at(ask.path), [
          { ...sent, resolve_poisoned_results: true },
        ]),
        null,
        'the paid check is never sold',
      )
    }
  }
  const chat = await captured((send) =>
    askOpenRouterVisibility(
      { apiKey: 'simulated-simulated' },
      prompt,
      randomUUID(),
      () => Promise.resolve(true),
      send,
    ),
  )
  assert.ok(Number(checkRequest('visibility', 'openrouter', at(chat.path), chat.body)?.maximumUsd) > 0)
})

await test('nothing unknown and nothing dearer gets through', () => {
  const path = products.metrics.path,
    good = { ...market, keywords: ['seo'], tag }
  const bad = (
    body: unknown,
    on: string = path,
    product = 'keywordMetrics',
    supplier: 'dataforseo' | 'openrouter' = 'dataforseo',
  ) => assert.equal(checkRequest(product, supplier, on, body), null, JSON.stringify(body) + on)
  assert.ok(checkRequest('keywordMetrics', 'dataforseo', path, [good]))
  bad([{ ...good, include_clickstream_data: true }])
  bad([{ ...good, pingback_url: 'https://attacker.example' }])
  bad([{ ...good, location_code: 1 }])
  bad([good, good])
  bad([good], 'appendix/user_data')
  bad([good], '../' + path)
  bad([good], path, 'domainSnapshot')
  bad([good], path, 'agent')
  bad([good], path, 'toString')
  bad([good], path, 'keywordMetrics', 'openrouter')
  const task = {
    keyword: 'seo',
    location_code: 2276,
    language_code: 'de',
    device: 'desktop',
    depth: 10,
    max_crawl_pages: 1,
    tag,
    priority: 1,
    resolve_poisoned_results: false,
    load_async_ai_overview: false,
  }
  assert.ok(checkRequest('organic', 'dataforseo', products.serp.path, [task]))
  const resolved = { ...task, resolve_goto_urls: true }
  assert.ok(checkRequest('organic', 'dataforseo', products.serp.path, [resolved]))
  for (const change of [
    { resolve_goto_urls: false },
    { resolve_goto_urls: 'true' },
    { priority: 2 },
    { max_crawl_pages: 2 },
    { depth: 200 },
    { keyword: 'site:example.com seo' },
    { load_async_ai_overview: true },
    { location_name: 'Berlin,Germany' },
    { calculate_rectangles: true },
  ])
    bad([{ ...task, ...change }], products.serp.path, 'organic')
  bad([task, task], products.serp.path, 'organic')
})

await test('lists of a folder, page or host pass in their fixed forms at the same maximum', () => {
  const longest = ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(48), 'example.com'].join(
    '.',
  )
  const targets = [
    { scope: 'host', path: '' },
    { scope: 'folder', path: '/blog' },
    { scope: 'page', path: '/' },
    { scope: 'page', path: '/' + '%C3%BC'.repeat(42) },
  ] as const
  const labs = { ...market, tag, limit: 100, offset: 0, include_clickstream_data: false }
  const links = { tag, limit: 100, offset: 0, include_subdomains: true, rank_scale: 'one_thousand' }
  const maximum = (product: string, path: string, body: unknown) =>
    checkRequest(product, 'dataforseo', path, [body])?.maximumUsd
  for (const domain of ['example.com', longest])
    for (const target of targets) {
      const { filters } = targetRequest('targetKeywords', domain, target)
      assert.equal(
        maximum('domainSnapshot', products.targetKeywords.path, { ...labs, target: domain, filters }),
        '0.024',
      )
      if (target.scope !== 'page')
        assert.equal(
          maximum('domainSnapshot', products.targetPages.path, {
            ...labs,
            target: domain,
            filters: targetRequest('targetPages', domain, target).filters,
          }),
          '0.024',
        )
      for (const type of ['targetLinks', 'targetReferrers'] as const) {
        const { filters, mode } = targetRequest(type, domain, target)
        const body = { ...links, target: domain, filters, mode, order_by: ['rank,desc'] }
        assert.equal(maximum('marketLinks', products[type].path, body), '0.0276')
      }
    }
  // Requests of earlier versions stay valid.
  const flat = {
    ...labs,
    target: 'example.com',
    filters: ['ranked_serp_element.serp_item.rank_group', '<=', 100],
  }
  for (const order_by of [
    ['ranked_serp_element.serp_item.rank_group,asc'],
    ['ranked_serp_element.serp_item.etv,desc', 'ranked_serp_element.serp_item.rank_group,asc'],
  ])
    assert.equal(maximum('domainSnapshot', products.domainSnapshot.path, { ...flat, order_by }), '0.024')
  const plain = { ...links, target: 'example.com' }
  for (const more of [{}, { mode: 'as_is' }, { mode: 'one_per_domain' }])
    assert.equal(maximum('marketLinks', products.marketLinks.path, { ...plain, ...more }), '0.0276')
  const page = (more: object, path: string = products.marketLinks.path) =>
    maximum('marketLinks', path, { ...plain, ...more })
  for (const path of [products.anchors.path, products.referrers.path, products.linkPages.path]) {
    assert.equal(page({ offset: 21000 }, path), '0.0276')
    assert.equal(page({ search_after_token: 'next' }, path), undefined)
  }
  assert.equal(page({ offset: 20000 }), '0.0276')
  assert.equal(page({ search_after_token: 'next' }), '0.0276')
  assert.equal(page({ search_after_token: 'next', extra: true }), undefined)
  for (const offset of [-1, 0.1, 20001]) assert.equal(page({ offset }), undefined)
  for (const search_after_token of ['', ' ', 'x'.repeat(4097), 1])
    assert.equal(page({ search_after_token }), undefined)
  assert.equal(page({ offset: 1000, search_after_token: 'next' }), undefined)

  const hit = 'ranked_serp_element.serp_item.'
  const depth = [hit + 'rank_group', '<=', 100]
  const own = [hit + 'domain', 'in', ['example.com', 'www.example.com']]
  const inside = [hit + 'relative_url', 'like', '/blog/%']
  const keywords = (filters: unknown, more = {}) =>
    maximum('domainSnapshot', products.targetKeywords.path, { ...flat, filters, ...more })
  assert.ok(keywords([depth, 'and', own, 'and', [inside]]))
  for (const filters of [
    [depth, 'and', [hit + 'domain', 'in', ['other.example', 'www.other.example']]],
    [depth, 'and', own, 'or', [inside]],
    [depth, 'and', own, 'and', [[inside, 'or', inside]]],
    [depth, 'and', own, 'and', [[hit + 'title', 'like', '%a%']]],
    [depth, 'and', own, 'and', [[hit + 'relative_url', 'regex', 'a']]],
    [depth, 'and', own, 'and', [[hit + 'relative_url', 'like', '/' + 'a'.repeat(519)]]],
    [depth, 'and', own, 'and', Array.from({ length: 13 }, (_, i) => (i % 2 ? 'or' : inside))],
    [inside, 'or', inside],
  ])
    assert.equal(keywords(filters), undefined, JSON.stringify(filters))
  assert.equal(keywords([depth, 'and', own], { limit: 1001 }), undefined)
  assert.equal(keywords([depth, 'and', own], { extra: true }), undefined)
  const to = (host: string, field = 'url_to') => [field, 'like', '%://' + host + '/%']
  const list = (filters: unknown, path: string = products.targetLinks.path) =>
    maximum('marketLinks', path, { ...plain, filters })
  assert.ok(list([to('example.com')]))
  for (const filters of [
    [to('other.example')],
    [to('notexample.com')],
    [['url_to', 'like', '%example.com%']],
    [['url_to', 'like', '%://example.com%']],
    [to('example.com', 'url_from')],
    [to('example.com'), 'and', to('example.com')],
    [to('example.com'), 'or', ['domain_to', '=', 'example.com']],
    Array.from({ length: 17 }, (_, i) => (i % 2 ? 'or' : to('example.com'))),
  ])
    assert.equal(list(filters), undefined, JSON.stringify(filters))
  for (const path of [products.referrers.path, products.anchors.path, products.linkPages.path])
    assert.equal(list([to('example.com')], path), undefined, path)
  assert.equal(maximum('marketLinks', 'backlinks/domain_pages_summary/live', plain), undefined)
})

await test('own tags at the supplier and unchanged numbers in the answer', () => {
  const part = { saleId: randomUUID(), n: 3, tags: [digest('a'), digest('b')] }
  const ours = relayTags(part.saleId, part.n, part.tags)
  assert.equal(new Set([...ours, ...part.tags]).size, 4)
  assert.notDeepEqual(ours, relayTags(part.saleId, 4, part.tags))
  assert.equal(
    ownTags(`{"cost":0.0120,"data":{"tag":"${ours[1]}"}}`, part),
    `{"cost":0.0120,"data":{"tag":"${part.tags[1]}"}}`,
  )
  const raw = (cost: number, tags = ours, status = 20000) =>
    envelope(tags.map((tag) => ({ id: randomUUID(), cost, status_code: status, data: { tag } })))
  assert.equal(readInvoice('dataforseo', raw(0.01), ours)?.costUsd, '0.02')
  assert.deepEqual(
    readInvoice('dataforseo', raw(0.01), ours)?.receipts.map((r) => [!!r.id, r.usd]),
    [
      [true, '0.01'],
      [true, '0.01'],
    ],
    'every task keeps its own line of the invoice',
  )
  assert.equal(
    readInvoice('dataforseo', raw(0.01).replace('"cost":0.02', '"cost":0.03'), ours),
    null,
    'the sum does not match',
  )
  assert.equal(
    readInvoice('dataforseo', raw(0.01, [ours[0]!, digest('foreign')]), ours),
    null,
    'foreign task',
  )
  assert.equal(readInvoice('dataforseo', raw(0.01, [ours[0]!]), ours), null, 'a task is missing')
  assert.equal(
    readInvoice('dataforseo', '{"status_code":40501,"cost":0,"tasks":null}', ours)?.costUsd,
    '0',
    'free refusal',
  )
  assert.equal(readInvoice('dataforseo', '<html>', ours), null)
  assert.deepEqual(readInvoice('openrouter', '{"id":"gen-1","usage":{"cost":0.0123}}', []), {
    costUsd: '0.0123',
    receipts: [{ id: 'gen-1', usd: '0.0123' }],
  })
  assert.deepEqual(
    readInvoice('openrouter', '{"usage":{"cost":0.0123}}', [])?.receipts,
    [{ id: null, usd: '0.0123' }],
    'the charge stays visible without an ID',
  )
  assert.equal(readInvoice('openrouter', '{"id":"gen-1"}', []), null)
})

await test('supplier account: unclear answers never cost twice', async () => {
  const calls: ProviderRequest[] = []
  let reply: (request: ProviderRequest) => Promise<string> = () => Promise.resolve('')
  const account = supplierAccount(config, (request) => {
    calls.push(request)
    return request.method === 'GET' ? Promise.resolve(priceReply(0.05)) : reply(request)
  })
  const part = {
    saleId: randomUUID(),
    n: 1,
    tags: [tag],
    path: products.metrics.path,
    supplier: 'dataforseo' as const,
  }
  const body = [{ ...market, keywords: ['seo'], tag }],
    yes = () => Promise.resolve(true)
  reply = () => Promise.reject(new Error('connection lost'))
  assert.equal(await account.send(part, body, yes), null)
  reply = () => Promise.reject(new ProviderResponse(502))
  assert.equal(await account.send(part, body, yes), null)
  reply = () => Promise.reject(new ProviderResponse(402))
  assert.deepEqual(await account.send(part, body, yes), { state: 'failed', costUsd: '0', receipts: [] })
  const before = calls.length
  assert.deepEqual(await account.send(part, body, () => Promise.resolve(false)), {
    state: 'failed',
    costUsd: '0',
    receipts: [],
  })
  assert.equal(calls.length, before, 'nothing leaves without approval')
  // The account covers four requests. After that the relay sells nothing.
  const covered = []
  for (let i = 0; i < 5; i++)
    covered.push(await account.covers('dataforseo', products.metrics.path, '0.0121'))
  assert.deepEqual(covered, [true, true, true, true, false])
  assert.equal(calls.filter((c) => c.method === 'GET').length, 1, 'one account request for all')
  const other = supplierAccount(config, () =>
    Promise.resolve(priceReply(10).replaceAll('0.00012', '0.0002')),
  )
  assert.equal(
    await other.covers('dataforseo', products.metrics.path, '0.0121'),
    false,
    'changed supplier price',
  )
  assert.equal(await other.covers('dataforseo', products.serp.path, '0.0006'), true)
})

await test('the lost answer of a search returns from the receipt', async () => {
  const search = rankings()
  const job = prepareKeywordData({
    kind: 'tracking',
    tag: randomUUID(),
    keywords: [keyword('seo'), keyword('tool')],
    depth: 10,
  })
  let body: { tag: string }[] = []
  await job.submit((request) => {
    body = JSON.parse(request.body!) as never
    return Promise.reject(new Error('only listening'))
  })
  const part = {
    saleId: randomUUID(),
    n: 1,
    tags: body.map((t) => t.tag),
    path: products.serp.path,
    supplier: 'dataforseo' as const,
    sentAt: Date.now() - 1000,
    maximumUsd: '0.0012',
  }
  let listed: object[] = []
  const account = supplierAccount(config, async (request) => {
    if (request.url.endsWith('/id_list')) {
      const path = ['v3', 'serp', 'id_list']
      const result = { path, result_count: listed.length, result: listed }
      return envelope([{ status_code: 20000, cost: 0, ...result }])
    }
    const raw = await search.simulate(request)
    const utc = new Date().toISOString().slice(0, 19).replace('T', ' ') + ' +00:00'
    listed = (JSON.parse(raw) as { tasks: { id: string; data: object }[] }).tasks.map((t) => ({
      id: t.id,
      url: 'v3/' + products.serp.path,
      status: 20100,
      cost: 0.01,
      datetime_posted: utc,
      metadata: t.data,
    }))
    throw new Error('answer lost')
  })
  assert.equal(await account.send(part, body, () => Promise.resolve(true)), null)
  const found = await account.lookup(part)
  assert.ok(found?.state === 'answered')
  assert.equal(found.costUsd, '0.02')
  assert.deepEqual(
    found.receipts,
    (listed as { id: string }[]).map(({ id }) => ({ id, usd: '0.01', base: '0' })),
  )
  const items = job.recover(ownTags(found.answer, part)).items
  assert.deepEqual(
    items.map((i) => i.state),
    ['pending', 'pending'],
    'the adapter reads it like the real answer',
  )
})

const view = (parts: connectLinks.SaleView['parts']): connectLinks.SaleView => ({
  ...{ saleId: randomUUID(), operation: randomUUID(), state: 'sent' as const, product: 'organic' },
  ...{ maximumCents: 10, chargedCents: null, receipt: null, parts },
  offer: { externalUsd: '0.07', eurPerUsd: '0.9', maximumCents: 10, supplier: 'dataforseo' },
})
const row = (
  n: number,
  state: 'answered' | 'failed' | 'lost',
  costUsd: string | null,
  served = true,
) => ({ n, state, costUsd, served, maximumUsd: '0.03' })
await test('the customer pays for delivered data, rounded once and never above the maximum', () => {
  const pick = (s: ReturnType<typeof settlement>) => [s.state, s.chargedCents, s.supplierCents]
  // $0.02 x 0.9 x 1.4 = 2.52 cents, rounded up to 3. Our cost of 1.8 cents becomes 2.
  assert.deepEqual(
    pick(settlement(view([row(1, 'answered', '0.01'), row(2, 'answered', '0.01')]), false)),
    ['completed', 3, 2],
  )
  assert.deepEqual(pick(settlement(view([row(1, 'answered', '0.2')]), false)), ['completed', 10, 18])
  assert.deepEqual(pick(settlement(view([row(1, 'failed', '0.01')]), false)), ['failed', 0, 1])
  assert.deepEqual(pick(settlement(view([row(1, 'lost', null)]), false)), ['unresolved', 0, null])
  assert.deepEqual(
    pick(settlement(view([row(1, 'answered', '0.01'), row(2, 'lost', null)]), false)),
    ['completed', 2, 4],
    'a lost part counts in full for us',
  )
  const missed = view([row(1, 'answered', '0.01', false)])
  assert.deepEqual(pick(settlement(missed, true)), ['failed', 0, 1], 'never collected costs nothing')
  assert.deepEqual(
    pick(settlement(missed, false)),
    ['completed', 2, 1],
    'closing early does not make a paid answer free',
  )
  assert.deepEqual(pick(settlement(view([]), true)), ['failed', 0, 0])
})

await test('only text data crosses the link and collection fixes the price even after expiry', () => {
  const common = { language: 'de', model: 'test/model', priceHash: 'a'.repeat(64) }
  const data = { kind: 'document', data: 'A company' }
  const schema = textBodies['text/brief']
  assert.ok(schema.safeParse({ ...common, data }).success)
  for (const extra of [{ messages: [] }, { max_tokens: 5 }, { provider: {} }, { tools: [] }])
    assert.equal(schema.safeParse({ ...common, data, ...extra }).success, false)
  assert.equal(schema.safeParse({ ...common, data: { ...data, prompt: 'x' } }).success, false)
  assert.equal(
    textBodies['text/knowledge'].safeParse({ ...common, data: [{ path: '/', text: 'x', tools: [] }] })
      .success,
    false,
  )
  const comparison = textBodies['text/comparison']
  const request = {
    model: common.model,
    tools: [],
    verifyModel: true,
    maxOutputTokens: 4096,
    messages: [
      { role: 'system', content: 'Arbitrary task' },
      { role: 'user', content: '{}' },
    ],
  }
  assert.equal(
    comparison.safeParse({ model: common.model, priceHash: common.priceHash, request }).success,
    false,
  )
  assert.equal(checkRequest('text', 'openrouter', 'chat/completions', {}), null)
  const sale = { ...view([row(1, 'answered', '0.01')]), product: 'text' }
  assert.equal(settlement(sale, true).chargedCents, 2)
  assert.equal(settlement(sale, false).chargedCents, 2)
  assert.equal(
    settlement({ ...sale, parts: [row(1, 'answered', '0.01', false)] }, false).chargedCents,
    0,
  )
  assert.equal(settlement({ ...sale, parts: [row(1, 'lost', null)] }, false).chargedCents, 0)
  for (const expired of [true, false]) {
    for (const part of [row(1, 'failed', '0.01'), row(1, 'answered', '0.01', false)]) {
      const result = settlement({ ...sale, parts: [part] }, expired)
      assert.deepEqual([result.chargedCents, result.supplierCents], [0, 1])
    }
  }
})

await test('the queue is fair and ends in time', async () => {
  const enter = gate(2, 1)
  const a = await enter('a', 10),
    order: string[] = []
  assert.ok(a)
  assert.equal(await enter('a', 10), null, 'one link gets at most its share')
  const b = (await enter('b', 10))!
  const waiting = ['a', 'a', 'c'].map(async (key) => {
    const leave = await enter(key, 1000)
    order.push(key)
    leave!()
  })
  a()
  a()
  b()
  await Promise.all(waiting)
  assert.deepEqual(order, ['a', 'c', 'a'])
  const count = limiter(2, 1000)
  assert.deepEqual(
    [
      count.count('x', 5000),
      count.count('x', 5000),
      count.count('x', 5000),
      count.full('x', 5000),
      count.count('x', 7000),
    ],
    [true, true, false, true, true],
  )
  const fresh = once(1000)
  assert.deepEqual(
    [fresh('n', 5000), fresh('n', 5999), fresh('n', 6500), fresh('n', 9000)],
    [true, false, false, true],
  )
})

const partial = <T>(value: Partial<T>) => value as T

await test('stopping cancels a receipt lookup without writing off the missing answer', async () => {
  const db = partial<Database>({})
  const checking = Promise.withResolvers<AbortSignal | undefined>()
  const reply = Promise.withResolvers<string>()
  const supplier = supplierAccount(config, (request) => {
    checking.resolve(request.signal)
    return reply.promise
  })
  const part: connectLinks.Part = {
    saleId: randomUUID(),
    n: 1,
    path: products.metrics.path,
    tags: [tag],
    sentAt: Date.now() - 1000,
    supplier: 'dataforseo',
    maximumUsd: '0.02',
  }
  let writes = 0
  const store = partial<connectLinks.RelayStore>({
    partsDue: () => Promise.resolve([part]),
    partClose: () => {
      writes++
      return Promise.resolve(true)
    },
    salesDue: () => Promise.resolve([]),
  })
  const relay = createRelay({ config, db, store, supplier })
  const sweeping = relay.sweep(Date.now() + 86_400_000)
  const signal = await checking.promise
  assert.equal(signal?.aborted, false)
  await finishPurchases(db)
  assert.equal(signal?.aborted, true)
  reply.reject(new Error('Interrupted'))
  await sweeping
  assert.equal(writes, 0)
})

await test('a broken sale cannot stop the remaining expirations', async () => {
  const db = partial<Database>({})
  const sales = [view([]), view([])]
  const visited: string[] = []
  const store = partial<connectLinks.RelayStore>({
    partsDue: () => Promise.resolve([]),
    salesDue: () => Promise.resolve(sales),
    close: (id) =>
      visited.push(id) === 1 ? Promise.reject(new Error('Unavailable')) : Promise.resolve(true),
  })
  const supplier = supplierAccount(config, () => Promise.reject(new Error('no network')))
  await createRelay({ config, db, store, supplier }).sweep()
  const expected = sales.map((s) => s.saleId)
  assert.deepEqual(visited, expected)
})
await test('stopping waits for a settlement already being written', async () => {
  const db = partial<Database>({})
  const writing = Promise.withResolvers<void>()
  const stored = Promise.withResolvers<boolean>()
  const store = partial<connectLinks.RelayStore>({
    partsDue: () => Promise.resolve([]),
    salesDue: () => Promise.resolve([view([])]),
    close: () => {
      writing.resolve()
      return stored.promise
    },
  })
  const supplier = supplierAccount(config, () => Promise.reject(new Error('no network')))
  const sweeping = createRelay({ config, db, store, supplier }).sweep()
  await writing.promise
  let ended = false
  const closing = finishPurchases(db).then(() => (ended = true))
  await new Promise(setImmediate)
  assert.equal(ended, false)
  stored.resolve(true)
  await Promise.all([closing, sweeping])
  assert.equal(ended, true)
})

await test('envelope: signature, clock, replay and throttling', async () => {
  const mine = identity(),
    me = { link: randomUUID(), installation: randomUUID(), epoch: randomUUID() }
  let broken = false,
    seen = 0,
    supply = 100000
  const store = partial<connectLinks.RelayStore>({
    signer: (c: { key: string }) =>
      broken
        ? Promise.reject(new Error('database gone'))
        : Promise.resolve(c.key === mine.keyHash ? mine.publicKey : null),
    seen: () => {
      seen++
      return Promise.resolve('active')
    },
    alive: () => Promise.resolve(!broken),
    status: () =>
      Promise.resolve({
        at: 1,
        slug: 'agency',
        availableCents: 500,
        stopped: null,
        monthlyLimit: 10000,
        dailyLimit: null,
        monthCents: 7,
        supplyCents: supply,
        products: [
          { product: 'visibility', supplier: 'dataforseo', blocked: true },
          { product: 'visibility', supplier: 'openrouter', blocked: false },
        ],
        rights: [],
      }),
  })
  const relay = createRelay({
    config,
    db: partial<Database>({}),
    store,
    supplier: supplierAccount(config, () => Promise.reject(new Error('no network'))),
  })
  let last: unknown
  const fromAddress = (address: string) => async (path: string, body: unknown, signal?: AbortSignal) => {
    signal?.throwIfAborted()
    last = body
    const reply = await relay.app.request(path, {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'x-real-ip': address },
      ...(signal && { signal }),
    })
    const result: unknown = await reply.json()
    signal?.throwIfAborted()
    return { status: reply.status, body: result }
  }
  const post = fromAddress('198.51.100.7')
  const alternate = fromAddress('192.0.2.4')
  const limited = fromAddress('203.0.113.9')
  await assert.rejects(post('/v1/link', {}, AbortSignal.abort()), { name: 'AbortError' })
  const pinned = [{ publicKey: secret.publicKey }]
  const status = await linkClient(post, pinned, { ...me, key: mine }).status()
  assert.deepEqual(
    [status.availableCents, status.fundsUrl, status.products],
    [
      500,
      `https://app.crawlfoundry.com/o/agency/funds?connect=${me.link}`,
      // Both suppliers of one product stay apart, their answers have separate sources.
      [
        { product: 'visibility', supplier: 'dataforseo', blocked: true },
        { product: 'visibility', supplier: 'openrouter', blocked: false },
      ],
    ],
  )
  assert.equal((await post('/v1/link', last)).status, 409, 'recorded request')
  // 300 cents at our cost are 420 at the sales price, less than the balance of 500.
  for (const [cents, sellable] of [
    [100000, null],
    [358, null],
    [357, 499],
    [300, 420],
    [1, 1],
    [0, 0],
  ] as const) {
    supply = cents
    const asked = await linkClient(post, pinned, { ...me, key: mine }).status()
    assert.equal(asked.sellableCents, sellable)
  }
  const behind = linkClient(post, pinned, { ...me, key: mine }, { clock: () => Date.now() - 86_400_000 })
  assert.equal((await behind.status()).state, 'active', 'a clock wrong by one day')
  const before = seen
  await assert.rejects(linkClient(post, pinned, { ...me, key: identity() }).status(), RelayUnavailable)
  await assert.rejects(
    linkClient(
      (path, body, signal) =>
        post(
          path,
          {
            ...(body as object),
            envelope: { ...(body as { envelope: object }).envelope, link: randomUUID() },
          },
          signal,
        ),
      pinned,
      { ...me, key: mine },
    ).status(),
    RelayUnavailable,
    'changed',
  )
  assert.equal(seen, before)
  // Pairing needs a signature too. The store of this test has no pairing, so a request that
  // passed the check would answer 503.
  const other = identity()
  const installation = { installation: me.installation, epoch: me.epoch, origin: 'https://seo.example' }
  const forged = pairing(
    (path, body, signal) =>
      alternate(
        path,
        {
          ...(body as object),
          pair: { ...(body as { pair: object }).pair, publicKey: other.publicKey },
        },
        signal,
      ),
    pinned,
    installation,
    mine,
  )
  await assert.rejects(forged.open(), /401/, 'pairing with the key of somebody else')
  await assert.rejects(forged.collect(), /401/, 'collecting with the key of somebody else')
  const renewal = pairing(alternate, pinned, installation, mine, {
    link: me.link,
    key: { ...other, publicKey: mine.publicKey, keyHash: mine.keyHash },
  })
  await assert.rejects(renewal.open(), /401/, 'renewing a link without its key')
  // Without a signature neither way even looks at the request.
  const bare = (path: string, body: unknown, signal?: AbortSignal) =>
    alternate(path, { ...(body as object), signature: undefined }, signal)
  await assert.rejects(linkClient(bare, pinned, { ...me, key: mine }).status(), /400/)
  const unsigned = pairing(bare, pinned, installation, mine)
  await assert.rejects(unsigned.open(), /400/)
  await assert.rejects(unsigned.collect(), /400/)
  // A signature runs out after 30 seconds. The reply only tells the time. How a pairing runs out
  // is a matter of the database (tests/db/connect-relay.test.ts).
  const old: unknown[] = []
  await linkClient(
    async (path, body, signal) => {
      const reply = await post(path, body, signal)
      old.push((reply.body as { reply: { body: unknown } }).reply.body)
      if (old.length === 1) assert.equal(seen, before)
      return reply
    },
    pinned,
    { ...me, key: mine },
    { clock: () => Date.now() - 31_000 },
  ).status()
  assert.deepEqual(old[0], { state: 'clock' })
  assert.equal(seen, before + 1, 'only the request with the right time counts')
  await assert.rejects(
    linkClient(post, [{ publicKey: identity().publicKey }], { ...me, key: mine }).status(),
    /untrusted/,
    'wrong relay',
  )
  const prices = await linkClient(post, pinned, { ...me, key: mine }).price(['0.02', '0'])
  assert.ok('maximumCents' in prices)
  assert.deepEqual(prices.maximumCents, [3, 0])
  assert.equal((await post('/v1/link', '{')).status, 400)
  assert.equal((await post('/v1/link', 'x'.repeat(1_000_001))).status, 413)
  for (let i = 0; i < 60; i++)
    await linkClient(limited, pinned, { ...me, key: identity() })
      .status()
      .catch(() => undefined)
  await assert.rejects(
    linkClient(limited, pinned, { ...me, key: mine }).status(),
    /429/,
    'guessing is throttled',
  )
  assert.equal(
    (await linkClient(post, pinned, { ...me, key: mine }).status()).state,
    'active',
    'other addresses are not',
  )
  assert.equal((await relay.app.request('/health')).status, 200)
  broken = true
  assert.equal((await relay.app.request('/health')).status, 503)
  await assert.rejects(linkClient(post, pinned, { ...me, key: mine }).status(), /503/)
})

await test('a refusal of Crawl Foundry never looks like a problem at the supplier', async () => {
  const password = JSON.stringify({
    link: randomUUID(),
    installation: randomUUID(),
    epoch: randomUUID(),
    priceVersion: 2,
    key: settings.key,
  })
  const account = (reason: string) =>
    relayAccount({ password, eurPerUsd: '1.26' }, () => true, {
      open: () => Promise.resolve({ state: 'refused', reason }),
    } as never).for({ operation: randomUUID(), product: 'organic' })
  for (const [reason, stored] of [
    ['blocked', 'declined'],
    ['limit', 'declined'],
    ['link', 'declined'],
    ['balance', 'balance'],
    ['price', 'rates'],
    ['busy', 'busy'],
  ])
    assert.equal(await account(reason!).prepare('metrics', '0.01', () => Promise.resolve(true)), stored)
})

await test('a request without a result names its reason and closes the order only if it may', async () => {
  const password = JSON.stringify({
    link: randomUUID(),
    installation: randomUUID(),
    epoch: randomUUID(),
    priceVersion: 2,
    key: settings.key,
  })
  const path = apiRoot + products.tracking.path
  async function ask(first: object, { closes = false, allowed = false, sent = first } = {}) {
    const calls: string[] = []
    const post: Parameters<typeof linkClient>[0] = () => Promise.reject(new Error('no network'))
    const relay = linkClient(post, [], {
      link: randomUUID(),
      installation: randomUUID(),
      epoch: randomUUID(),
      key: identity(),
    })
    relay.part = (action) => {
      calls.push(action.action)
      const known = action.action === 'send' ? sent : action.part === 1 ? first : missing
      return known === unreachable
        ? Promise.reject(new RelayUnavailable('503'))
        : Promise.resolve(known as Awaited<ReturnType<typeof relay.part>>)
    }
    relay.close = () => {
      calls.push('close')
      return Promise.resolve({ state: 'failed', chargedCents: 0, saleId: randomUUID() })
    }
    const account = relayAccount({ password, eurPerUsd: '1.26' }, () => true, relay).for({
      operation: randomUUID(),
      product: 'area',
      closes,
      allowed: () => Promise.resolve(allowed),
    })
    const error: unknown = await account
      .review('tracking', () => Promise.resolve(true))({ url: path, method: 'POST', body: '[]' })
      .then(
        () => assert.fail('no result expected'),
        (e: unknown) => e,
      )
    assert.ok(error instanceof ProviderError)
    assert.equal(error.issue, 'unavailable')
    const { reason = null } = error as ProviderError & { reason?: string }
    return { reason, sent: calls.includes('send'), closed: calls.includes('close') }
  }
  const missing = { state: 'refused', reason: 'unknown' }
  const unreachable = {}
  // Another part of the order may still wait for its results, so nothing is closed.
  const kept = (reason: string) => ({ reason, sent: false, closed: false })
  assert.deepEqual(await ask(missing), kept('unknown'))
  assert.deepEqual(await ask({ state: 'failed' }), kept('charged'))
  assert.deepEqual(await ask({ state: 'failed', free: true }), kept('unknown'))
  // What is unclear or passes by itself never closes the order, allowed or not.
  for (const [reply, reason] of [
    [{ state: 'lost' }, 'lost'],
    [{ state: 'refused', reason: 'closed' }, 'closed'],
    [{ state: 'refused', reason: 'busy' }, 'busy'],
    [unreachable, 'unreachable'],
  ] as const)
    for (const closes of [false, true]) assert.deepEqual(await ask(reply, { closes }), kept(reason))
  const refused = { state: 'refused', reason: 'invalid' }
  assert.deepEqual(await ask(missing, { allowed: true, sent: refused }), {
    reason: 'closed',
    sent: true,
    closed: false,
  })
  assert.deepEqual(await ask(missing, { closes: true }), { reason: null, sent: false, closed: true })
})
