// Lists of one folder, page or host name from order to delivery. Every answer is
// simulated, the transport never opens a connection.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MarketPlan, MarketSelection, QuoteMarket } from '@crawlfoundry/contracts/market-library'
import type { MarketTarget } from '@crawlfoundry/contracts/market-target'
import type { MarketReport } from '@crawlfoundry/contracts/market-reports'
import { nativeMarket } from '@crawlfoundry/core/dataforseo'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import type { Transport } from '@crawlfoundry/core/providers'
import { Unbought } from '../../packages/core/src/fault.ts'
import {
  freshTerms,
  frozen,
  standardRows,
  terms,
  validateMarketPlan,
} from '../../packages/core/src/market-plan.ts'
import { targetRequest } from '../../packages/core/src/providers/dataforseo-target.ts'
import { rereadMarket } from '../../packages/core/src/providers/dataforseo-market.ts'
import { priceReply } from '../dataforseo-rates.ts'

const day = new Date().toISOString().slice(0, 10)
const domain = 'shop.example'
const settings = {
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
  domainSnapshot: { rows: 1000 },
  marketLinks: { rows: 1000 },
}
const config = productionSupplier.parse(settings)
const folder = { scope: 'folder', path: '/blog' } as const
const page = { scope: 'page', path: '/blog/a' } as const
const home = { scope: 'page', path: '/' } as const
const host = { scope: 'host', path: '' } as const
type Type = 'targetKeywords' | 'targetPages' | 'targetReferrers' | 'targetLinks'
const isLinks = (type?: string) => type === 'targetReferrers' || type === 'targetLinks'

const request = (report?: MarketReport) => ({
  // Read like every request. The purchase key depends on the order of the fields.
  selection: MarketSelection.parse({
    kind: isLinks(report?.type) ? 'marketLinks' : 'domainSnapshot',
    domain,
    page: 1,
    from: day,
    to: day,
    market: {
      market: 'DE',
      language: 'de',
      device: 'desktop',
      engine: 'google',
      location: null,
    },
  }),
  refresh: false,
  ...(report && { report }),
})
function order(type: Type, target: MarketTarget) {
  const wanted = request({ type, target })
  return terms({ ...wanted, ...frozen(wanted, config) }, config)
}

const sent: Record<string, unknown>[] = []
// Sends one order and answers with the given rows. `echo` changes the receipt.
function run(plan: MarketPlan, items: unknown[] | null, reply = {}, echo: Record<string, unknown> = {}) {
  const links = plan.selection.kind === 'marketLinks'
  const name = links
    ? 'backlinks'
    : plan.report?.type === 'targetPages'
      ? 'relevant_pages'
      : 'ranked_keywords'
  const path = links ? ['backlinks', name, 'live'] : ['dataforseo_labs', 'google', name, 'live']
  const transport: Transport = (req) => {
    if (req.method === 'GET') return Promise.resolve(priceReply())
    const [body] = JSON.parse(req.body ?? '[]') as [Record<string, unknown>]
    sent.push(body)
    const cost = links ? 0.024 : 0.012
    const task = {
      id: randomUUID(),
      cost,
      status_code: 20000,
      path: ['v3', ...path],
      data: {
        api: links ? 'backlinks' : 'dataforseo_labs',
        function: name,
        ...(!links && { se_type: 'google' }),
        ...body,
        ...echo,
      },
      result_count: 1,
      result: [
        {
          target: domain,
          ...(links
            ? { mode: body.mode }
            : { se_type: 'google', location_code: 2276, language_code: 'de' }),
          total_count: items?.length ?? 0,
          items_count: items?.length ?? 0,
          items,
          ...reply,
        },
      ],
    }
    return Promise.resolve(
      JSON.stringify({ status_code: 20000, cost, tasks_count: 1, tasks_error: 0, tasks: [task] }),
    )
  }
  return nativeMarket(config, randomUUID(), plan, null, false, () => Promise.resolve(true), transport)
}
async function delivered(plan: MarketPlan, items: unknown[] | null, reply = {}) {
  const outcome = await run(plan, items, reply)
  assert.equal(outcome.state, 'complete', JSON.stringify(outcome))
  return outcome
}
function report(outcome: Awaited<ReturnType<typeof delivered>>) {
  assert.ok(outcome.state === 'complete' && 'report' in outcome.body)
  return outcome.body
}
const ranking = (phrase: string, path: string, name = domain) => ({
  se_type: 'google',
  keyword_data: { se_type: 'google', location_code: 2276, language_code: 'de', keyword: phrase },
  ranked_serp_element: {
    se_type: 'google',
    is_lost: false,
    serp_item: {
      se_type: 'google',
      type: 'organic',
      domain: name,
      url: 'https://' + name + path,
      rank_group: 4,
      rank_absolute: 5,
      etv: 12.5,
    },
  },
})
const pageRow = (path: string) => ({
  se_type: 'google',
  page_address: 'https://' + domain + path,
  metrics: { organic: { count: 3, etv: 9 } },
})
const link = (from: string, path: string) => ({
  type: 'backlink',
  domain_from: from,
  domain_to: domain,
  url_from: 'https://' + from + '/post',
  url_to: 'https://' + domain + path,
  is_lost: false,
})

