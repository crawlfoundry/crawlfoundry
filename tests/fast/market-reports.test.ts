import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentBody, Browse } from '@crawlfoundry/contracts/documents'
import { MarketSelection, QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { MarketReport, completedMonths, reportRowLimit } from '@crawlfoundry/contracts/market-reports'
import { logOutput } from '@crawlfoundry/core/log'
import { nativeMarket, rereadMarket } from '@crawlfoundry/core/dataforseo'
import { marketEntry } from '@crawlfoundry/core/market-library'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { MarketSupplier, purchaseMarket, simulatedMarket } from '@crawlfoundry/core/market-supplier'
import type { ProviderRequest, Transport } from '@crawlfoundry/core/providers'
import { terms, validateMarketPlan } from '../../packages/core/src/market-plan.ts'
import { invoiceJson } from '../../packages/core/src/providers/dataforseo-protocol.ts'
import { priceReply } from '../dataforseo-rates.ts'

const today = new Date().toISOString().slice(0, 10)
const domain = 'shop.example'
const market = { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null }
const pick = (kind: 'domainSnapshot' | 'marketLinks') =>
  MarketSelection.parse({ kind, domain, market, from: today, to: today, page: 1 })
const keywords = pick('domainSnapshot')
const links = pick('marketLinks')
const ids = {
  organizationId: OrganizationId.parse(randomUUID()),
  workspaceId: WorkspaceId.parse(randomUUID()),
  customerId: randomUUID(),
  grantId: randomUUID(),
  keepCopy: true as const,
}
const directInput = {
  provider: 'dataforseo',
  ...ids,
  validUntil: Date.now() + 3600000,
  priceVersion: 1,
  dailyBudgetCents: 500,
  eurPerUsd: '0.95',
  login: 'test@example.org',
  password: 'simulation-only',
  domainSnapshot: { rows: 50 },
  marketLinks: { rows: 50 },
}
const direct = productionSupplier.parse(directInput)
const wide = productionSupplier.parse({
  ...directInput,
  domainSnapshot: { rows: 1000 },
  marketLinks: { rows: 1000 },
})
const simulation = MarketSupplier.parse({
  ...ids,
  origin: 'https://market.example',
  bearer: randomUUID(),
  simulated: true,
  validUntil: Date.now() + 60_000,
  priceVersion: 4,
  dailyBudgetCents: 500,
  domainSnapshot: { maximumCents: 75, rows: 2 },
  marketLinks: { maximumCents: 52, rows: 3 },
})
const grant = { ...ids, expiresAt: Date.now() + 60_000 }
const allow = () => Promise.resolve(true)
const fault = (code: string) => (error: unknown) => (error as { code?: string }).code === code

await test('invoice decoding keeps one empty field name and rejects repeated names', () => {
  assert.deepEqual(invoiceJson('{"tld":{"":2,"com":8}}'), { tld: { '': 2, com: 8 } })
  assert.deepEqual(invoiceJson('[1,{"b":2}]'), [1, { b: 2 }])
  assert.deepEqual(invoiceJson('7'), 7)
  assert.equal(invoiceJson('{"tld":{"":2,"":8}}'), null)
  assert.equal(invoiceJson('{"a":1,"a":2}'), null)
})

await test('module requests are bound to their kind and the rival only belongs to a gap', () => {
  assert.equal(MarketReport.safeParse({ type: 'gap' }).success, false)
  assert.equal(MarketReport.safeParse({ type: 'pages', rival: 'rival.example' }).success, false)
  assert.equal(MarketReport.safeParse({ type: 'gap', rival: 'rival.example' }).success, true)
  const quote = (selection: MarketSelection, type: string) =>
    QuoteMarket.safeParse({ selection, refresh: false, report: { type } }).success
  assert.equal(quote(keywords, 'anchors'), false)
  assert.equal(quote(links, 'pages'), false)
  assert.equal(quote(keywords, 'paid'), true)
  assert.equal(quote(links, 'linkHistory'), true)
  assert.equal(Browse.safeParse({ kind: 'domainReport', reportType: 'anchors', page: 1 }).success, false)
  assert.equal(
    Browse.safeParse({ kind: 'linkReport', reportType: 'anchors', domain, page: 1 }).success,
    true,
  )
  assert.equal(Browse.safeParse({ kind: 'note', reportType: 'pages', page: 1 }).success, false)
})

await test('ranked keywords default to 500 rows, lists of links to 1000 and other lists to 100', () => {
  assert.equal(wide.domainSnapshot?.maximumCents, 13)
  const ranked = terms({ selection: keywords, refresh: false }, wide)
  assert.deepEqual([ranked.rows, ranked.maximumCents, ranked.pricing?.externalUsd], [500, 7, '0.072'])
  assert.ok(validateMarketPlan(ranked, wide))
  const full = terms({ selection: keywords, refresh: false, rows: 1000 }, wide)
  assert.deepEqual([full.rows, full.maximumCents, full.pricing?.externalUsd], [1000, 13, '0.132'])
  assert.throws(
    () => terms({ selection: keywords, refresh: false, rows: 1001 }, wide),
    fault('invalid_request'),
  )
  const report = (selection: MarketSelection, type: MarketReport['type']) =>
    terms({ selection, refresh: false, report: { type } }, wide).rows
  assert.equal(report(keywords, 'pages'), 100)
  assert.equal(report(keywords, 'paid'), 100)
  assert.equal(report(keywords, 'history'), 18)
  assert.equal(report(links, 'linkHistory'), 12)
  assert.equal(report(links, 'anchors'), 1000)
  assert.equal(terms({ selection: links, refresh: false }, wide).rows, 1000)
  assert.equal(terms({ selection: keywords, refresh: false }, direct).rows, 50)
  assert.throws(() => productionSupplier.parse({ ...directInput, domainSnapshot: { rows: 1001 } }))
})

await test('direct modules use their own tariff, quantity limit and purchase key', () => {
  const standard = terms({ selection: keywords, refresh: false }, direct)
  assert.equal(standard.rows, 50)
  assert.equal(standard.maximumCents, direct.domainSnapshot?.maximumCents)
  assert.equal(standard.report, undefined)
  assert.ok(validateMarketPlan(standard, direct))

  const history = terms(
    { selection: keywords, refresh: false, rows: 12, report: { type: 'history' } },
    direct,
  )
  assert.deepEqual(
    [history.pricing?.baseUsd, history.pricing?.rowUsd, history.maximumCents],
    ['0.12', '0.0012', 13],
  )
  assert.notEqual(history.key, standard.key)
  assert.ok(validateMarketPlan(history, direct))
  assert.equal(validateMarketPlan({ ...history, rows: 13 }, direct), false)
  assert.equal(validateMarketPlan({ ...history, report: { type: 'pages' } }, direct), false)

  const gap = (rival: string) =>
    terms({ selection: keywords, refresh: false, report: { type: 'gap', rival } }, direct).key
  assert.notEqual(gap('one.example'), gap('two.example'))

  const totals = terms({ selection: links, refresh: false, report: { type: 'linkTotals' } }, direct)
  assert.deepEqual([totals.rows, totals.pricing?.externalUsd, totals.maximumCents], [1, '0.024036', 3])
  assert.throws(
    () => terms({ selection: keywords, refresh: false, rows: 2, report: { type: 'totals' } }, direct),
    fault('invalid_request'),
  )
  assert.throws(
    () => terms({ selection: keywords, refresh: false, rows: 51, report: { type: 'pages' } }, direct),
    fault('invalid_request'),
  )
  const months = completedMonths('linkHistory', today)
  const linkHistory = { selection: links, refresh: false, report: { type: 'linkHistory' as const } }
  const linkLimit = Math.min(months, 50)
  assert.equal(terms({ ...linkHistory, rows: linkLimit }, direct).rows, linkLimit)
  assert.throws(() => terms({ ...linkHistory, rows: linkLimit + 1 }, direct), fault('invalid_request'))
})

await test('both histories keep the smaller of completed months and the approved rows', () => {
  const day = '2026-12-16'
  const [domainMonths, linkMonths] = [
    completedMonths('history', day),
    completedMonths('linkHistory', day),
  ]
  assert.deepEqual([domainMonths, linkMonths], [74, 95])
  // The operator approved fewer rows than completed months.
  assert.equal(reportRowLimit('history', 12, day), 12)
  assert.equal(reportRowLimit('linkHistory', 50, day), 50)
  // Completed months are fewer than the approved rows.
  assert.equal(reportRowLimit('history', 500, day), domainMonths)
  assert.equal(reportRowLimit('linkHistory', 500, day), linkMonths)
  assert.equal(reportRowLimit('history', 500, '2020-10-30'), 0)
  // Lists and totals never exceed the approved rows either.
  assert.equal(reportRowLimit('pages', 1500, day), 1000)
  assert.equal(reportRowLimit('totals', 0, day), 0)
  for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, 2.5, -3])
    assert.equal(reportRowLimit('history', invalid, day), 0)

  const tight = productionSupplier.parse({
    ...directInput,
    domainSnapshot: { rows: 6 },
    marketLinks: { rows: 4 },
  })
  const history = { selection: keywords, refresh: false, report: { type: 'history' as const } }
  const linkHistory = { selection: links, refresh: false, report: { type: 'linkHistory' as const } }
  // Without a requested count each default is cut to the approved rows.
  assert.equal(terms(history, tight).rows, 6)
  assert.equal(terms(linkHistory, tight).rows, 4)
  assert.throws(() => terms({ ...history, rows: 7 }, tight), fault('invalid_request'))
  assert.throws(() => terms({ ...linkHistory, rows: 5 }, tight), fault('invalid_request'))
  // A plan approved under a larger limit is no longer valid for admission.
  const wide = terms({ ...history, rows: 12 }, direct)
  assert.equal(validateMarketPlan(wide, tight), false)
  // A changed maximum price never passes admission.
  const plan = terms(history, tight)
  assert.ok(validateMarketPlan(plan, tight))
  assert.equal(validateMarketPlan({ ...plan, maximumCents: plan.maximumCents + 1 }, tight), false)
  assert.equal(validateMarketPlan({ ...plan, maximumCents: plan.maximumCents - 1 }, tight), false)
})

