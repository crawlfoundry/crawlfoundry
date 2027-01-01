import { randomUUID } from 'node:crypto'
import { answerLab } from '@crawlfoundry/core/answer-lab'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lineNotes } from '@crawlfoundry/contracts/agent/purchases'
import { buying, hosted, samePendingOrder } from '../purchases.ts'

await test('a program buys keyword figures inside its budget and gets them once', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const program = await t.server.connect('mcp')
  const budget = await t.agree(program)
  assert.equal(budget.state, 'active')

  const ids = await t.add(['blumen', 'rosen'])
  const offer = await t.preview(program, { keywordIds: ids })
  assert.partialDeepStrictEqual(offer, {
    state: 'ready',
    reason: null,
    kind: 'keywords.data',
    payer: 'wallet',
    maximumCents: 2,
    availableCents: 1000,
    supplierUsd: null,
    reused: { count: 0 },
    running: [],
    budget: { perPurchaseCents: 200, periodLeftCents: 2000, totalLeftCents: 6000 },
  })
  assert.deepEqual(offer.items, [
    {
      ...{ item: 'keyword_metrics', quantity: 2, unitPrice: '0.00018', fee: '0.018', cents: 2 },
      note: lineNotes.fee,
    },
  ])
  assert.equal(offer.expectedCents, 2)
  const bought = await t.confirm(program, offer.previewId)
  assert.partialDeepStrictEqual(bought, { state: 'accepted', chargedCents: null, approval: null })
  assert.equal(bought.budget?.periodLeftCents, 1998)
  const [order] = bought.runs
  assert.ok(order && bought.runs.length === 1)
  // The answer got lost and the program confirms again.
  samePendingOrder(bought, await t.confirm(program, offer.previewId))
  assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 2 })

  // Another program of the website sees that the data is on its way.
  const second = await t.server.connect('api')
  assert.partialDeepStrictEqual(await t.preview(second, { keywordIds: ids }), {
    state: 'nothing_to_buy',
    running: [order],
  })
  assert.equal(await t.deliver(order), 'completed')
  const done = await t.confirm(program, offer.previewId)
  assert.equal(done.chargedCents, 2)
  assert.equal(done.budget?.totalLeftCents, 5998)
  assert.deepEqual(await t.wallet(), { balance: 998, reserved: 0 })
  // One of two keywords would not say what the run is about.
  const run = await t.server.call(program, 'runs_get', { site: t.fixture.a, runId: order })
  assert.partialDeepStrictEqual(run.body.data, { subject: null, parts: { total: 2 } })
  assert.partialDeepStrictEqual(await t.preview(second, { keywordIds: ids }), {
    state: 'nothing_to_buy',
    previewId: null,
    reused: { count: 2 },
    running: [],
  })
  assert.equal(t.requests.length, 1)
})

await test('a connection cannot use session confirmation even within its budget', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const before = await t.wallet()
  const lab = answerLab(t.app)
  await assert.rejects(
    lab(
      {
        kind: 'mcp',
        area: 'ai_visibility',
        right: 'buy',
        client: 'lab',
        resource: 'site',
        digest: '0'.repeat(64),
      },
      t.fixture.a,
      'confirm',
      { previewId: randomUUID(), maximumCents: 1 },
    ),
    { code: 'forbidden' },
  )
  assert.deepEqual(await t.wallet(), before)
})
