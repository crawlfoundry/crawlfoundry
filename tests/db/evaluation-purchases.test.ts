import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exportService, exportSources, Fault } from '@crawlfoundry/core'
import { saveBusinessReference } from '@crawlfoundry/core/local-businesses'
import { agentServer } from '../agent.ts'
import { samePendingOrder } from '../purchases.ts'
import { evaluations, evaluationShop, place, refused, type Evaluation } from '../evaluations.ts'
import { setup } from '../setup.ts'

// What holds for every evaluation a program buys: bulk checks, courses over years, listings
// and reviews. What they contain is in target-checks, search-trends and business-details.
const kinds = Object.keys(evaluations) as Evaluation[]
const files = [
  { kind: 'domains.check', filter: { number: 1 }, path: '/bulk-checks/1/export?format=csv' },
  { kind: 'research.trends', filter: {}, path: '/search-trends/export?format=csv' },
  { kind: 'local.profiles', filter: {}, path: '/local/profiles/export?format=csv' },
  { kind: 'local.reviews', filter: {}, path: '/local/reviews/export?format=csv' },
]
const code = (error: unknown) => (error instanceof Fault ? error.code : assert.fail(String(error)))
const orders = (paths: string[]) => paths.filter((path) => !path.endsWith('user_data')).length

for (const kind of kinds)
  await test(`${kind}: bought once within the budget, then free`, async (suite) => {
    await using resources = new AsyncDisposableStack()
    const t = await evaluationShop(resources)
    const { b, customerB } = t.fixture
    const program = await t.server.connect('mcp')
    const second = await t.server.connect('api')
    await t.agree(program)
    const wish = t.wish(kind)
    const offer = await t.price(program, kind, wish)
    assert.partialDeepStrictEqual(offer, {
      ...{ state: 'ready', reason: null, payer: 'wallet', supplierUsd: null, running: [] },
      ...{ reused: { count: 0 }, availableCents: 1000 },
    })
    assert.equal(
      offer.items.reduce((sum, { cents }) => sum + cents, 0),
      offer.maximumCents,
    )

    await suite.test('confirming twice orders once', async () => {
      const bought = await t.confirm(program, offer.previewId)
      assert.deepEqual([bought.state, bought.runs.length], ['accepted', 1])
      samePendingOrder(bought, await t.confirm(program, offer.previewId))
      assert.deepEqual(await t.wallet(), { balance: 1000, reserved: offer.maximumCents })
      // Another program sees that it is on its way.
      assert.partialDeepStrictEqual(await t.price(second, kind, wish), {
        ...{ state: 'nothing_to_buy', previewId: null, running: bought.runs, maximumCents: 0 },
      })
      await t.drain()
      await t.drain()
      assert.equal(orders(t.supplier.orders), 1)
      const done = await t.confirm(program, offer.previewId)
      assert.ok(done.chargedCents !== null && done.chargedCents <= offer.maximumCents)
      assert.deepEqual(await t.wallet(), { balance: 1000 - done.chargedCents, reserved: 0 })
    })
    await suite.test('current data is free, and buying it again needs a person', async () => {
      const known = await t.price(second, kind, wish)
      assert.deepEqual([known.state, known.reused.count], ['nothing_to_buy', 1])
      assert.ok(known.reused.oldestAt)
      const again = await t.price(program, kind, { ...wish, fresh: true })
      assert.deepEqual([again.state, again.reason], ['needs_approval', 'fresh'])
    })
    await suite.test('without a budget a person is asked and nothing is ordered', async () => {
      const sent = orders(t.supplier.orders)
      const asked = await t.price(second, kind, t.wish(kind, 1))
      assert.deepEqual([asked.state, asked.reason], ['needs_approval', 'no_budget'])
      const waiting = await t.confirm(second, asked.previewId)
      assert.equal(waiting.state, 'waiting_approval')
      assert.ok(waiting.approval?.url)
      await t.drain()
      assert.equal(orders(t.supplier.orders), sent)
    })
    await suite.test('what was bought stands among the purchases with the same time', async () => {
      type Entry = { area: string; kind: string; state: string; count: number; freshUntil: string }
      const reply = await t.server.call(program, 'project_context', { view: 'purchases' })
      assert.equal(reply.status, 200, reply.text)
      const entries = (reply.body.data as { items: Entry[] }).items
      const names = {
        ...{ check: 'bulk_figures', trends: 'search_trends' },
        ...{ profiles: 'business_profiles', reviews: 'business_reviews' },
      }
      const entry = entries.find((row) => row.kind === names[kind]) ?? assert.fail(reply.text)
      assert.deepEqual([entry.state, entry.count], ['current', 1])
      const days = (Date.parse(entry.freshUntil) - Date.now()) / 86_400_000
      assert.equal(Math.round(days), kind === 'check' || kind === 'trends' ? 30 : 7)
    })
    await suite.test('another customer and another website reach none of it', async () => {
      const stranger = await t.server.connect('api', { sites: [b], customer: customerB })
      assert.deepEqual(refused(await t.ask(stranger, kind, wish)), [404, 'not_found'])
      assert.deepEqual(refused(await t.ask(second, kind, wish, b)), [404, 'not_found'])
      const { list } = evaluations[kind]
      const own = `/api/v1/sites/${t.fixture.a}${list}`
      assert.deepEqual(refused(await t.server.rest(stranger, 'GET', own)), [404, 'not_found'])
      assert.deepEqual(
        refused(await t.server.rest(stranger, 'POST', `/api/v1/sites/${b}/purchases`, offer)),
        [400, 'invalid_request'],
      )
      const foreign = await t.server.rest(stranger, 'POST', `/api/v1/sites/${b}/purchases`, {
        previewId: offer.previewId,
      })
      assert.deepEqual(refused(foreign), [404, 'not_found'])
    })
    await suite.test('an answer that got lost is not ordered again', async () => {
      const before = await t.wallet()
      const sent = orders(t.supplier.orders)
      t.supplier.lost = true
      const next = await t.price(program, kind, t.wish(kind, 2))
      await t.confirm(program, next.previewId)
      await t.drain()
      await t.drain()
      assert.equal(orders(t.supplier.orders), sent + 1)
      const wallet = await t.wallet()
      assert.ok(wallet && before && wallet.balance >= before.balance - next.maximumCents)
      assert.ok(wallet.reserved <= next.maximumCents)
    })
  })