await test('each target sends its exact filter with at most eight conditions', () => {
  const hit = 'ranked_serp_element.serp_item.'
  const fixed = [
    [hit + 'rank_group', '<=', 100],
    'and',
    [hit + 'domain', 'in', [domain, 'www.' + domain]],
  ]
  const path = hit + 'relative_url'
  const keywords = (target: MarketTarget) => targetRequest('targetKeywords', domain, target).filters
  assert.deepEqual(keywords(host), fixed)
  assert.deepEqual(keywords(folder), [
    ...fixed,
    'and',
    [[path, '=', '/blog'], 'or', [path, 'like', '/blog/%'], 'or', [path, 'like', '/blog?%']],
  ])
  assert.deepEqual(keywords(page), [
    ...fixed,
    'and',
    [
      [path, 'in', ['/blog/a', '/blog/a/']],
      'or',
      [path, 'like', '/blog/a?%'],
      'or',
      [path, 'like', '/blog/a/?%'],
    ],
  ])
  assert.deepEqual(keywords(home), [
    ...fixed,
    'and',
    [[path, 'in', ['/', '']], 'or', [path, 'like', '/?%']],
  ])
  const patterns = (type: Type, target: MarketTarget) =>
    targetRequest(type, domain, target).filters?.flatMap((part) =>
      typeof part === 'string' ? [] : [part[2]],
    )
  const both = (...ends: string[]) =>
    [domain, 'www.' + domain].flatMap((name) => ends.map((end) => '%://' + name + end))
  assert.deepEqual(patterns('targetPages', host), both('/%'))
  assert.deepEqual(patterns('targetPages', folder), both('/blog', '/blog/%', '/blog?%'))
  for (const type of ['targetLinks', 'targetReferrers'] as const) {
    assert.deepEqual(patterns(type, folder), both('/blog', '/blog/%', '/blog?%'))
    assert.deepEqual(patterns(type, page), both('/blog/a', '/blog/a/', '/blog/a?%', '/blog/a/?%'))
    assert.deepEqual(patterns(type, home), both('', '/', '?%', '/?%'))
    assert.deepEqual(targetRequest(type, domain, host).filters, [
      ['domain_to', '=', domain],
      'or',
      ['domain_to', '=', 'www.' + domain],
    ])
  }
})

await test('sort, mode and quantity belong to the kind of list', async () => {
  await run(order('targetKeywords', folder), [])
  assert.deepEqual(sent.at(-1)?.order_by, [
    'ranked_serp_element.serp_item.etv,desc',
    'ranked_serp_element.serp_item.rank_group,asc',
  ])
  assert.equal(sent.at(-1)?.limit, 500)
  await run(order('targetReferrers', folder), [])
  assert.equal(sent.at(-1)?.mode, 'one_per_domain')
  assert.equal(sent.at(-1)?.limit, 100)
  await run(order('targetLinks', folder), [])
  assert.equal(sent.at(-1)?.mode, 'as_is')
  assert.ok(sent.at(-1)?.order_by)
  assert.equal(standardRows('domainSnapshot', { type: 'targetPages', target: folder }), 100)
})

await test('a receipt with another filter, sort, mode or domain stays pending', async () => {
  const changes = [
    { filters: null },
    { filters: [] },
    { filters: [...(targetRequest('targetLinks', domain, folder).filters ?? [])].reverse() },
    { filters: targetRequest('targetLinks', domain, page).filters },
    { order_by: null },
    { mode: 'as_is' },
    { target: 'other.example' },
  ]
  for (const change of changes) {
    const before = sent.length
    const outcome = await run(
      order('targetReferrers', folder),
      [link('ref.example', '/blog')],
      {},
      change,
    )
    assert.deepEqual(outcome, { state: 'pending' }, JSON.stringify(change))
    assert.equal(sent.length, before + 1)
  }
})

