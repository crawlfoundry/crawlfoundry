import assert from 'node:assert/strict'
import { test } from 'node:test'
import { namedPeriod } from '@crawlfoundry/contracts/agent/common'
import { createBrief, writingPlan } from '@crawlfoundry/core'
import { resultComparison } from '@crawlfoundry/core/result-comparison'
import { slotOf } from '@crawlfoundry/contracts/keyword-insights'
import type { LookupRows, LookupView } from '@crawlfoundry/contracts/agent/serp-lookups'
import type { SerpCourseView, SerpHistoryView } from '@crawlfoundry/contracts/agent/research'
import type { z } from 'zod'
import { type Reply } from '../agent.ts'
import { samePendingOrder } from '../purchases.ts'
import { serpShop } from '../serp-purchases.ts'
import { monthsAgo, noResults, resultPage } from '../serp-supplier.ts'

// Result pages of any phrase and their course, bought by programs from a simulated supplier.
type Rows = z.infer<typeof LookupRows>
type View = z.infer<typeof LookupView>
type Course = z.infer<typeof SerpHistoryView>
type Places = z.infer<typeof SerpCourseView>
const refused = ({ status, body }: Reply) => [status, body.error]
const read = <T>(reply: Reply) => {
  assert.equal(reply.status, 200, reply.text)
  return reply.body.data as T
}
const search = { market: 'DE', language: 'de' } as const

await test('an unresolved page is delivered once, readable and reusable', async () => {
  await using resources = new AsyncDisposableStack()
  const hits = Array.from({ length: 10 }, () => ({ domain: 'shop.example', url: '/goto?url=opaque' }))
  const t = await serpShop(resources, (request) => resultPage(request, hits))
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const wish = { ...search, phrases: ['Gartenhaus'] }
  const offer = await t.price(program, 'pages', wish)
  await t.confirm(program, offer.previewId)
  await t.drain()
  await t.drain()
  const [row] = read<Rows>(
    await t.server.call(program, 'serp_get', {
      view: 'lookups',
      fields: ['all'],
    }),
  ).items
  assert.ok(row)
  assert.equal(row.position, null)
  assert.deepEqual(
    row.unknown,
    hits.map((_, i) => i + 1),
  )
  const page = read<View>(
    await t.server.call(program, 'serp_get', {
      view: 'lookup',
      lookupId: row.lookupId,
    }),
  )
  assert.deepEqual(page.results, [])
  assert.deepEqual(page.unknown, row.unknown)
  assert.deepEqual(page.questions, ['Was kostet ein Gartenhaus?'])
  assert.deepEqual(page.types, ['people_also_ask'])
  assert.doesNotMatch(JSON.stringify(page), /opaque|shop\.example/)
  assert.equal((await t.price(program, 'pages', wish)).reused.count, 1)
  assert.equal(t.requests.length, 1)
})