await test('a simulated history beyond the approved rows or price is never delivered', async () => {
  const send = simulatedMarket(simulation)
  const plan = terms({ selection: keywords, refresh: true, report: { type: 'history' } }, simulation)
  assert.equal(plan.rows, 2)
  const sent: ProviderRequest[] = []
  const counted: Transport = (request) => {
    sent.push(request)
    return send(request)
  }
  // Raising the quantity or the price is refused before anything is sent.
  for (const changed of [
    { ...plan, rows: 3 },
    { ...plan, maximumCents: plan.maximumCents + 1 },
  ]) {
    const outcome = await purchaseMarket(simulation, randomUUID(), changed, false, allow, counted)
    assert.deepEqual(outcome, { state: 'failed' })
  }
  assert.equal(sent.length, 0)

  // A receipt with an extra month beyond the approved rows stays unconfirmed.
  const longer: Transport = async (request) => {
    const receipt = JSON.parse(await send(request)) as {
      body?: { report?: { rows: { month: string; organic: { keywords: number } }[] } }
    }
    const rows = receipt.body?.report?.rows
    if (rows?.[0]) {
      const first = new Date(rows[0].month + 'T00:00:00Z')
      first.setUTCMonth(first.getUTCMonth() - 1)
      rows.unshift({ month: first.toISOString().slice(0, 10), organic: { keywords: 1 } })
    }
    return JSON.stringify(receipt)
  }
  assert.deepEqual(await purchaseMarket(simulation, randomUUID(), plan, false, allow, longer), {
    state: 'pending',
  })

  // The approved series is delivered within its limit.
  const complete = await purchaseMarket(simulation, randomUUID(), plan, false, allow, send)
  assert.ok(complete.state === 'complete' && complete.body.kind === 'domainReport')
  assert.equal(complete.body.report.rows.length, 2)
  assert.ok(complete.chargedCents <= plan.maximumCents)
})