await test('rows outside the target are left out and the list becomes an excerpt', async () => {
  const keywords = report(
    await delivered(order('targetKeywords', folder), [
      ranking('rosen', '/blog/rosen'),
      ranking('tulpen', '/blogger'),
      ranking('nelken', '/blog/nelken', 'www.' + domain),
      ranking('astern', '/blog/astern', 'magazin.' + domain),
    ]),
  )
  assert.equal(keywords.kind, 'targetReport')
  assert.equal(keywords.report.rows.length, 2)
  assert.equal(keywords.partial, true)
  assert.equal(keywords.total, undefined)
  const pages = report(
    await delivered(order('targetPages', folder), [pageRow('/blog/a'), pageRow('/shop')]),
  )
  assert.equal(pages.report.rows.length, 1)
  assert.equal(pages.partial, true)
  const none = report(await delivered(order('targetPages', folder), [pageRow('/shop')]))
  assert.deepEqual([none.report.rows.length, none.partial], [0, true])
  // Everything inside and nothing missing is a complete list.
  assert.equal(report(await delivered(order('targetPages', folder), [pageRow('/blog')])).partial, false)
  // A host that is not even part of the domain is another order.
  const foreign = await run(order('targetKeywords', folder), [
    ranking('rosen', '/blog', 'other.example'),
  ])
  assert.equal(foreign.state, 'failed')
})

await test('a paid keyword list without a row inside is an empty excerpt', async () => {
  const outside = [ranking('rosen', '/blogger/a'), ranking('tulpen', '/blog_teile')]
  const body = report(await delivered(order('targetKeywords', folder), outside, { total_count: 40 }))
  assert.deepEqual([body.report.rows, body.partial, body.total], [[], true, undefined])
  // The same answer after it was kept, with addresses the former reader had cut.
  const answer = {
    id: randomUUID(),
    path: ['v3'],
    cost: '0.0122',
    status_code: 20000,
    data: {},
    result_count: 1,
    result: [
      {
        target: domain,
        se_type: 'google',
        location_code: 2276,
        language_code: 'de',
        total_count: 40,
        items_count: 2,
        items: [ranking('rosen', '/blogger/a'), ranking('konto', '/..')],
      },
    ],
  }
  const before = sent.length
  const again = rereadMarket(randomUUID(), order('targetKeywords', folder), day, answer)
  assert.ok(again?.state === 'complete' && 'report' in again.body)
  assert.deepEqual([again.body.report.rows, again.body.partial], [[], true])
  // For the host name the path does not decide.
  const whole = rereadMarket(randomUUID(), order('targetKeywords', host), day, answer)
  assert.ok(whole?.state === 'complete' && 'report' in whole.body)
  assert.equal(whole.body.report.rows.length, 2)
  assert.equal(sent.length, before)
})

await test('a detail missing in a row never costs the paid list', async () => {
  const full = ranking('rosen', '/blog/rosen')
  const { rank_group, url } = full.ranked_serp_element.serp_item
  const bare = {
    keyword_data: { keyword: 'rosen' },
    ranked_serp_element: { last_updated_time: null, serp_item: { domain, url, rank_group } },
  }
  const words = report(await delivered(order('targetKeywords', folder), [bare]))
  assert.deepEqual([words.report.rows.length, words.partial], [1, false])
  const { page_address, metrics } = pageRow('/blog/a')
  const sheets = report(await delivered(order('targetPages', folder), [{ page_address, metrics }]))
  assert.deepEqual([sheets.report.rows.length, sheets.partial], [1, false])
  const short = { ...link('one.example', '/blog/a'), type: undefined, is_lost: undefined }
  for (const type of ['targetLinks', 'targetReferrers'] as const) {
    const body = report(await delivered(order(type, folder), [short], { mode: undefined }))
    assert.equal(body.report.rows.length, 1, type)
  }
  // A stated value that contradicts the order still rejects the answer.
  const foreign = { ...full, keyword_data: { ...full.keyword_data, location_code: 2040 } }
  assert.equal((await run(order('targetKeywords', folder), [foreign])).state, 'failed')
})