await test('a program looks up result pages of phrases nobody saved', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await serpShop(resources)
  const program = await t.server.connect('mcp')
  const second = await t.server.connect('api')
  await t.agree(program)
  const wish = { ...search, phrases: ['Gartenhaus 50% Rabatt', 'gartenhaus kaufen', 'carport'] }
  // Every column, not only the short ones.
  const views = (view: string, input: object) =>
    t.server.call(program, 'serp_get', {
      view,
      ...(view === 'lookups' && { fields: ['all'] }),
      ...input,
    })

  const offer = await t.price(program, 'pages', wish)
  assert.partialDeepStrictEqual(offer, {
    ...{ state: 'ready', reason: null, kind: 'research.serps', payer: 'wallet', supplierUsd: null },
    ...{ reused: { count: 0 }, running: [], availableCents: 1000 },
  })
  assert.deepEqual(
    offer.items.map(({ item, quantity, fee, cents }) => [item, quantity, fee, cents]),
    [['result_page', 3, null, offer.maximumCents]],
  )

  await suite.test('confirming twice orders once', async () => {
    const bought = await t.confirm(program, offer.previewId)
    assert.deepEqual([bought.state, bought.runs.length], ['accepted', 1])
    samePendingOrder(bought, await t.confirm(program, offer.previewId))
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: offer.maximumCents })
    // Another program sees that they are on their way, and buys only what is missing.
    assert.partialDeepStrictEqual(await t.price(second, 'pages', wish), {
      ...{ state: 'nothing_to_buy', previewId: null, running: bought.runs, maximumCents: 0 },
    })
    const more = await t.price(second, 'pages', { ...wish, phrases: [...wish.phrases, 'gartenlaube'] })
    assert.deepEqual([more.items[0]?.quantity, more.running], [1, bought.runs])
    await t.drain()
    assert.deepEqual(t.requests.map(({ keyword }) => keyword).sort(), [...wish.phrases].sort())
    const done = await t.confirm(program, offer.previewId)
    assert.ok(done.chargedCents !== null && done.chargedCents <= offer.maximumCents)
    assert.deepEqual(await t.wallet(), { balance: 1000 - done.chargedCents, reserved: 0 })
    // A looked-up page belongs to no research and is still a run anybody can read.
    assert.deepEqual([done.state, done.afterSeconds], ['delivered', null])
    const [runId] = bought.runs
    const run = read<object>(await t.server.call(program, 'runs_get', { view: 'one', runId }))
    assert.partialDeepStrictEqual(run, { id: runId, state: 'completed', number: null })
  })
  await suite.test('today it is free, and buying again needs a person', async () => {
    const known = await t.price(second, 'pages', wish)
    assert.deepEqual([known.state, known.reused.count], ['nothing_to_buy', 3])
    assert.ok(known.reused.oldestAt)
    const again = await t.price(program, 'pages', { ...wish, fresh: true })
    assert.deepEqual([again.state, again.reason], ['needs_approval', 'fresh'])
    const deeper = await t.price(program, 'pages', { ...wish, depth: 20 })
    assert.deepEqual([deeper.state, deeper.items[0]?.quantity], ['ready', 6])
    const local = await t.price(program, 'pages', { ...wish, location: 'Munich,Bavaria,Germany' })
    assert.deepEqual([local.state, local.items[0]?.quantity], ['ready', 3])
  })
  await suite.test('the pages are read by phrase, saved or not', async () => {
    const { items } = read<Rows>(await views('lookups', { search: 'KAUFEN' }))
    const [row] = items
    assert.ok(row && items.length === 1)
    assert.partialDeepStrictEqual(row, {
      ...{ phrase: 'gartenhaus kaufen', keywordId: null, position: 3, depth: 10, location: null },
      types: ['people_also_ask'],
    })
    const whole = await views('lookup', { lookupId: row.lookupId })
    // A tool sends its answer twice, as text and as data.
    assert.ok(whole.text.length < 12_000, String(whole.text.length))
    const page = read<View>(whole)
    assert.deepEqual(
      page.results.slice(0, 3).map(({ host, own, url }) => [host, own, url]),
      [
        ['www.rival.example', false, 'https://www.rival.example/ratgeber'],
        ['shop.example', false, 'https://shop.example/seite'],
        [t.domain, true, `https://${t.domain}/gartenhaus`],
      ],
    )
    assert.deepEqual(page.questions, ['Was kostet ein Gartenhaus?'])
    // Saved later, the page belongs to the keyword without another purchase.
    const saved = await t.server.call(program, 'keywords_save', {
      ...{ action: 'add', ...search, device: 'desktop' },
      keywords: [{ phrase: 'gartenhaus kaufen' }],
    })
    assert.equal(saved.status, 200, saved.text)
    const { items: named } = read<Rows>(await views('lookups', { search: 'kaufen' }))
    assert.ok(named[0]?.keywordId)
  })
  await suite.test('a page goes to the trash, comes back and becomes a file', async () => {
    const at = (rest: string) => `/api/v1/sites/${t.fixture.a}/serp-lookups${rest}`
    const { items } = read<Rows>(await views('lookups', {}))
    const id = items.find(({ phrase }) => phrase === 'carport')?.lookupId ?? assert.fail()
    assert.equal((await t.server.rest(second, 'DELETE', at('/' + id))).status, 200)
    assert.deepEqual(refused(await views('lookup', { lookupId: id })), [404, 'not_found'])
    // What lies in the trash is not there for a purchase either.
    assert.equal((await t.price(program, 'pages', wish)).items[0]?.quantity, 1)
    assert.equal((await t.server.rest(second, 'POST', at(`/${id}/restore`), {})).status, 200)
    assert.equal((await t.price(program, 'pages', wish)).state, 'nothing_to_buy')
    const file = await t.server.rest(second, 'GET', at('/export?format=csv'))
    assert.equal(file.status, 200, file.text)
    assert.equal((file.body.data as { rows: number }).rows, 30)
  })
  await suite.test('another website and another customer see nothing', async () => {
    const { items } = read<Rows>(await views('lookups', {}))
    const id = items[0]?.lookupId ?? assert.fail()
    const { b } = t.fixture
    const other = await t.server.rest(second, 'GET', `/api/v1/sites/${b}/serp-lookups/${id}`)
    assert.deepEqual(refused(other), [404, 'not_found'])
    const theirs = await t.server.rest(second, 'GET', `/api/v1/sites/${b}/serp-lookups`)
    if (theirs.status === 200) assert.deepEqual((theirs.body.data as Rows).items, [])
  })
  await suite.test('inputs that do not fit are named', async () => {
    const wrong = async (body: object) => (await t.ask(program, 'pages', { ...wish, ...body })).status
    assert.equal(await wrong({ phrases: ['site:rival.example gartenhaus'] }), 400)
    assert.equal(await wrong({ phrases: ['Carport', 'carport'] }), 400)
    assert.equal(await wrong({ location: 'München' }), 400)
    assert.equal(await wrong({ depth: 15 }), 400)
  })
  await suite.test('ending the connection stops what was not sent', async () => {
    const before = await t.wallet()
    const leaving = await t.server.connect('api')
    await t.agree(leaving)
    const next = await t.price(leaving, 'pages', { ...wish, phrases: ['terrassendach'] })
    await t.confirm(leaving, next.previewId)
    const sent = t.requests.length
    await t.server.end(leaving)
    await t.drain()
    assert.equal(t.requests.length, sent)
    assert.deepEqual(await t.wallet(), before)
  })
})

