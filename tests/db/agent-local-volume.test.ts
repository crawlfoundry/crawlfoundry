import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { importKeywords } from '@crawlfoundry/core'
import { quoteLocalVolume } from '@crawlfoundry/core/local-volume'
import { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import type { Program, Reply } from '../agent.ts'
import { buying, samePendingOrder } from '../purchases.ts'
import { researchShop } from '../research-purchases.ts'
import { setup } from '../setup.ts'
import { account, ask, run, supplier, town, towns } from './local-volume-fixture.ts'

// Programs buy the search volume of one town, for saved keywords and for a research.
const refused = ({ status, body }: Reply) => [status, body.error]
const local = { data: 'local_volume', place: town }

async function shop(resources: AsyncDisposableStack) {
  const t = await researchShop(resources)
  await towns(t)
  // The supplier allows this product in writing too.
  const agree = async (uses: ('api' | 'mcp')[]) => {
    await t.admin.query(
      'UPDATE billing.supplier_agreement SET revoked_at=created_at WHERE revoked_at IS NULL',
    )
    await t.permit({
      products: ['keywordMetrics', 'keywordDiscovery', 'localKeywordMetrics'],
      uses: ['app', 'wallet', 'report', 'export', 'reuse', ...uses],
    })
  }
  await agree(['api', 'mcp'])
  const { sent, send } = supplier()
  const deliver = async (runs: string[]) => {
    const processor = run(t.worker, t.account, send)
    for (const id of runs) await processor.processOrder(id)
  }
  return { ...t, permit: agree, sent, deliver }
}

await test('Cloud quotes a town in the app and MCP without reserving or sending', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { owner, a, org } = t.fixture
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const keywordIds = await t.add(['zahnarzt'])
  const before = await t.wallet()
  const quote = await quoteLocalVolume(t.app, owner, a, ask(['garten']), t.account)
  assert.partialDeepStrictEqual(quote.place, { code: town, town: 'Teststadt0' })
  const { offer } = quote
  assert.ok(offer)
  // USD 0.09 at parity plus 50%, rounded once.
  assert.partialDeepStrictEqual(offer, {
    payer: 'wallet',
    maximumCents: 14,
    priceVersion: 2,
    availableCents: 1000,
    short: null,
    busy: false,
  })
  const preview = await t.preview(program, { ...local, place: town + 1, keywordIds })
  assert.partialDeepStrictEqual(preview, {
    state: 'ready',
    payer: 'wallet',
    currency: 'EUR',
    maximumCents: 14,
    availableCents: 1000,
    budget: { perPurchaseCents: 200, periodLeftCents: 2000, totalLeftCents: 6000 },
  })
  assert.ok(preview.previewId && preview.expiresAt)
  const now = Date.now()
  for (const until of [offer.expiresAt, Date.parse(preview.expiresAt)])
    assert.ok(until > now && until <= now + 300_000)

  const { rows } = await t.admin.query<{ id: string; place: number; state: string }>(
    'SELECT id,place,state FROM jobs.local_volume_order WHERE workspace_id=$1 ORDER BY place',
    [a],
  )
  assert.deepEqual(
    rows.map(({ place, state }) => [place, state]),
    [
      [town, 'quoted'],
      [town + 1, 'quoted'],
    ],
  )
  await t.deliver(rows.map(({ id }) => id))
  assert.deepEqual(t.sent, [])
  assert.deepEqual(await t.wallet(), before)
  const entries = await t.admin.query(
    "SELECT kind FROM billing.ledger_event WHERE organization_id=$1 AND source='local_volume'",
    [org],
  )
  assert.deepEqual(entries.rows, [])
})