await test('a path that is not stored keeps its row, its values and only the host', async () => {
  const blog = { scope: 'folder', path: '/blog' } as const
  const cut = { url: 'https://' + domain + '/', cut: true }
  const keywords = report(
    await delivered(order('targetKeywords', blog), [
      ranking('konto', '/blog/login'),
      ranking('a', '/b'),
    ]),
  )
  assert.ok(keywords.kind === 'targetReport' && keywords.report.type === 'targetKeywords')
  assert.deepEqual(keywords.report.rows, [
    { phrase: 'konto', organic: [{ position: 4, absolute: 5, ...cut }], traffic: 12.5 },
  ])
  const pages = report(await delivered(order('targetPages', blog), [pageRow('/blog/login')]))
  assert.ok(pages.kind === 'targetReport' && pages.report.type === 'targetPages')
  assert.deepEqual([pages.partial, pages.report.rows.length], [false, 1])
  const [first] = pages.report.rows
  assert.deepEqual({ url: first?.url, cut: first?.cut }, cut)
  const links = report(
    await delivered(order('targetLinks', blog), [
      { ...link('one.example', '/blog/login'), url_from: 'https://one.example/login' },
      link('two.example', '/blog/login/a'),
    ]),
  )
  assert.ok(links.kind === 'targetLinkReport')
  assert.deepEqual(
    links.report.rows.map(({ from, to, fromCut, toCut }) => ({ from, to, fromCut, toCut })),
    [
      { from: 'https://one.example/', to: cut.url, fromCut: true, toCut: true },
      { from: 'https://two.example/post', to: cut.url, fromCut: undefined, toCut: true },
    ],
  )
  for (const body of [keywords, pages, links])
    assert.doesNotMatch(JSON.stringify(body.report.rows), /login/)
})

await test('an order refused through Connect without a purchase ends unbought', async () => {
  for (const type of ['targetKeywords', 'targetPages', 'targetReferrers', 'targetLinks'] as const) {
    const refuse: Transport = (req) =>
      req.method === 'GET' ? Promise.resolve(priceReply()) : Promise.reject(new Unbought())
    const plan = order(type, folder)
    const begin = () => Promise.resolve(true)
    const outcome = await nativeMarket(config, randomUUID(), plan, null, false, begin, refuse)
    assert.deepEqual(outcome, { state: 'unbought' }, type)
  }
})

await test('links of a target keep no row count on the receipt and never state a total', async () => {
  for (const type of ['targetReferrers', 'targetLinks'] as const) {
    const outcome = await delivered(
      order(type, folder),
      [link('one.example', '/blog/a'), link('two.example', '/shop')],
      { total_count: 900 },
    )
    assert.ok(!('backlinkRows' in outcome), type)
    assert.ok(!('list' in outcome), type)
    const body = report(outcome)
    assert.deepEqual(
      [body.kind, body.partial, body.total, body.report.rows.length],
      ['targetLinkReport', true, undefined, 1],
    )
  }
  // The answer has to be grouped as ordered.
  const other = await run(order('targetReferrers', folder), [link('one.example', '/blog')], {
    mode: 'as_is',
  })
  assert.equal(other.state, 'failed')
})

await test('an empty answer is saved, with or without a stated total', async () => {
  for (const total_count of [0, null])
    for (const items of [null, []])
      for (const type of ['targetKeywords', 'targetPages', 'targetReferrers', 'targetLinks'] as const) {
        const empty = { total_count, items_count: 0 }
        const body = report(await delivered(order(type, folder), items, empty))
        assert.deepEqual(body.report.rows, [], type + ' ' + String(total_count))
        assert.equal(body.partial, isLinks(type))
      }
})

await test('scoped rows survive a null total', async () => {
  for (const [type, row] of [
    ['targetLinks', link('one.example', '/blog')],
    ['targetReferrers', link('one.example', '/blog')],
    ['targetKeywords', ranking('rosen', '/blog/rosen')],
    ['targetPages', pageRow('/blog/rosen')],
  ] as const) {
    const data = report(await delivered(order(type, folder), [row], { total_count: null }))
    assert.equal(data.report.rows.length, 1)
    assert.ok(!('total' in data))
  }
})