await test('a regular gateway never sells modules or a different quantity', async () => {
  const gateway = MarketSupplier.parse({ ...simulation, simulated: false })
  assert.throws(
    () => terms({ selection: keywords, refresh: false, report: { type: 'pages' } }, gateway),
    fault('unavailable'),
  )
  assert.throws(
    () => terms({ selection: keywords, refresh: false, rows: 1 }, gateway),
    fault('invalid_request'),
  )
  const plan = {
    ...terms({ selection: keywords, refresh: false, report: { type: 'pages' } }, simulation),
    simulated: false,
  }
  const requests: ProviderRequest[] = []
  const send: Transport = (request) => {
    requests.push(request)
    return Promise.reject(new Error('Unexpected request'))
  }
  assert.deepEqual(await purchaseMarket(gateway, randomUUID(), plan, false, allow, send), {
    state: 'failed',
  })
  assert.equal(requests.length, 0)
})

await test('the bound simulation delivers every module as its own purchased document', async () => {
  const send = simulatedMarket(simulation)
  const reports: MarketReport[] = [
    { type: 'totals' },
    { type: 'history' },
    { type: 'pages' },
    { type: 'rivals' },
    { type: 'gap', rival: 'rival.example' },
    { type: 'paid' },
    { type: 'linkTotals' },
    { type: 'anchors' },
    { type: 'referrers' },
    { type: 'linkPages' },
    { type: 'linkHistory' },
  ]
  for (const report of reports) {
    const selection = ['totals', 'history', 'pages', 'rivals', 'gap', 'paid'].includes(report.type)
      ? keywords
      : links
    const plan = terms({ selection, refresh: true, report }, simulation)
    assert.equal(plan.maximumCents, simulation[selection.kind]?.maximumCents)
    const result = await purchaseMarket(simulation, randomUUID(), plan, false, allow, send)
    assert.equal(result.state, 'complete', report.type)
    if (result.state !== 'complete') continue
    const { item } = marketEntry(grant, result.body, 'purchase')
    const body = DocumentBody.parse(item.body)
    assert.equal('delivery' in body ? body.delivery : undefined, 'purchase')
    if (report.type === 'paid') {
      assert.ok(body.kind === 'domainSnapshot' && body.source === 'Paid keywords')
      assert.ok(body.rows.every((row) => row.paid && !row.organic))
    } else {
      assert.ok(body.kind === 'domainReport' || body.kind === 'linkReport')
      assert.equal(body.report.type, report.type)
      assert.throws(() => marketEntry(grant, result.body, 'library' as 'purchase'))
    }
  }
  // Without a module the simulation keeps the standard order and document.
  const standard = await purchaseMarket(simulation, randomUUID(), keywords, false, allow, send)
  assert.ok(standard.state === 'complete' && standard.body.kind === 'domainSnapshot')
  assert.equal(standard.body.source, 'Simulation')
})

