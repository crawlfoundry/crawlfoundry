import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { ResearchOrders } from '@crawlfoundry/contracts/agent/research'
import { agentConnections, connectionBudgets, digest } from '@crawlfoundry/core'
import { presetRights } from '@crawlfoundry/contracts/agent/connections'
import type { Reply } from '../agent.ts'
import { buying, samePendingOrder } from '../purchases.ts'
import { autocomplete, researchShop } from '../research-purchases.ts'
import { setup } from '../setup.ts'
import { world } from './keyword-discovery-fixture.ts'

// What programs buy for a research, from a simulated supplier. Nothing leaves the computer.
const refused = ({ status, body }: Reply) => [status, body.error]

await test('one MCP client reconciles a duplicate purchase and loses buying tools on revocation', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await researchShop(resources)
  const { owner, org } = t.fixture
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const client = new Client({ name: 'Research', version: '1.0' })
  resources.defer(() => client.close())
  const address = new URL(program.address, t.server.origin)
  await client.connect(
    new StreamableHTTPClientTransport(address, {
      requestInit: { headers: { authorization: 'Bearer ' + program.token } },
      fetch: (url, init) =>
        t.server.request(String(url), {
          ...init,
          headers: Object.fromEntries(new Headers(init?.headers)),
        }),
    }),
  )
  const names = async () => {
    const { tools } = await client.listTools(undefined, { cacheMode: 'refresh' })
    return tools.map((tool) => tool.name)
  }
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args })
  const read = async (name: string, args: Record<string, unknown>) => {
    const { isError, structuredContent: body } = await call(name, args)
    assert.ok(!isError && body && typeof body === 'object' && 'data' in body)
    return body.data
  }
  const tools = await names()
  assert.ok(tools.includes('research_preview') && tools.includes('purchases_confirm'))
  const preview = async (wish: object) =>
    PurchasePreview.parse(await read('research_preview', { action: 'research', run: 1, ...wish }))
  const offer = await preview({
    data: 'metrics',
    phrases: ['Kaffeemaschine test', 'kaffeemaschine 2026'],
  })
  assert.equal(offer.state, 'ready')
  assert.deepEqual(t.requests, [])
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  const confirm = async () =>
    Purchase.parse(await read('purchases_confirm', { previewId: offer.previewId }))
  const [first, retry] = await Promise.all([confirm(), confirm()])
  assert.equal(first.state, 'accepted')
  assert.partialDeepStrictEqual(retry, {
    state: 'accepted',
    runs: first.runs,
    previewId: offer.previewId,
  })
  assert.equal(first.runs.length, 1)
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: offer.maximumCents })
  await t.drain()
  const orderId = first.runs[0] ?? assert.fail()
  const request = { view: 'orders', run: 1, orderId }
  const orders = ResearchOrders.parse(await read('research_get', request))
  assert.ok(orders.receipt?.lines.length)
  assert.deepEqual(
    orders.items.map(({ id }) => id),
    [orderId],
  )
  const done = await confirm()
  assert.equal(done.state, 'delivered')
  assert.deepEqual(done.runs, [orderId])
  assert.ok(
    done.chargedCents !== null && done.chargedCents > 0 && done.chargedCents <= offer.maximumCents,
  )
  assert.equal(orders.items[0]?.chargedCents, done.chargedCents)
  const pending = await preview({ data: 'related', methods: ['related'], rows: 10 })
  assert.equal(pending.state, 'ready')
  await agentConnections.changeConnection(t.app, owner, org, program.connection.id, {
    rights: presetRights('work'),
  })
  const remaining = await names()
  assert.ok(remaining.includes('research_get'))
  assert.ok(!remaining.includes('research_preview') && !remaining.includes('purchases_confirm'))
  for (const result of [
    await call('purchases_confirm', { previewId: pending.previewId }),
    await call('research_get', request),
  ]) {
    assert.equal(result.isError, true)
    assert.partialDeepStrictEqual(result.structuredContent, { status: 403, error: 'forbidden' })
  }
  await t.drain()
  assert.deepEqual(t.requests, ['keyword_overview'])
  assert.deepEqual(await t.wallet(), { balance: 1000 - done.chargedCents, reserved: 0 })
})