await test('an approved order keeps its own filter after the code has changed', async () => {
  const plan = order('targetLinks', folder)
  const old = MarketPlan.parse({
    ...plan,
    filters: [['url_to', 'like', '%://' + domain + '/blog%']],
    mode: undefined,
    order: undefined,
  })
  const kept = terms({ ...old, ...request(old.report), rows: old.rows }, config)
  assert.deepEqual(kept.filters, old.filters)
  assert.ok(validateMarketPlan(kept, config))
  await run(kept, [])
  assert.deepEqual(sent.at(-1)?.filters, old.filters)
  assert.equal(sent.at(-1)?.order_by, undefined)
  assert.ok(validateMarketPlan(plan, config))
})

await test('one purchase key per target', () => {
  const key = (type: Type, target: MarketTarget) => order(type, target).key
  assert.equal(key('targetLinks', folder), key('targetLinks', { ...folder }))
  const keys = [
    key('targetLinks', folder),
    key('targetLinks', page),
    key('targetLinks', host),
    key('targetReferrers', folder),
    key('targetKeywords', folder),
  ]
  assert.equal(new Set(keys).size, keys.length)
})

await test('nothing new is sold before the supplier confirmed the filters', () => {
  for (const type of ['targetKeywords', 'targetPages', 'targetReferrers', 'targetLinks'] as const)
    assert.throws(
      () => freshTerms(request({ type, target: folder }), config),
      (error: { code?: string }) => error.code === 'unavailable',
    )
  // Without its filter the order would ask for the whole domain.
  assert.throws(() => terms(request({ type: 'targetLinks', target: folder }), config))
  const long = { scope: 'folder', path: '/' + 'wort-'.repeat(60) + 'a' } as const
  assert.throws(
    () => frozen(request({ type: 'targetLinks', target: long }), config),
    (error: { code?: string }) => error.code === 'invalid_request',
  )
})

await test('a quote never brings its own sort, filter or mode', () => {
  const quote = request()
  assert.ok(QuoteMarket.safeParse(quote).success)
  for (const extra of [{ order: 'traffic' }, { filters: [['a', '=', 'b']] }, { mode: 'as_is' }])
    assert.ok(!QuoteMarket.safeParse({ ...quote, ...extra }).success)
})

await test('each sort fits only its own lists', () => {
  const fits = (report: MarketReport | undefined, sort: string, links = false) => {
    const wanted = {
      ...request(report),
      selection: {
        ...request(report).selection,
        kind: links ? ('marketLinks' as const) : ('domainSnapshot' as const),
      },
    }
    const base = terms({ ...wanted, ...frozen(wanted, config) }, config)
    return MarketPlan.safeParse({ ...base, order: sort }).success
  }
  assert.ok(fits(undefined, 'traffic'))
  assert.ok(!fits(undefined, 'strength'))
  assert.ok(!fits(undefined, 'other'))
  assert.ok(!fits({ type: 'paid' }, 'traffic'))
  assert.ok(!fits(undefined, 'traffic', true))
  assert.ok(!fits({ type: 'referrers' }, 'strength', true))
  for (const type of ['targetLinks', 'targetReferrers'] as const) {
    assert.ok(fits({ type, target: folder }, 'strength', true))
    assert.ok(!fits({ type, target: folder }, 'traffic', true))
  }
})

await test('a kept answer of a folder is read again without a request', () => {
  const plan = order('targetPages', folder)
  const answer = {
    id: randomUUID(),
    path: ['v3'],
    cost: '0.0122',
    status_code: 20000,
    data: {},
    result_count: 1,
    result: [
      {
        target: domain,
        se_type: 'google',
        location_code: 2276,
        language_code: 'de',
        total_count: 2,
        items_count: 2,
        items: [pageRow('/blog/a'), pageRow('/..')],
      },
    ],
  }
  const before = sent.length
  const outcome = rereadMarket(randomUUID(), plan, day, answer)
  assert.ok(outcome?.state === 'complete' && 'report' in outcome.body)
  assert.deepEqual([outcome.body.report.rows.length, outcome.body.partial], [1, true])
  // For a host name the path does not decide, so the row stays with its host.
  const whole = rereadMarket(randomUUID(), order('targetPages', host), day, answer)
  assert.ok(whole?.state === 'complete' && 'report' in whole.body)
  assert.deepEqual([whole.body.report.rows.length, whole.body.partial], [2, false])
  assert.equal(sent.length, before)
})

