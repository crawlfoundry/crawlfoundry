// Who pays: the balance of a Cloud, a connected installation or the own supplier account.
// A budget is agreed for one of them and works for no other.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { agentConnections, connectionBudgets, offerExamples } from '@crawlfoundry/core'
import { budgetOf } from '../agent.ts'
import { buying, hiddenAmounts, hosted, sampled, selfHosted, supplierAmounts } from '../purchases.ts'
import { linkedInstallation } from './connect-linked-fixture.ts'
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
