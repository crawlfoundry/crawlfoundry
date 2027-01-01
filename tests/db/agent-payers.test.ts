// Who pays: the balance of a Cloud, a connected installation or the own supplier account.
// A budget is agreed for one of them and works for no other.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Checks } from '@crawlfoundry/contracts/agent/ai-visibility'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { agentConnections, connectionBudgets, offerExamples } from '@crawlfoundry/core'
import { budgetOf } from '../agent.ts'
import { buying, hiddenAmounts, hosted, sampled, selfHosted, supplierAmounts } from '../purchases.ts'
import { linkedInstallation } from './connect-linked-fixture.ts'
import { playedSupplier } from './market-channel-fixture.ts'
import { supplier } from './market-dispatch-fixture.ts'

await test('an installation with its own account sees the invoice in US dollars', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await buying(resources, await selfHosted(resources))
  const { owner, org } = t.fixture
  const program = await t.server.connect('mcp')
  assert.equal((await connectionBudgets.purchasePayer(t.app, owner, org)).payer, 'supplier')
  // An owner cannot agree for another payer than the one of now.
  await assert.rejects(
    connectionBudgets.confirmBudget(
      t.app,
      owner,
      org,
      program.connection.id,
      budgetOf('wallet', [t.fixture.a]),
    ),
    { code: 'conflict' },
  )
  await t.agree(program, { perPurchaseCents: 2, perPeriodCents: 3, totalCents: 3 })
  const keywordIds = await t.add(['blumen', 'rosen'])
  const offer = await t.preview(program, { keywordIds })
  assert.partialDeepStrictEqual(offer, {
    state: 'ready',
    payer: 'supplier',
    currency: 'EUR',
    maximumCents: 2,
    supplierUsd: '0.01224',
    missingCents: null,
  })
  const bought = await t.confirm(program, offer.previewId)
  assert.partialDeepStrictEqual(bought, { state: 'accepted', payer: 'supplier' })
  assert.equal(await t.deliver(bought.runs[0] ?? assert.fail()), 'completed')
  const done = await t.confirm(program, offer.previewId)
  // The estimate counts against the budget, no balance was touched.
  assert.ok((done.chargedCents ?? 0) > 0)
  assert.equal(done.budget?.periodLeftCents, 3 - (done.chargedCents ?? 0))
  assert.deepEqual(await t.wallet(), { balance: 0, reserved: 0 })
  assert.equal((await t.buy(program, ['tulpen', 'nelken'])).reason, 'per_period')

  // The invoice of the supplier is for who may buy, not for everybody who reads.
  const run = bought.runs[0] ?? assert.fail()
  const seen = await supplierAmounts(t.server, org, program, run)
  assert.ok(Number(seen.run?.actual) > 0)
  for (const usd of [...seen.sums, ...seen.jobs]) assert.ok(usd && usd > 0)
  assert.match(seen.file?.join() ?? '', /^"usd":"0\.\d+"$/)
  const reader = await t.server.connect('mcp', {
    rights: { team: ['read'], sites: ['read'], keywords: ['read'] },
  })
  assert.deepEqual(await supplierAmounts(t.server, org, reader, run), hiddenAmounts)
  const otherArea = await t.server.connect('mcp', {
    rights: { team: ['read'], sites: ['read'], keywords: ['read'], audit: ['read', 'buy'] },
  })
  assert.deepEqual(await supplierAmounts(t.server, org, otherArea, run), hiddenAmounts)
})

await test('with example data the balance pays until a real account is entered', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await buying(resources, await sampled(resources))
  const { owner, org } = t.fixture
  const program = await t.server.connect('mcp')
  const id = program.connection.id
  const payer = await connectionBudgets.purchasePayer(t.app, owner, org)
  assert.equal(payer.payer, 'wallet')
  assert.ok(payer.availableCents)
  await assert.rejects(
    connectionBudgets.confirmBudget(t.app, owner, org, id, budgetOf('supplier', [t.fixture.a])),
    {
      code: 'conflict',
    },
  )
  await t.agree(program)
  assert.partialDeepStrictEqual(await t.buy(program, ['blumen']), {
    state: 'accepted',
    payer: 'wallet',
  })

  const records = await t.server.call(program, 'sites_my_records', { view: 'budget' })
  assert.partialDeepStrictEqual(records.body.data, { budget: { state: 'active' } })
  // The operator entered an account. The invoice of a supplier is no longer covered.
  offerExamples(t.app, () => false)
  const state = async () => {
    const { budget } = await connectionBudgets.connectionBudget(t.app, owner, org, id)
    const { spending } = await agentConnections.listConnections(t.app, owner, org)
    return [budget?.state, spending.find((entry) => entry.connectionId === id)?.budget?.state]
  }
  assert.deepEqual(await state(), ['resting', 'resting'])
  // Agreed again, for the supplier. It does not cover what the balance pays.
  assert.equal((await t.agree(program)).payer, 'supplier')
  assert.deepEqual(await state(), ['active', 'active'])
  assert.partialDeepStrictEqual(await t.buy(program, ['rosen']), {
    state: 'waiting_approval',
    reason: 'payer_changed',
  })
})