function liveTransport(
  path: string,
  metadata: Record<string, string>,
  result: unknown,
  cost: string,
  taskFields = {},
) {
  const sent: Record<string, unknown>[] = []
  const transport: Transport = (request) => {
    if (request.method === 'GET') return Promise.resolve(priceReply())
    assert.equal(request.url, 'https://api.dataforseo.com/v3/' + path)
    const [body] = JSON.parse(request.body ?? '[]') as [Record<string, unknown>]
    sent.push(body)
    const task = {
      status_code: 20000,
      cost: '%COST%',
      id: randomUUID(),
      path: ['v3', ...path.split('/')],
      data: { ...body, ...metadata },
      result_count: 1,
      result: [result],
      ...taskFields,
    }
    const raw = JSON.stringify({
      status_code: 20000,
      tasks_count: 1,
      tasks_error: 0,
      cost: '%COST%',
      tasks: [task],
    })
    return Promise.resolve(raw.replaceAll('"%COST%"', cost))
  }
  return { sent, transport }
}

const scope = { se_type: 'google', location_code: 2276, language_code: 'de' }
const empty = {
  target: domain,
  se_type: 'google',
  location_code: null,
  language_code: null,
  total_count: 0,
  items_count: 0,
  items: null,
}
function unreadable(result: Awaited<ReturnType<typeof nativeMarket>>, externalUsd: string) {
  assert.ok(result.state === 'failed' && result.reason === 'unreadable')
  assert.ok('externalUsd' in result && !('body' in result))
  assert.equal(result.externalUsd, externalUsd)
}

async function labs(
  type: 'pages' | 'paid',
  result: unknown,
  cost = '0.012',
  echo: Record<string, string> = {},
  taskFields = {},
) {
  const plan = terms({ selection: keywords, refresh: false, report: { type } }, wide)
  const operation = type === 'pages' ? 'relevant_pages' : 'ranked_keywords'
  const { sent, transport } = liveTransport(
    'dataforseo_labs/google/' + operation + '/live',
    { api: 'dataforseo_labs', function: operation, se_type: 'google', ...echo },
    result,
    cost,
    taskFields,
  )
  const outcome = await nativeMarket(wide, randomUUID(), plan, null, false, allow, transport)
  assert.equal(sent.length, 1)
  assert.deepEqual(
    [sent[0]?.target, sent[0]?.location_code, sent[0]?.language_code],
    [domain, 2276, 'de'],
  )
  assert.deepEqual(sent[0]?.item_types, type === 'paid' ? ['paid'] : ['organic', 'paid'])
  return outcome
}

await test('only an exact Labs echo, scope, counts and base charge can prove an empty market', async () => {
  for (const type of ['pages', 'paid'] as const) {
    for (const items of [null, []]) {
      const result = await labs(type, { ...empty, items })
      assert.ok(result.state === 'complete')
      assert.equal(result.externalUsd, '0.012')
      assert.equal(result.chargedCents, 2)
      const { item } = marketEntry(grant, result.body, 'purchase')
      assert.equal(item.body.kind, type === 'paid' ? 'domainSnapshot' : 'domainReport')
      assert.deepEqual(item.body.market, market)
      assert.deepEqual([item.count, item.body.total, item.body.partial], [0, 0, false])
    }
    for (const change of [
      { target: 'other.example' },
      { language_code: 'de' },
      { location_code: undefined },
      { items: undefined },
      { items: [{}], items_count: 1, total_count: 1 },
      { total_count: 1 },
      { offset: 1 },
    ])
      unreadable(await labs(type, { ...empty, ...change }), '0.012')
    unreadable(await labs(type, empty, '0.01212'), '0.01212')
    assert.deepEqual(await labs(type, empty, '0.012', { language_code: 'en' }), { state: 'pending' })
    assert.deepEqual(await labs(type, empty, '0.02412'), { state: 'pending' })
  }
})