await test('archive months around UTC midnight, short months and New Year', () => {
  for (const [instant, newest, count] of [
    ['2024-02-29T23:59:59Z', '2024-01-31', 11],
    ['2024-03-01T00:00:00Z', '2024-02-29', 12],
    ['2026-03-29T00:00:00Z', '2026-02-28', 12],
    ['2026-04-30T23:59:59Z', '2026-03-31', 11],
    ['2026-12-27T01:25:00Z', '2026-11-30', 12],
    ['2026-12-31T23:59:59Z', '2026-11-30', 11],
    ['2027-01-01T00:00:00Z', '2026-12-31', 12],
  ] as const) {
    const now = new Date(instant)
    const pages = Array.from({ length: 12 }, (_, i) => monthsAgo(i + 1, now))
    assert.equal(pages[0], Date.parse(newest))
    assert.equal(new Set(pages.map((at) => slotOf(at, 'month'))).size, 12)
    const { from } = namedPeriod('12m', instant.slice(0, 10))
    assert.equal(pages.filter((at) => at >= Date.parse(from)).length, count, instant)
  }
})

await test('the course of a phrase over twelve months', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await serpShop(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const wish = { ...search, phrases: ['Gartenhaus bauen'] }
  const course = (input: object) =>
    t.server.call(program, 'serp_get', { view: 'history', interval: 'month', ...input })

  const offer = await t.price(program, 'history', wish)
  assert.partialDeepStrictEqual(offer, { state: 'ready', kind: 'research.serp_history' })
  assert.deepEqual(
    offer.items.map(({ item, quantity }) => [item, quantity]),
    [['result_history', 1]],
  )
  await t.confirm(program, offer.previewId)
  await t.drain()
  assert.match(t.requests[0]?.path ?? '', /historical_serps\/live$/)
  const done = await t.confirm(program, offer.previewId)
  assert.ok(done.chargedCents !== null && done.chargedCents <= offer.maximumCents)
  assert.equal((await t.price(program, 'history', wish)).state, 'nothing_to_buy')

  await suite.test('months are read by phrase and are marked as bought', async () => {
    const found = read<Course>(await course({ ...search, phrase: 'gartenhaus bauen', period: '12m' }))
    assert.equal(found.keywordId, null)
    assert.ok(found.items.length >= 11 && found.items.length <= 12)
    assert.ok(found.items.every(({ from, depth }) => from === 'archive' && depth === 12))
    assert.deepEqual([found.items[0]?.position, found.items.at(-1)?.position], [3, null])
    const turn = found.items.find(({ entered }) => entered.length)
    assert.ok(turn?.entered.includes('shop.example') && turn.left.includes('alt.example'))
    assert.ok(found.stability !== null && found.stability < 100)
    assert.equal(found.hosts[0]?.host, 'www.rival.example')
  })
  await suite.test('each website has one place for each month', async () => {
    const places = (input: object) => t.server.call(program, 'serp_get', { view: 'course', ...input })
    const { keywordId, months, sites } = read<Places>(
      await places({ ...search, phrase: 'gartenhaus bauen' }),
    )
    assert.deepEqual([keywordId, months.length, sites[0]?.own], [null, 12, true])
    assert.ok(months.every(({ month }, i) => i === 0 || month > (months[i - 1]?.month ?? '')))
    assert.ok(months.filter(({ from }) => from === 'archive').length >= 10)
    assert.ok(sites.every(({ positions }) => positions.length === 12))
    // The own website came later, another one left.
    const newest = months.findLastIndex(({ measuredAt }) => measuredAt)
    const oldest = months.findIndex(({ measuredAt }) => measuredAt)
    const of = (host: string) => sites.find((entry) => entry.host === host)?.positions
    assert.deepEqual([sites[0]?.positions[newest], sites[0]?.positions[oldest]], [3, null])
    assert.deepEqual([of('alt.example')?.[newest], of('shop.example')?.[newest]], [null, 2])
    assert.equal(of('rival.example')?.[newest], 1)
    const short = read<Places>(await places({ ...search, phrase: 'gartenhaus bauen', months: 3 }))
    assert.deepEqual(short.months, months.slice(-3))
    assert.equal((await places({ phrase: 'gartenhaus bauen' })).status, 400)
    assert.deepEqual(read<Places>(await places({ ...search, phrase: 'teich' })).sites, [])
  })
  await suite.test('a page of today joins the course as measured', async () => {
    const page = await t.price(program, 'pages', wish)
    await t.confirm(program, page.previewId)
    await t.drain()
    const found = read<Course>(await course({ ...search, phrase: 'gartenhaus bauen', period: '12m' }))
    assert.equal(found.items[0]?.from, 'measured')
    assert.equal(found.items[1]?.from, 'archive')
  })
  await suite.test('a phrase needs its country and language', async () => {
    assert.equal((await course({ phrase: 'gartenhaus bauen' })).status, 400)
    assert.equal((await course({})).status, 400)
  })
})