await test('AI checks follow the agreed payer and stay visible only to the client', async () => {
  await using resources = new AsyncDisposableStack()
  const sample = await sampled(resources)
  const t = await buying(resources, {
    ...sample,
    options: { providers: { ...sample.options.providers, marketSupplier: playedSupplier(sample) } },
  })
  const { org, a, b, customerB } = t.fixture
  const program = await t.server.connect('mcp')
  const price = async (topic: string) =>
    t.data(
      PurchasePreview,
      await t.server.call(program, 'ai_preview', {
        action: 'topic',
        topic,
        rows: 20,
        market: 'DE',
        language: 'de',
      }),
    )
  await t.agree(program, { groups: ['keywords'] })
  assert.partialDeepStrictEqual(await price('Rosen'), {
    state: 'needs_approval',
    reason: 'not_included',
  })
  await t.agree(program, { groups: ['ai_visibility'] })
  const budget = await t.server.call(program, 'sites_my_records', { view: 'budget' })
  assert.partialDeepStrictEqual(budget.body.data, { budget: { state: 'active', payer: 'wallet' } })
  const offer = await price('Rosen')
  assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'wallet', supplierUsd: null })
  assert.equal((await t.confirm(program, offer.previewId)).state, 'accepted')

  const list = await t.server.call(program, 'ai_checks_get', {})
  const visible = t.data(Checks, list)
  assert.equal(visible.items.length, 1)
  assert.equal(visible.items[0]?.about, 'Rosen')
  const grouped = await t.server.connect('mcp', { whole: true })
  for (const scope of [{ site: a }, { websiteId: a }])
    assert.deepEqual(t.data(Checks, await t.server.call(grouped, 'ai_checks_get', scope)), visible)
  const path = `/api/v1/organizations/${org}/ai-checks`
  const api = await t.server.connect('api')
  for (const suffix of ['', `?websiteId=${a}`])
    assert.deepEqual(t.data(Checks, await t.server.rest(api, 'GET', path + suffix)), visible)
  const other = await t.server.connect('api', { customer: customerB, sites: [b] })
  assert.deepEqual(t.data(Checks, await t.server.rest(other, 'GET', path)).items, [])
  assert.equal((await t.server.rest(other, 'GET', path + `?websiteId=${a}`)).status, 404)

  offerExamples(t.app, () => false)
  const changed = await price('Tulpen')
  assert.partialDeepStrictEqual(changed, {
    state: 'needs_approval',
    payer: 'supplier',
    reason: 'payer_changed',
  })
  assert.equal((await t.confirm(program, changed.previewId)).state, 'waiting_approval')
})

await test('an installation that buys through Connect pays from there', async () => {
  await using resources = new AsyncDisposableStack()
  const other = supplier()
  // The operator of Connect may pass the data on to programs with an API key.
  const uses = ['wallet', 'connect', 'app', 'export', 'api']
  const linked = await linkedInstallation(resources, ['keywordMetrics', 'organic'], other.send, uses)
  const live = keywordSource(linked.profile) ?? assert.fail()
  const { own, worker } = linked
  const t = await buying(resources, {
    ...{ app: own.app, worker, admin: own.admin, fixture: own.fixture },
    options: { providers: { keywordRates: live.rates } },
    source: () => live,
  })
  const program = await t.server.connect('api')
  await t.agree(program)
  const offer = await t.preview(program, { keywordIds: await t.add(['blumen', 'rosen']) })
  assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'connect', supplierUsd: null })
  // Prices are those of the connected organization, in euros.
  assert.partialDeepStrictEqual(offer.items, [{ unitPrice: '0.000152', fee: '0.01512' }])
  const { state, runs } = await t.confirm(program, offer.previewId)
  assert.deepEqual([state, runs.length], ['accepted', 1])
})

await test('data nobody may pass on is not offered to a program', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources, ['app', 'wallet', 'report', 'export', 'reuse'])
  const t = await buying(resources, installation)
  const program = await t.server.connect('api')
  await t.agree(program)
  const { status, body } = await t.send(program, '/keywords/data/preview', {
    keywordIds: await t.add(['blumen']),
  })
  assert.deepEqual([status, body.error], [403, 'not_shared'])
  assert.equal((await t.wallet())?.reserved, 0)
})