// ---------------------------------------------------------------- sort of a whole domain

await test('a new list of a whole domain asks for the most traffic, an older plan keeps its sort', async () => {
  // An order from before the change has no sort in its plan and stays valid.
  const byPosition = terms(request(), config)
  assert.equal(byPosition.order, undefined)
  assert.ok(validateMarketPlan(byPosition, config))
  await run(byPosition, [])
  assert.deepEqual(sent.at(-1)?.order_by, ['ranked_serp_element.serp_item.rank_group,asc'])
  const byTraffic = freshTerms(request(), config)
  assert.equal(byTraffic.order, 'traffic')
  assert.ok(validateMarketPlan(byTraffic, config))
  assert.deepEqual(
    [byTraffic.key, byTraffic.rows, byTraffic.maximumCents],
    [byPosition.key, byPosition.rows, byPosition.maximumCents],
  )
  const row = [ranking('rosen', '/')]
  const outcome = await delivered(byTraffic, row)
  assert.deepEqual(sent.at(-1)?.order_by, [
    'ranked_serp_element.serp_item.etv,desc',
    'ranked_serp_element.serp_item.rank_group,asc',
  ])
  assert.ok(outcome.state === 'complete' && outcome.body.kind === 'domainSnapshot')
  assert.equal(outcome.body.order, 'traffic')
  // Neither order accepts the receipt of the other one.
  const position = { order_by: ['ranked_serp_element.serp_item.rank_group,asc'] }
  assert.deepEqual(await run(byTraffic, row, {}, position), { state: 'pending' })
  const traffic = { order_by: sent.at(-1)?.order_by }
  assert.deepEqual(await run(byPosition, row, {}, traffic), { state: 'pending' })
})

await test('paid keywords keep their position', async () => {
  const plan = freshTerms(request({ type: 'paid' }), config)
  assert.equal(plan.order, undefined)
  await run(plan, [])
  assert.deepEqual(sent.at(-1)?.item_types, ['paid'])
  assert.deepEqual(sent.at(-1)?.order_by, ['ranked_serp_element.serp_item.rank_group,asc'])
})

await test('whole backlink lists order the strongest 1000 within the approved limit', async () => {
  const selection = { ...request().selection, kind: 'marketLinks' as const }
  const asked = { selection, refresh: true }
  for (const type of ['anchors', 'referrers', 'linkPages', 'linkGap'] as const)
    assert.equal(standardRows('marketLinks', { type }), 1000)
  const live = freshTerms(asked, config)
  const lost = freshTerms({ ...asked, lost: true }, config)
  assert.notEqual(live.key, lost.key)
  for (const plan of [live, lost]) {
    assert.equal(plan.rows, 1000)
    assert.ok(validateMarketPlan(plan, config))
    const result = await delivered(plan, [])
    assert.deepEqual(sent.at(-1)?.order_by, ['rank,desc'])
    assert.equal(sent.at(-1)?.backlinks_status_type, plan.lost ? 'lost' : 'live')
    assert.ok(result.body.kind === 'marketLinks')
    assert.equal(result.body.lostOnly, plan.lost)
  }
  const limited = productionSupplier.parse({ ...settings, marketLinks: { rows: 80 } })
  assert.equal(freshTerms(asked, limited).rows, 80)
  assert.throws(() => freshTerms({ ...asked, rows: 81 }, limited), { code: 'invalid_request' })
})

await test('scoped link orders freeze the mode or source filter and keep separate receipts', async () => {
  const selection = { ...request().selection, kind: 'marketLinks' as const }
  const asked = { selection, refresh: false }
  const best = freshTerms({ ...asked, linkScope: 'one_per_domain' }, config)
  const source = freshTerms({ ...asked, linkScope: 'magazin.example' }, config)
  assert.equal(new Set([best.key, source.key, freshTerms(asked, config).key]).size, 3)
  assert.ok(validateMarketPlan(best, config))
  assert.ok(validateMarketPlan(source, config))
  await delivered(best, [])
  assert.equal(sent.at(-1)?.mode, 'one_per_domain')
  assert.deepEqual(sent.at(-1)?.order_by, ['rank,desc'])
  await delivered(source, [])
  assert.deepEqual(sent.at(-1)?.filters, [
    ['domain_from', '=', 'magazin.example'],
    'or',
    ['domain_from', 'like', '%.magazin.example'],
  ])
})