await test('empty relevant pages can omit a known total without inventing a zero', async () => {
  const unknown = { ...empty, ...scope, total_count: null }
  for (const items of [null, []]) {
    const outcome = await labs('pages', { ...unknown, items })
    assert.ok(outcome.state === 'complete')
    const { item } = marketEntry(grant, outcome.body, 'purchase')
    assert.equal(item.body.kind, 'domainReport')
    assert.deepEqual([item.count, item.body.partial, 'total' in item.body], [0, false, false])
  }
  for (const change of [
    { target: 'other.example' },
    { location_code: 2840 },
    { total_count: -1 },
    { total_count: undefined, items_count: undefined },
    { items_count: 1 },
    { items: undefined },
    { items: [{ ...scope, page_address: 'https://' + domain, metrics: {} }], items_count: 1 },
    {
      items: [{ ...scope, page_address: 'https://' + domain, metrics: { organic: { count: 1 } } }],
      items_count: 0,
    },
  ])
    unreadable(await labs('pages', { ...unknown, ...change }), '0.012')
  unreadable(await labs('pages', unknown, '0.01212'), '0.01212')
  unreadable(await labs('paid', unknown, '0.01212'), '0.01212')
  for (const total_count of [null, undefined]) {
    const pages = await labs('pages', { ...unknown, total_count })
    assert.ok(pages.state === 'complete' && !('total' in pages.body))
    for (const locale of [scope, empty]) {
      const paid = await labs('paid', { ...unknown, ...locale, total_count })
      assert.ok(paid.state === 'complete' && paid.body.kind === 'domainSnapshot')
      const { item } = marketEntry(grant, paid.body, 'purchase')
      assert.deepEqual([item.count, paid.body.total, paid.externalUsd], [0, 0, '0.012'])
      assert.equal(paid.body.source, 'Paid keywords')
    }
  }
  const plan = terms({ selection: keywords, refresh: false, report: { type: 'paid' } }, wide)
  const kept = {
    id: randomUUID(),
    status_code: 20000,
    cost: '0.012',
    path: ['v3', 'dataforseo_labs', 'google', 'ranked_keywords', 'live'],
    data: scope,
    result_count: 1,
    result: [unknown],
  }
  const recovered = rereadMarket(randomUUID(), plan, today, kept)
  assert.ok(recovered?.body.kind === 'domainSnapshot')
  assert.deepEqual([recovered.body.rows, recovered.body.total, recovered.externalUsd], [[], 0, '0.012'])
  assert.equal(rereadMarket(randomUUID(), plan, today, { ...kept, result_count: 0 }), null)
  const raw = JSON.stringify(unknown).replace('"total_count":null', '"total_count":0.0')
  unreadable(await labs('pages', invoiceJson(raw)), '0.012')
})

await test('an empty Live task needs a matching echo, zero groups and no row charges', async () => {
  for (const result of [null, [], undefined]) {
    const task = { result_count: 0, result }
    const paid = await labs('paid', null, '0.012', {}, task)
    assert.ok(paid.state === 'complete' && paid.body.kind === 'domainSnapshot')
    assert.deepEqual(paid.body.rows, [])
    unreadable(await labs('paid', null, '0.01212', {}, task), '0.01212')
    const foreign = await labs('paid', null, '0.012', { language_code: 'en' }, task)
    assert.equal(foreign.state, 'pending')
    assert.equal((await labs('paid', null, '0.012', {}, { result })).state, 'failed')
  }
})

await test('unreadable deliveries identify safe field shapes without logging provider data', async (t) => {
  const events: string[] = []
  t.mock.method(logOutput, 'write', (line: string) => void events.push(line))
  for (const [change, code] of [
    [{ language_code: 'de' }, 'invalid_type_location_code_null'],
    [{ ...scope, items: undefined }, 'invalid_type_items_missing'],
    [{ ...scope, total_count: 'sensitive' }, 'invalid_type_total_count_string'],
  ] as const) {
    unreadable(await labs('pages', { ...empty, ...change, private: 'sensitive' }), '0.012')
    assert.ok(events.at(-1)?.includes(code))
  }
  assert.equal(events.length, 3)
  assert.ok(events.every((line) => !line.includes('sensitive') && !line.includes(domain)))
})