await test('a program buys figures for a research once and inside its budget', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await researchShop(resources)
  const program = await t.server.connect('mcp')
  const second = await t.server.connect('api')
  await t.agree(program)
  const wish = { data: 'metrics', phrases: ['Kaffeemaschine test', 'kaffeemaschine 2026'] }

  const offer = await t.price(program, wish)
  assert.partialDeepStrictEqual(offer, {
    ...{ state: 'ready', reason: null, kind: 'research.data', payer: 'wallet', supplierUsd: null },
    ...{ reused: { count: 0, oldestAt: null }, running: [], availableCents: 1000, missingCents: null },
  })
  const [line] = offer.items
  assert.ok(line && offer.items.length === 1 && offer.maximumCents > 0)
  assert.deepEqual([line.item, line.quantity, line.cents], ['keyword_metrics', 2, offer.maximumCents])

  await suite.test('confirming twice orders once', async () => {
    const bought = await t.confirm(program, offer.previewId)
    assert.deepEqual([bought.state, bought.runs.length], ['accepted', 1])
    assert.equal(bought.budget?.periodLeftCents, 2000 - offer.maximumCents)
    samePendingOrder(bought, await t.confirm(program, offer.previewId))
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: offer.maximumCents })
    // Another program sees that they are on their way.
    assert.partialDeepStrictEqual(await t.price(second, wish), {
      ...{ state: 'nothing_to_buy', previewId: null, running: bought.runs, maximumCents: 0 },
    })
    await t.drain()
    assert.deepEqual(t.requests, ['keyword_overview'])
    const done = await t.confirm(program, offer.previewId)
    assert.ok(done.chargedCents !== null && done.chargedCents <= offer.maximumCents)
    assert.deepEqual([done.state, done.afterSeconds], ['delivered', null])
    assert.deepEqual(await t.wallet(), { balance: 1000 - done.chargedCents, reserved: 0 })
    assert.equal(done.budget?.totalLeftCents, 6000 - done.chargedCents)
    // The Cloud knows what its supplier bills. The run names only what the balance paid.
    const { rows } = await t.admin.query(
      `SELECT FROM billing.discovery_lines WHERE task_id=$1 AND receipt->>'usd' IS NOT NULL`,
      [done.runs[0]],
    )
    assert.ok(rows.length)
    const run = await t.server.call(program, 'runs_get', { view: 'one', runId: done.runs[0] })
    assert.partialDeepStrictEqual(run.body.data, { chargedCents: done.chargedCents, supplierUsd: null })
    const rights = presetRights('view')
    const reader = await t.server.connect('mcp', { rights })
    const api = await t.server.connect('api', { rights })
    const get = (path: string) => t.server.rest(api, 'GET', '/api/v1/sites/' + t.fixture.a + path)
    const runId = done.runs[0]!
    const research = { spentCents: null }
    const order = { maximumCents: null, chargedCents: null, heldCents: null }
    const detail = { maximumCents: null, chargedCents: null, reservedCents: null, supplierUsd: null }
    const ask = (view: string, args: object) => t.server.call(reader, 'research_get', { view, ...args })
    for (const [reply, expected] of [
      [await get('/research-runs?fields=all'), research],
      [await get('/research-runs/1/orders'), order],
      [await ask('list', { fields: ['all'] }), research],
      [await ask('orders', { run: 1 }), order],
      [await t.server.call(reader, 'runs_get', { view: 'list' }), { chargedCents: null }],
    ] as const) {
      assert.equal(reply.status, 200, reply.text)
      const { items } = reply.body.data as { items: { state: string }[] }
      assert.ok(items.length)
      for (const item of items) {
        assert.ok(item.state)
        assert.partialDeepStrictEqual(item, expected)
      }
    }
    for (const reply of [
      await get('/runs/' + runId),
      await t.server.call(reader, 'runs_get', { view: 'one', runId }),
    ]) {
      assert.equal(reply.status, 200, reply.text)
      assert.match(JSON.stringify(reply.body.data), /"state":/)
      assert.partialDeepStrictEqual(reply.body.data, { id: runId, ...detail })
    }
    const orders = await t.server.call(program, 'research_get', { view: 'orders', run: 1 })
    assert.match(JSON.stringify(orders.body.data), /"chargedCents":/)
    const request = { view: 'orders', run: 1, orderId: runId }
    const path = '/research-runs/1/orders?orderId=' + runId
    assert.deepEqual(refused(await get(path)), [403, 'forbidden'])
    assert.deepEqual(refused(await t.server.call(reader, 'research_get', request)), [403, 'forbidden'])
    const receipt = await t.server.call(program, 'research_get', request)
    const viaApi = await t.server.rest(second, 'GET', '/api/v1/sites/' + t.fixture.a + path)
    assert.equal(receipt.status, 200, receipt.text)
    assert.equal(viaApi.status, 200, viaApi.text)
    assert.deepEqual(viaApi.body.data, receipt.body.data)
    const { lines } = (receipt.body.data as { receipt: { lines: unknown[] } }).receipt
    assert.ok(lines.length > 0)
    for (const item of lines) assert.deepEqual(Object.keys(item as object).sort(), ['id', 'quantity'])
    const unknown = await t.server.call(program, 'research_get', { ...request, orderId: randomUUID() })
    assert.deepEqual(refused(unknown), [404, 'not_found'])
  })
  await suite.test('known figures are free, and buying them again needs a person', async () => {
    const known = await t.price(second, wish)
    // The supplier answered for one of the two.
    assert.equal(known.reused.count + known.items.reduce((sum, item) => sum + item.quantity, 0), 2)
    assert.ok(known.reused.count > 0 && known.reused.oldestAt)
    const again = await t.price(program, { ...wish, fresh: true })
    assert.deepEqual([again.state, again.reason], ['needs_approval', 'fresh'])
    const rest = await t.price(program, { data: 'metrics' })
    assert.deepEqual([rest.state, rest.reused.count], ['ready', known.reused.count])
  })
  await suite.test('more keywords and those of a rival have their own price', async () => {
    const related = await t.price(program, { data: 'related', methods: ['related'], rows: 10 })
    assert.deepEqual([related.state, related.items[0]?.item], ['ready', 'related_keywords'])
    await t.confirm(program, related.previewId)
    await t.drain()
    assert.partialDeepStrictEqual(
      await t.price(second, { data: 'related', methods: ['related'], rows: 10 }),
      { state: 'nothing_to_buy', reused: { count: 1 } },
    )
    const rival = await t.price(program, { data: 'competitor', domain: 'rival.example', rows: 10 })
    assert.deepEqual([rival.state, rival.items[0]?.item], ['ready', 'competitor_keywords'])
  })
  await suite.test('inputs that do not fit are named', async () => {
    const wrong = async (body: object) => {
      const { status, body: answer } = await t.ask(program, body)
      return [status, (answer.fields as { path: string }[] | undefined)?.map(({ path }) => path)]
    }
    assert.deepEqual(await wrong({ data: 'metrics', supplier: 'seranking' }), [400, ['supplier']])
    assert.deepEqual(refused(await t.ask(program, { data: 'questions', supplier: 'seranking' })), [
      409,
      'not_configured',
    ])
    assert.deepEqual(await wrong({ data: 'competitor' }), [400, ['domain']])
    assert.deepEqual(await wrong({ data: 'metrics', domain: 'rival.example' }), [400, ['domain']])
    assert.deepEqual(await wrong({ ...wish, filter: {} }), [400, ['filter']])
    const unknown = await t.ask(program, { data: 'metrics', phrases: ['nie gefunden'] })
    assert.deepEqual(refused(unknown), [404, 'not_found'])
    // The Cloud asks no AI models.
    assert.deepEqual(refused(await t.ask(program, { data: 'ai_searches' })), [409, 'not_configured'])
  })
  await suite.test('ending the connection stops what was not sent', async () => {
    const before = await t.wallet()
    const leaving = await t.server.connect('api')
    await t.agree(leaving)
    const next = await t.price(leaving, { data: 'competitor', domain: 'rival.example', rows: 10 })
    await t.confirm(leaving, next.previewId)
    const sent = t.requests.length
    await t.server.end(leaving)
    await t.drain()
    assert.equal(t.requests.length, sent)
    assert.deepEqual(await t.wallet(), before)
  })
})