for (const channel of ['api', 'mcp'] as const)
  await test(`without an agreement for ${channel} no evaluation is sold or shown there`, async () => {
    await using resources = new AsyncDisposableStack()
    const t = await evaluationShop(resources)
    const program = await t.server.connect(channel)
    const other = await t.server.connect(channel === 'api' ? 'mcp' : 'api')
    await t.agree(other)
    for (const kind of kinds) await t.buy(other, kind, t.wish(kind))
    await t.admin.query('UPDATE billing.supplier_agreement SET revoked_at=created_at')
    await t.permit({ uses: ['app', 'wallet', 'report', 'export', 'reuse', other.channel] })
    const get = (path: string) => t.server.rest(program, 'GET', `/api/v1/sites/${t.fixture.a}${path}`)
    for (const kind of kinds) {
      assert.deepEqual(refused(await t.ask(program, kind, t.wish(kind, 1))), [403, 'not_shared'], kind)
      assert.equal((await t.price(other, kind, t.wish(kind, 1))).state, 'ready', kind)
    }
    const withheld =
      channel === 'mcp'
        ? await t.server.call(program, 'local_businesses', { view: 'profiles', fields: ['all'] })
        : await get('/local/profiles?fields=all')
    assert.match(withheld.text, /not_shared/)
    assert.doesNotMatch(withheld.text, /has_wheelchair_accessible_entrance|09:00|7\.5\b/)
    if (channel === 'mcp') return
    // The list of checks names what was asked. Only the figures are bought.
    for (const list of ['/search-trends', '/local/reviews'])
      assert.deepEqual(refused(await get(list)), [403, 'not_shared'], list)
    const check = await get('/bulk-checks/1?fields=all')
    assert.equal(check.status, 200, check.text)
    assert.partialDeepStrictEqual(check.body, {
      data: { items: [{ authority: null, measuredAt: null }] },
      missing: [{ fields: ['items.authority'], reason: 'not_shared' }],
    })
    const profiles = await get('/local/profiles')
    assert.ok(!profiles.text.includes('4.4'), profiles.text)
    assert.ok(profiles.text.includes('not_shared'), profiles.text)
    // A file cannot say what is missing in it.
    for (const file of files) assert.deepEqual(refused(await get(file.path)), [403, 'not_shared'])
  })

await test('a person takes bought data along only where the agreement covers files', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const { owner, a } = t.fixture
  const program = await t.server.connect('mcp')
  await t.agree(program)
  for (const kind of kinds) await t.buy(program, kind, t.wish(kind))
  await t.buy(program, 'check', { ...t.wish('check', 3), figures: ['search'] })
  await t.confirm(program, (await t.lookUp(program, 'gartenhaus')).previewId)
  await t.drain()
  const service = exportService(t.app, exportSources(t.app))
  const take = async () => {
    const taken: string[] = []
    for (const { kind, filter } of [...files, { kind: 'research.serps', filter: {} }]) {
      const file = service.create(owner, a, { kind, format: 'csv', filter: { ...filter } })
      taken.push(await file.then(({ rows }) => `${kind} ${String(rows > 0)}`, code))
    }
    return taken
  }
  assert.deepEqual(await take(), [...files.map(({ kind }) => `${kind} true`), 'research.serps true'])
  await t.admin.query('UPDATE billing.supplier_agreement SET revoked_at=created_at')
  await t.permit({ uses: ['app', 'wallet', 'report', 'reuse', 'api', 'mcp'] })
  assert.deepEqual(await take(), Array<string>(files.length + 1).fill('forbidden'))
})

await test('without a source every preview says who has to set it up', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const site = `/api/v1/sites/${t.fixture.a}`
  const api = await server.connect('api')
  const mcp = await server.connect('mcp')
  const phrases = ['gartenhaus']
  const saved = { reference: '1001', name: 'Gärtnerei' }
  const { id } = await saveBusinessReference(t.app, t.fixture.owner, t.fixture.a, saved)
  const businessIds = [id]
  for (const [path, tool, body] of [
    ['/serp-lookups/preview', 'research_preview', { action: 'serp_pages', phrases }],
    ['/serp-history/preview', 'research_preview', { action: 'serp_history', phrases }],
    ['/bulk-checks/preview', 'domains_preview', { action: 'check', targets: ['firma.auditfixture'] }],
    ['/search-trends/preview', 'research_preview', { action: 'trends', phrases }],
    ['/local/profiles/preview', 'local_preview', { action: 'profiles', businessIds }],
    ['/local/reviews/preview', 'local_preview', { action: 'reviews', businessIds }],
  ] as const) {
    const { action, ...input } = { ...body, ...place }
    const rest = await server.rest(api, 'POST', site + path, input)
    assert.deepEqual(refused(rest), [409, 'not_configured'], path)
    assert.deepEqual([rest.body.retry, rest.body.retryAfter], ['no', undefined])
    const reply = await server.call(mcp, tool, { ...input, action })
    assert.deepEqual(refused(reply), [409, 'not_configured'], tool)
    assert.match(reply.text, /operator of this installation has to set up/)
    assert.doesNotMatch(reply.text, /Retry after/)
  }
})