await test('non-canonical numeric fields cannot stand in for explicit Labs nulls', async () => {
  for (const key of ['location_code', 'language_code', 'items']) {
    const raw = JSON.stringify(empty).replace('"' + key + '":null', '"' + key + '":0.0')
    unreadable(await labs('pages', invoiceJson(raw)), '0.012')
  }
})

await test('unpublishable pages reveal no details and never turn a delivery into zero hits', async () => {
  for (const type of ['pages'] as const) {
    const row = (url: string) => ({
      ...scope,
      page_address: url,
      metrics: { organic: { count: 4 } },
    })
    const read = (...items: unknown[]) =>
      labs(
        type,
        { ...scope, target: domain, items, items_count: items.length, total_count: items.length },
        items.length === 2 ? '0.01224' : '0.01212',
      )
    const hidden = row('https://shop.example/account/secret')
    const clean = row('https://shop.example/shoes?key=secret')
    const mixed = await read(hidden, clean)
    assert.ok(mixed.state === 'complete')
    const { item } = marketEntry(grant, mixed.body, 'purchase')
    assert.deepEqual([item.count, item.body.total, item.body.partial], [1, 2, true])
    assert.doesNotMatch(JSON.stringify(item.body), /secret|withheld|account/)
    // Every row is withheld on purpose, so nothing of the answer may be stored.
    const refused = await read(hidden)
    unreadable(refused, '0.01212')
    assert.ok(!('kept' in refused))
    assert.doesNotMatch(JSON.stringify(refused), /secret|withheld|account/)
    // A kept answer never holds an address the report itself would withhold.
    const foreign = await read(hidden, row('https://other.example/path?key=secret'))
    unreadable(foreign, '0.01224')
    assert.ok('kept' in foreign && foreign.kept)
    assert.doesNotMatch(JSON.stringify(foreign), /secret|account/)
  }
})

await test('an ad on a path we do not store keeps its keyword and position', async () => {
  const ad = (url: string, keyword: string) => ({
    se_type: 'google',
    keyword_data: { ...scope, keyword },
    ranked_serp_element: {
      se_type: 'google',
      is_lost: false,
      serp_item: { se_type: 'google', domain, type: 'paid', url, rank_group: 1, etv: 42 },
    },
  })
  const read = (...items: unknown[]) =>
    labs(
      'paid',
      { ...scope, target: domain, items, items_count: items.length, total_count: items.length },
      items.length === 2 ? '0.01224' : '0.01212',
    )
  const login = ad('https://shop.example/account/secret', 'konto')
  const shoes = ad('https://shop.example/shoes', 'shoes')
  const unknown = { ...scope, target: domain, items: [shoes], items_count: 1, total_count: null }
  const adPage = await labs('paid', unknown, '0.01212')
  assert.ok(adPage.state === 'complete' && adPage.body.kind === 'domainSnapshot')
  assert.equal(adPage.body.rows[0]?.paid?.[0]?.position, 1)
  assert.ok(!('total' in adPage.body))
  const both = await read(login, shoes)
  assert.ok(both.state === 'complete' && both.body.kind === 'domainSnapshot')
  assert.deepEqual(
    [both.body.partial, both.body.rows],
    [
      false,
      [
        { phrase: 'konto', paid: [{ position: 1, url: 'https://shop.example/', cut: true }] },
        { phrase: 'shoes', paid: [{ position: 1, url: 'https://shop.example/shoes' }] },
      ],
    ],
  )
  assert.doesNotMatch(JSON.stringify(both), /secret|account/)
  // An address that contradicts its host proves no ad of this website.
  const wrong = ad('https://other.example/path', 'other')
  const mixed = await read(wrong, shoes)
  assert.ok(mixed.state === 'complete' && mixed.body.kind === 'domainSnapshot')
  assert.deepEqual([mixed.body.partial, mixed.body.rows.length], [true, 1])
  // Nothing is left to deliver, so nothing of the answer may be stored.
  const refused = await read(wrong)
  unreadable(refused, '0.01212')
  assert.ok(!('kept' in refused))
})