await test('a program buys the search volume of a town once and inside its budget', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const program = await t.server.connect('mcp')
  const second = await t.server.connect('api')
  await t.agree(program)
  const found = await t.server.call(program, 'research_ideas', {
    ...{ view: 'towns', search: 'teststadt1', market: 'DE' },
  })
  const { items } = found.body.data as { items: { place: number; town: string }[] }
  const { place } = items.find((item) => item.town === 'Teststadt1') ?? assert.fail(found.text)
  assert.equal(place, town + 1)

  const keywordIds = await t.add(['zahnarzt', 'garten'])
  const wish = { keywordIds, ...local }
  const offer = await t.preview(program, wish)
  assert.partialDeepStrictEqual(offer, {
    ...{ state: 'ready', reason: null, kind: 'keywords.local_volume', payer: 'wallet' },
    ...{ supplierUsd: null, reused: { count: 0, oldestAt: null }, running: [], availableCents: 1000 },
  })
  const [line] = offer.items
  assert.ok(line && offer.items.length === 1 && offer.maximumCents > 0)
  assert.deepEqual(
    [line.item, line.quantity, line.cents],
    ['local_search_volume', 2, offer.maximumCents],
  )

  await suite.test('confirming twice orders once', async () => {
    const bought = await t.confirm(program, offer.previewId)
    assert.deepEqual([bought.state, bought.runs.length], ['accepted', 1])
    samePendingOrder(bought, await t.confirm(program, offer.previewId))
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: offer.maximumCents })
    assert.partialDeepStrictEqual(await t.preview(second, wish), {
      ...{ state: 'nothing_to_buy', previewId: null, running: bought.runs, maximumCents: 0 },
    })
    await t.deliver(bought.runs)
    await t.deliver(bought.runs)
    assert.equal(t.sent.length, 1)
    const done = await t.confirm(program, offer.previewId)
    assert.ok(done.chargedCents !== null && done.chargedCents <= offer.maximumCents)
    assert.deepEqual(await t.wallet(), { balance: 1000 - done.chargedCents, reserved: 0 })
  })
  await suite.test('known values are free, and buying them again needs a person', async () => {
    assert.partialDeepStrictEqual(await t.preview(second, wish), {
      ...{ state: 'nothing_to_buy', reused: { count: 2 }, maximumCents: 0 },
    })
    const again = await t.preview(program, { ...wish, fresh: true })
    assert.deepEqual([again.state, again.reason], ['needs_approval', 'fresh'])
  })
  await suite.test('a research buys for what it found', async () => {
    const named = await t.price(program, { ...local, phrases: ['kaffeemaschine test'] })
    assert.partialDeepStrictEqual(named, { state: 'ready', kind: 'research.local_volume' })
    assert.equal(named.items[0]?.quantity, 1)
    const all = await t.price(program, local)
    assert.ok((all.items[0]?.quantity ?? 0) > 1)
    assert.equal(all.maximumCents, named.maximumCents)
    const { runs } = await t.confirm(program, all.previewId)
    await t.deliver(runs)
    const { state, reused } = await t.price(second, { ...local, phrases: ['kaffeemaschine test'] })
    assert.deepEqual([state, reused.count], ['nothing_to_buy', 1])
    const rows = await t.server.call(program, 'research_get', {
      ...{ view: 'keywords', run: 1, filter: { place: town }, fields: ['phrase', 'localVolume'] },
    })
    const { items } = rows.body.data as { items: { localVolume: number | null }[] }
    assert.ok(items.some(({ localVolume }) => localVolume !== null))
  })
  await suite.test('inputs that do not fit are named', async () => {
    const wrong = async (body: object, ask = previewed) => {
      const { status, body: answer } = await ask(program, body)
      return [status, (answer.fields as { path: string }[] | undefined)?.map(({ path }) => path)]
    }
    const previewed = (by: Program, body: object) => t.server.call(by, 'keyword_data_preview', body)
    assert.deepEqual(await wrong({ keywordIds, data: 'local_volume' }), [400, ['place']])
    assert.deepEqual(await wrong({ keywordIds, data: 'metrics', place: town }), [400, ['place']])
    assert.deepEqual(await wrong({ data: 'local_volume' }, t.ask), [400, ['place']])
    assert.deepEqual(refused(await previewed(program, { ...wish, place: 1 })), [404, 'not_found'])
    const { ids } = await importKeywords(t.app, t.fixture.owner, t.fixture.a, {
      ...{ market: 'DE', language: 'en', device: 'desktop', engine: 'google', location: null },
      ...{ source: 'manual', list: null, maximumCents: 0, tracked: false },
      entries: [{ phrase: 'dentist', topic: null }],
    })
    assert.deepEqual(await wrong({ ...wish, keywordIds: [...keywordIds, ...ids] }), [
      400,
      ['keywordIds'],
    ])
  })
  await suite.test('ending the connection stops what was not sent', async () => {
    const before = await t.wallet()
    const leaving = await t.server.connect('api')
    await t.agree(leaving)
    const next = await t.preview(leaving, { ...wish, place: town + 2 })
    const { runs } = await t.confirm(leaving, next.previewId)
    const { length } = t.sent
    await t.server.end(leaving)
    await t.deliver(runs)
    assert.equal(t.sent.length, length)
    assert.deepEqual(await t.wallet(), before)
  })
})

for (const channel of ['api', 'mcp'] as const)
  await test(`without an agreement for ${channel} no town volume is offered there`, async () => {
    await using resources = new AsyncDisposableStack()
    const t = await shop(resources)
    const program = await t.server.connect(channel)
    const other = await t.server.connect(channel === 'api' ? 'mcp' : 'api')
    const wish = { keywordIds: await t.add(['zahnarzt']), ...local }
    assert.equal((await t.preview(program, wish)).state, 'needs_approval')
    await t.permit([other.channel === 'mcp' ? 'mcp' : 'api'])
    const ask =
      channel === 'mcp'
        ? await t.server.call(program, 'keyword_data_preview', wish)
        : await t.send(program, '/keywords/data/preview', wish)
    assert.deepEqual(refused(ask), [403, 'not_shared'])
    assert.equal((await t.preview(other, wish)).state, 'needs_approval')
  })

await test('an installation with example data pays towns from the balance', async () => {
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup())
  await towns(t)
  const { organizationId, workspaceId, customerId, grantId, validUntil } = account(t)
  const marketSupplier = MarketSupplier.parse({
    ...{ organizationId, workspaceId, customerId, grantId, validUntil },
    ...{ keepCopy: true, origin: 'https://supplier.example', bearer: 'ab'.repeat(32) },
    ...{ simulated: true, priceVersion: 1, dailyBudgetCents: 500 },
    domainSnapshot: { maximumCents: 17, rows: 100 },
  })
  const worker = resources.adopt(await t.worker(), (db) => db.close())
  const shop = await buying(resources, {
    ...{ app: t.app, worker, admin: t.admin, fixture: t.fixture },
    options: { providers: { marketSupplier } },
    source: () => assert.fail('No keyword order here'),
  })
  // Played orders run against the balance of the organization.
  await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [t.fixture.org])
  const program = await shop.server.connect('mcp')
  const wish = { keywordIds: await shop.add(['zahnarzt']), ...local }
  const offer = shop.data(PurchasePreview, await shop.server.call(program, 'keyword_data_preview', wish))
  assert.partialDeepStrictEqual(offer, {
    state: 'needs_approval',
    reason: 'no_budget',
    payer: 'wallet',
    supplierUsd: null,
  })
  await shop.agree(program)
  assert.equal((await shop.preview(program, wish)).state, 'ready')
})