for (const channel of ['api', 'mcp'] as const)
  await test(`without an agreement for ${channel} nothing is offered there`, async () => {
    await using resources = new AsyncDisposableStack()
    const t = await researchShop(resources)
    const program = await t.server.connect(channel)
    const other = await t.server.connect(channel === 'api' ? 'mcp' : 'api')
    assert.equal((await t.price(program, { data: 'metrics' })).state, 'needs_approval')
    // The next agreement covers the other way only.
    await t.admin.query('UPDATE billing.supplier_agreement SET revoked_at=created_at')
    await t.permit({ uses: ['app', 'wallet', 'report', 'export', 'reuse', other.channel] })
    assert.deepEqual(refused(await t.ask(program, { data: 'metrics' })), [403, 'not_shared'])
    assert.equal((await t.price(other, { data: 'metrics' })).state, 'needs_approval')
  })

await test('with an account of its own an installation pays the supplier itself', async (suite) => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a, org } = t.fixture
  await w.start()
  await using resources = new AsyncDisposableStack()
  const shop = await buying(resources, {
    ...{ app: t.app, worker: w.worker, admin: t.admin, fixture: t.fixture },
    options: { connectionKey: w.key, discovery: { autocomplete, models: true } },
    source: () => assert.fail('No keyword order here'),
  })
  const program = await shop.server.connect('mcp')
  const ask = (body: object) =>
    shop.server.call(program, 'research_preview', { action: 'research', run: 1, ...body })
  const price = async (body: object) => shop.data(PurchasePreview, await ask(body))

  await suite.test('AI models need nobody else to agree', async () => {
    const reader = await shop.server.connect('mcp', { rights: presetRights('view') })
    const models = await shop.server.call(reader, 'research_ideas', { view: 'models' })
    assert.equal(models.status, 200)
    assert.match(JSON.stringify(models.body.data), /"model":/)
    const { items } = models.body.data as { items: { maximumCents: number | null }[] }
    for (const model of items) assert.equal(model.maximumCents, null)
    const offer = await price({ data: 'ai_searches', phrases: ['kaffeemaschine test'] })
    // Without a budget a person decides.
    assert.partialDeepStrictEqual(offer, {
      ...{ state: 'needs_approval', reason: 'no_budget', payer: 'supplier', supplierUsd: null },
    })
    assert.ok(offer.items.length && offer.items.every(({ item }) => item === 'ai_question'))
    assert.equal(
      offer.items.reduce((sum, { cents }) => sum + cents, 0),
      offer.maximumCents,
    )
    await shop.agree(program)
    const again = await price({ data: 'ai_searches', phrases: ['kaffeemaschine test'] })
    assert.equal(again.state, 'ready')
    const bought = await shop.confirm(program, again.previewId)
    assert.equal(bought.state, 'accepted')
    await w.drain()
    assert.ok(w.ai.length > 0)
    const found = await shop.server.call(program, 'research_get', { view: 'fanouts', run: 1 })
    assert.match(found.text, /kaffeemaschine vergleich 2026/)
  })
  await suite.test('bought data needs the agreement for its way', async () => {
    const wish = { data: 'metrics', phrases: ['kaffeemaschine test', 'kaffeemaschine 2026'] }
    assert.deepEqual(refused(await ask(wish)), [403, 'not_shared'])
    // A person sees the price in the app, which names the account.
    await w.discovery.quote(owner, a, 1, { kind: 'metrics' })
    const { rows } = await t.admin.query<{ account: string; epoch: string }>(
      `SELECT billing.discovery_account(d.plan) AS account,i.epoch FROM data.discovery_task d,app.installation i
       WHERE d.kind='metrics' LIMIT 1`,
    )
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO billing.supplier_contract
       (id,epoch,mode,organization_id,workspace_id,supplier,account_hash,channel,product,recipient,reference,evidence_hash,expires_at)
       VALUES ($1,$2,'selfhost',$3,$4,'dataforseo',$5,'mcp','keywordDiscovery',$6,'test-approval',$7,$8)`,
      [
        id,
        rows[0]?.epoch,
        org,
        a,
        rows[0]?.account,
        program.connection.id,
        digest(id),
        Date.now() + 600000,
      ],
    )
    const offer = await price(wish)
    assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'supplier', availableCents: null })
    assert.ok(offer.supplierUsd && Number(offer.items[0]?.fee) > 0 && offer.items[0]?.quantity === 2)
    const posts = w.posts()
    const bought = await shop.confirm(program, offer.previewId)
    await w.drain()
    assert.equal(w.posts(), posts + 1)
    const done = await shop.confirm(program, offer.previewId)
    assert.deepEqual([done.runs, done.chargedCents !== null], [bought.runs, true])
    const run = await shop.server.call(program, 'runs_get', { view: 'one', runId: done.runs[0] })
    const { supplierUsd } = run.body.data as { supplierUsd: { actual: string } | null }
    const billed = Number(supplierUsd?.actual)
    assert.ok(billed > 0 && billed <= Number(offer.supplierUsd), run.text)
    const { budget } = await connectionBudgets.connectionBudget(t.app, owner, org, program.connection.id)
    assert.ok(budget)
  })
})