await test('one invalid backlink leaves 99 publishable links at the original 100-row expense', async (t) => {
  const events: string[] = []
  t.mock.method(logOutput, 'write', (line: string) => void events.push(line))
  const plan = terms({ selection: links, refresh: false, rows: 100 }, wide)
  const source = 'https://ref.example/'
  const link = {
    type: 'backlink',
    domain_from: 'ref.example',
    domain_to: domain,
    url_from: source + 'bad',
    url_to: 'https://shop.example/',
    is_lost: false,
    url_to_status_code: 200,
  }
  const read = async (
    items: unknown[],
    cost = '0.0276',
    index: number | null = items.length,
    received = items.length,
    request = plan,
  ) => {
    const { transport, sent } = liveTransport(
      'backlinks/backlinks/live',
      { api: 'backlinks', function: 'backlinks' },
      {
        target: domain,
        mode: 'as_is',
        custom_mode: null,
        total_count: index,
        items_count: received,
        items,
      },
      cost,
    )
    const outcome = await nativeMarket(wide, randomUUID(), request, null, false, allow, transport)
    assert.equal(sent.length, 1)
    assert.equal(sent[0]?.limit, request.rows)
    return outcome
  }
  const good = Array.from({ length: 99 }, (_, i) => ({ ...link, url_from: source + 'path-' + i }))
  const invalid = { ...link, url_to_status_code: 999, anchor: 'withheld' }
  const result = await read([invalid, ...good])
  assert.ok(result.state === 'complete' && result.body.kind === 'marketLinks')
  assert.deepEqual([result.externalUsd, result.chargedCents], ['0.0276', 3])
  const { item } = marketEntry(grant, result.body, 'purchase')
  assert.deepEqual([item.count, item.body.total, item.body.partial], [99, 100, true])
  assert.deepEqual(
    result.body.links.map((row) => row.from),
    good.map((row) => row.url_from),
  )
  assert.doesNotMatch(JSON.stringify(item.body), /withheld/)
  assert.equal(events.length, 1)
  assert.match(events[0]!, /"event":"market.omitted_links"/)
  assert.match(events[0]!, /"count":1\b/)
  assert.match(events[0]!, /"operationId":/)
  assert.doesNotMatch(events[0]!, /withheld|ref\.example|shop\.example/)
  await read(good)
  assert.equal(events.length, 1)
  assert.equal(plan.rows, 100)
  const large = terms({ selection: links, refresh: false, rows: 1000 }, wide)
  const text = '本'.repeat(300)
  const long = { ...link, anchor: text, page_from_title: text, text_pre: text, text_post: text }
  const oversized = await read(
    Array.from({ length: 1000 }, () => long),
    '0.06',
    1000,
    1000,
    large,
  )
  assert.partialDeepStrictEqual(oversized, {
    state: 'failed',
    reason: 'oversized',
    externalUsd: '0.06',
    backlinkRows: { index: 1000, received: 1000, valid: 1000 },
  })
  assert.ok(!('body' in oversized))
  assert.ok('kept' in oversized && oversized.kept)
  const mixed = await read(
    [invalid, ...Array.from({ length: 999 }, () => long)],
    '0.06',
    1000,
    1000,
    large,
  )
  assert.partialDeepStrictEqual(mixed, { state: 'failed', reason: 'oversized' })
  assert.ok(!('kept' in mixed))
  assert.doesNotMatch(JSON.stringify(mixed), /withheld/)
  const uncounted = await read([link], '0.024036', null)
  assert.ok(uncounted.state === 'complete' && uncounted.body.kind === 'marketLinks')
  assert.equal(uncounted.list?.received, 1)
  assert.equal(uncounted.list?.total, undefined)
  assert.ok(!('backlinkRows' in uncounted) && !('total' in uncounted.body))
  const hidden = await read(
    [invalid, ...Array.from({ length: 999 }, () => long)],
    '0.06',
    null,
    1000,
    large,
  )
  assert.partialDeepStrictEqual(hidden, { state: 'failed', reason: 'oversized' })
  assert.ok(!('kept' in hidden))
  const valid = good.slice(0, 98)
  for (const [received, cost] of [
    [100, '0.0276'],
    [99, '0.027564'],
  ] as const) {
    const page = await read(
      [...valid, ...Array.from({ length: received - 98 }, () => invalid)],
      cost,
      481444,
    )
    assert.partialDeepStrictEqual(page, {
      state: 'complete',
      externalUsd: cost,
      chargedCents: 3,
      backlinkRows: { index: 481444, received, valid: 98 },
    })
    assert.doesNotMatch(JSON.stringify(page), /withheld/)
  }
  // This measures physical rows, not distinct URLs.
  assert.partialDeepStrictEqual(await read([link, link], '0.024072'), {
    backlinkRows: { index: 2, received: 2, valid: 2 },
  })
  for (const malformed of [
    await read(good, '0.0276', 100, 100),
    await read(good, '0.0276', 98),
    await read([...good, link, link]),
  ]) {
    unreadable(malformed, '0.0276')
    assert.ok(!('backlinkRows' in malformed))
  }
  const rejected = await read(Array(100).fill(invalid))
  unreadable(rejected, '0.0276')
  assert.partialDeepStrictEqual(rejected, { backlinkRows: { index: 100, received: 100, valid: 0 } })
  assert.ok(!('kept' in rejected))
  assert.doesNotMatch(JSON.stringify(rejected), /withheld/)
  // A new supplier format is kept without the private address. Once it can be read,
  // the same row is still left out.
  const unknown = [...valid, { ...link, url_from: source + 'account/secret?key=secret' }]
  const changed = await read(
    unknown.map((row) => ({ ...row, is_lost: 'new' })),
    '0.027564',
  )
  unreadable(changed, '0.027564')
  assert.ok('kept' in changed && changed.kept)
  assert.doesNotMatch(JSON.stringify(changed), /secret|account/)
  const { day, answer } = changed.kept
  assert.equal(rereadMarket(randomUUID(), plan, day, answer), null)
  const mended: unknown = JSON.parse(
    JSON.stringify(answer).replaceAll('"is_lost":"new"', '"is_lost":false'),
  )
  assert.partialDeepStrictEqual(rereadMarket(randomUUID(), plan, day, mended), {
    state: 'complete',
    externalUsd: '0.027564',
    backlinkRows: { index: 99, received: 99, valid: 98 },
  })
  const overcharged = await read([])
  unreadable(overcharged, '0.0276')
  assert.partialDeepStrictEqual(overcharged, { backlinkRows: { index: 0, received: 0, valid: 0 } })
  const noIndex = await read([], '0.024', null)
  assert.ok(noIndex.state === 'complete' && noIndex.body.kind === 'marketLinks')
  assert.deepEqual(noIndex.backlinkRows, { index: 0, received: 0, valid: 0 })
  const none = await read([], '0.024')
  assert.ok(none.state === 'complete' && none.body.kind === 'marketLinks')
  assert.deepEqual([none.body.links.length, none.body.total], [0, 0])
  assert.deepEqual(none.backlinkRows, { index: 0, received: 0, valid: 0 })
})