for (const channel of ['api', 'mcp'] as const)
  await test(`without an agreement for ${channel} no result page is offered there`, async () => {
    await using resources = new AsyncDisposableStack()
    const t = await serpShop(resources)
    const program = await t.server.connect(channel)
    const other = await t.server.connect(channel === 'api' ? 'mcp' : 'api')
    await t.agree(other)
    const wish = { ...search, phrases: ['gartenhaus'] }
    const offer = await t.price(other, 'pages', wish)
    await t.confirm(other, offer.previewId)
    await t.drain()
    // Without a budget a person decides.
    const asked = await t.price(program, 'pages', { ...search, phrases: ['carport'] })
    assert.deepEqual([asked.state, asked.reason], ['needs_approval', 'no_budget'])
    // A comparison with the bought page follows the same agreement.
    const site = `/api/v1/sites/${t.fixture.a}`
    const get = (who: typeof program, path: string) => t.server.rest(who, 'GET', site + path)
    await t.admin.query(
      "INSERT INTO app.service_check(name,ready,seen) VALUES('site_crawl',true,extract(epoch FROM now())*1000+3600000)",
    )
    const viewer = channel === 'api' ? program : other
    const [page] = read<Rows>(await get(viewer, '/serp-lookups')).items
    const input = {
      keyword: 'Gartenhaus',
      market: { ...search, device: 'desktop', engine: 'google', location: null },
    } as const
    const saved = await createBrief(t.app, t.fixture.owner, t.fixture.a, input)
    assert.ok(page && !page.keywordId)
    assert.equal(saved.body.results?.lookupId, page.lookupId)
    assert.equal(saved.body.results?.purchased, true)
    const plan = await writingPlan(t.app, t.fixture.owner, t.fixture.a, input)
    assert.equal(plan.outline[0]?.heading, 'Was kostet ein Gartenhaus?')
    const brief = async () =>
      read<{ brief: { questions: unknown; results: unknown; related: string[] } }>(
        await get(viewer, '/content/briefs/' + saved.briefId),
      ).brief
    assert.partialDeepStrictEqual(await brief(), {
      questions: { items: ['Was kostet ein Gartenhaus?'], purchased: true },
    })
    const body = { lookupId: page?.lookupId }
    const started = await t.server.rest(viewer, 'POST', site + '/serp-benchmarks', body)
    assert.equal(started.status, 202, started.text)
    const compared = `/serp-benchmarks/${String((started.body.data as { benchmarkId: string }).benchmarkId)}`
    read(await get(viewer, compared))
    // The next agreement covers the other way only.
    await t.admin.query('UPDATE billing.supplier_agreement SET revoked_at=created_at')
    await t.permit({ uses: ['app', 'wallet', 'report', 'export', 'reuse', other.channel] })
    const fresh = { ...search, phrases: ['carport'] }
    for (const action of ['pages', 'history'] as const)
      assert.deepEqual(refused(await t.ask(program, action, fresh)), [403, 'not_shared'])
    assert.equal((await t.price(other, 'pages', fresh)).state, 'ready')
    // What was bought before stays readable where the agreement covers it.
    const reads = await get(viewer, '/serp-lookups')
    if (channel === 'api') {
      assert.partialDeepStrictEqual(await brief(), { questions: null, results: null, related: [] })
      assert.deepEqual(refused(reads), [403, 'not_shared'])
      assert.deepEqual(refused(await get(viewer, compared)), [404, 'not_found'])
    } else {
      assert.equal(read<Rows>(reads).items.length, 1)
      read(await get(viewer, compared))
    }
  })

