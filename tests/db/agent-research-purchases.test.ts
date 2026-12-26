import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { connectionBudgets, digest } from '@crawlfoundry/core'
import type { Reply } from '../agent.ts'
import { buying } from '../purchases.ts'
import { autocomplete, researchShop } from '../research-purchases.ts'
import { setup } from '../setup.ts'
import { world } from './keyword-discovery-fixture.ts'

// What programs buy for a research, from a simulated supplier. Nothing leaves the computer.
const refused = ({ status, body }: Reply) => [status, body.error]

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
    assert.deepEqual(await t.confirm(program, offer.previewId), bought)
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