await test('a direct link overview with an unnamed TLD is published as a partial module', async () => {
  const plan = terms({ selection: links, refresh: false, report: { type: 'linkTotals' } }, direct)
  const summary = {
    target: domain,
    backlinks: 10,
    referring_domains: 3,
    referring_links_tld: { '': 2, com: 8 },
  }
  const { sent, transport } = liveTransport(
    'backlinks/summary/live',
    { api: 'backlinks', function: 'summary' },
    summary,
    '0.024036',
  )
  const tag = randomUUID()
  const outcome = await nativeMarket(direct, tag, plan, null, false, allow, transport)
  assert.equal(sent[0]?.tag, tag)
  assert.ok(outcome.state === 'complete' && outcome.body.kind === 'linkReport')
  assert.equal(outcome.chargedCents, 3)
  assert.equal(outcome.body.partial, true)
  assert.deepEqual(outcome.body.report.rows[0], {
    links: 10,
    domains: 3,
    tlds: [{ name: 'com', count: 8 }],
  })
})

await test('a direct domain history is sent for the national market and billed per month', async () => {
  const plan = terms(
    { selection: keywords, refresh: false, rows: 12, report: { type: 'history' } },
    direct,
  )
  const empty = {
    target: domain,
    se_type: 'google',
    location_code: 2276,
    language_code: 'de',
    total_count: 0,
    items_count: 0,
    items: null,
  }
  const { sent, transport } = liveTransport(
    'dataforseo_labs/google/historical_rank_overview/live',
    { api: 'dataforseo_labs', function: 'historical_rank_overview', se_type: 'google' },
    empty,
    '0.12',
  )
  const outcome = await nativeMarket(direct, randomUUID(), plan, null, false, allow, transport)
  assert.deepEqual([sent[0]?.location_code, sent[0]?.language_code], [2276, 'de'])
  assert.ok(outcome.state === 'complete' && outcome.body.kind === 'domainReport')
  assert.equal(outcome.chargedCents, 12)
  assert.deepEqual(outcome.body.report, { type: 'history', rows: [] })
  // A delivery above the approved price is never accepted as a receipt.
  const costly = liveTransport(
    'dataforseo_labs/google/historical_rank_overview/live',
    { api: 'dataforseo_labs', function: 'historical_rank_overview', se_type: 'google' },
    empty,
    '0.5',
  )
  assert.deepEqual(
    await nativeMarket(direct, randomUUID(), plan, null, false, allow, costly.transport),
    {
      state: 'pending',
    },
  )
})