await test('an empty result page still has a measurement date', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await serpShop(resources, (request) =>
    request.body?.includes('leer') ? noResults(request) : undefined,
  )
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const offer = await t.price(program, 'pages', { ...search, phrases: ['leer'] })
  await t.confirm(program, offer.previewId)
  await t.drain()
  const { source } = await resultComparison(t.app, t.fixture.owner, t.fixture.a, {
    ...search,
    phrase: 'leer',
    device: 'desktop',
    location: null,
  })
  assert.ok(source?.empty && source.measuredAt > 0)
})

await test('a lost answer costs at most what was confirmed and is not bought twice', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await serpShop(resources, (request) => {
    if (request.body?.includes('verloren')) throw new Error('Verbindung abgebrochen')
    return request.body?.includes('leer') ? noResults(request) : undefined
  })
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const phrases = ['gartenhaus', 'verloren', 'leer', 'carport', 'pergola', 'pavillon']
  const wish = { ...search, phrases }
  const offer = await t.price(program, 'pages', wish)
  await t.confirm(program, offer.previewId)
  await t.drain()
  await t.drain()
  assert.equal(t.requests.filter(({ keyword }) => keyword === 'verloren').length, 1)
  const { rows } = await t.admin.query<{ phrase: string; shown: boolean }>(
    'SELECT phrase,value IS NOT NULL AS shown FROM data.serp_lookup ORDER BY phrase',
  )
  // The lost one ends the order. What left before it is stored with its cost.
  assert.ok(rows.some(({ phrase, shown }) => phrase === 'gartenhaus' && shown))
  assert.ok(!rows.some(({ phrase }) => phrase === 'verloren'))
  const empty = rows.find(({ phrase }) => phrase === 'leer')
  assert.equal(empty?.shown ?? false, false)
  const wallet = await t.wallet()
  assert.ok(wallet && wallet.balance >= 1000 - offer.maximumCents)
  assert.ok(wallet.reserved <= offer.maximumCents)
  // What arrived can be read now. The order is settled, so nothing more is worth waiting for.
  const told = await t.confirm(program, offer.previewId)
  assert.deepEqual([told.state, told.afterSeconds], ['incomplete', null])
  const { runs } = told
  const run = read<{ state: string }>(
    await t.server.call(program, 'runs_get', { view: 'one', runId: runs[0] }),
  )
  assert.equal(run.state, 'unresolved')
})

await test('a course whose answer got lost is not bought twice', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await serpShop(resources, (request) => {
    if (request.body?.includes('verloren')) throw new Error('Verbindung abgebrochen')
    return undefined
  })
  const program = await t.server.connect('mcp')
  await t.agree(program)
  // The first phrase goes alone, the others leave side by side.
  const wish = { ...search, phrases: ['gartenhaus', 'verloren', 'carport'] }
  const offer = await t.price(program, 'history', wish)
  await t.confirm(program, offer.previewId)
  await t.drain()
  await t.drain()
  assert.equal(t.requests.filter(({ keyword }) => keyword === 'verloren').length, 1)
  assert.ok(t.requests.every(({ path }) => path.includes('historical_serps')))
  const { rows } = await t.admin.query<{ phrase: string }>(
    "SELECT phrase FROM data.serp_lookup WHERE kind='history'",
  )
  // What was delivered stays, the lost one is never shown as measured.
  assert.ok(rows.some(({ phrase }) => phrase === 'gartenhaus'))
  assert.ok(!rows.some(({ phrase }) => phrase === 'verloren'))
  const wallet = await t.wallet()
  assert.ok(wallet && wallet.balance >= 1000 - offer.maximumCents)
  assert.ok(wallet.reserved <= offer.maximumCents)
  // Confirming again reads the same purchase.
  const again = await t.confirm(program, offer.previewId)
  assert.equal(again.previewId, offer.previewId)
  await t.drain()
  assert.equal(t.requests.filter(({ keyword }) => keyword === 'verloren').length, 1)
})
