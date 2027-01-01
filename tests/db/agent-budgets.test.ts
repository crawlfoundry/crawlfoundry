// The limits of a budget, exactly to the cent, also with two purchases at once.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import { connectionBudgets } from '@crawlfoundry/core'
import type { Program } from '../agent.ts'
import { buying, hosted, sampled } from '../purchases.ts'

await test('a budget is never exceeded', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  let word = 0
  // Up to eleven keywords cost two cents.
  const offer = async (program: Program, count = 2) => {
    const phrases = Array.from({ length: count }, () => 'wort ' + String(++word))
    return t.preview(program, { keywordIds: await t.add(phrases) })
  }
  const small = { perPurchaseCents: 2, perPeriodCents: 3, totalCents: 3 }
  const reserved = async () => (await t.wallet())?.reserved ?? assert.fail()

  await suite.test('an owner mandate cannot lift the website budget', async () => {
    const program = await t.server.connect('mcp')
    await t.agree(program, small)
    const { a } = t.fixture
    const before = await reserved()
    await t.admin.query(
      "INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES(gen_random_uuid(),'workspace',$1,'cents','monthly',0)",
      [a],
    )
    try {
      assert.partialDeepStrictEqual(await offer(program), {
        blocked: 'limit',
        state: 'limit_reached',
        limit: {
          scope: 'workspace',
          period: 'monthly',
          remainingCents: 0,
          canRaise: false,
          raise: null,
        },
      })
      assert.equal(await reserved(), before)
    } finally {
      await t.admin.query(
        "UPDATE billing.budget SET maximum=2147483647 WHERE kind='workspace' AND subject=$1 AND unit='cents'",
        [a],
      )
    }
  })

  await suite.test('two orders at once share what is left', async () => {
    const program = await t.server.connect('mcp')
    await t.agree(program, small)
    const offers = [await offer(program), await offer(program)]
    assert.deepEqual(
      offers.map(({ state }) => state),
      ['ready', 'ready'],
    )
    const before = await reserved()
    const answers = await Promise.all(offers.map(({ previewId }) => t.confirm(program, previewId)))
    assert.deepEqual(answers.map(({ state }) => state).sort(), ['accepted', 'waiting_approval'])
    const asked = answers.find(({ state }) => state === 'waiting_approval')
    assert.partialDeepStrictEqual(asked, { reason: 'per_period', runs: [], chargedCents: 0 })
    assert.equal(await reserved(), before + 2)
  })

  await suite.test('the same confirmation twice at once orders once', async () => {
    const program = await t.server.connect('api')
    await t.agree(program)
    const { previewId } = await offer(program)
    const before = await reserved()
    const answers = await Promise.all([1, 2, 3].map(() => t.confirm(program, previewId)))
    assert.equal(new Set(answers.map(({ runs }) => runs.join())).size, 1)
    assert.equal(answers[0]?.runs.length, 1)
    assert.equal(await reserved(), before + 2)
  })

  await suite.test('the last cent counts and one more asks a person', async () => {
    const program = await t.server.connect('api')
    await t.agree(program, { perPurchaseCents: 2, perPeriodCents: 4, totalCents: 5 })
    const dear = await offer(program, 12)
    assert.equal(dear.maximumCents, 3)
    assert.partialDeepStrictEqual(dear, { state: 'needs_approval', reason: 'per_purchase' })
    for (const left of [2, 0]) {
      const bought = await t.confirm(program, (await offer(program)).previewId)
      assert.partialDeepStrictEqual(bought, { state: 'accepted', budget: { periodLeftCents: left } })
    }
    assert.partialDeepStrictEqual(await offer(program), {
      state: 'needs_approval',
      reason: 'per_period',
    })
    // A new period of 30 days opens again what the total still allows: one cent.
    await t.age(program, 29)
    assert.equal((await offer(program)).reason, 'per_period')
    await t.age(program, 1)
    const later = await offer(program)
    assert.partialDeepStrictEqual(later, {
      state: 'needs_approval',
      reason: 'total',
      budget: { periodLeftCents: 4, totalLeftCents: 1 },
    })
  })

  await suite.test('two programs never buy the same data', async () => {
    const programs = [await t.server.connect('mcp'), await t.server.connect('api')]
    for (const program of programs) await t.agree(program)
    const keywordIds = await t.add(['doppelt', 'gemoppelt'])
    const before = await reserved()
    const offers = await Promise.all(programs.map((program) => t.preview(program, { keywordIds })))
    const answers = await Promise.all(
      programs.map((program, n) =>
        t.send(program, '/purchases', { previewId: offers[n]?.previewId }).then(
          ({ status }) => status,
          () => 0,
        ),
      ),
    )
    // MCP tokens are no use in REST, so the first one confirms through its tool.
    assert.equal(answers[1], 202)
    const first = await t.server.call(programs[0]!, 'purchases_confirm', {
      previewId: offers[0]?.previewId,
    })
    assert.notEqual(first.status === 200 && 'data' in first.body, true, first.text)
    assert.equal(await reserved(), before + 2)
  })

  await suite.test('a preview works for its connection, website and five minutes only', async () => {
    const program = await t.server.connect('api', { sites: [t.fixture.a] })
    const stranger = await t.server.connect('api')
    const elsewhere = await t.server.connect('api', {
      sites: [t.fixture.b],
      customer: t.fixture.customerB,
    })
    for (const each of [program, stranger, elsewhere]) await t.agree(each)
    const { previewId } = await offer(program)
    const refused = async (who: Program, body: object, site: string = t.fixture.a) => {
      const { status, body: answer } = await t.send(who, '/purchases', body, site)
      return [status, answer.error]
    }
    assert.deepEqual(await refused(stranger, { previewId }), [404, 'not_found'])
    assert.deepEqual(await refused(elsewhere, { previewId }, t.fixture.b), [404, 'not_found'])
    assert.deepEqual(await refused(elsewhere, { previewId }), [404, 'not_found'])
    assert.deepEqual(await refused(program, { previewId }, t.fixture.b), [404, 'not_found'])
    assert.deepEqual(await refused(program, { previewId: randomUUID() }), [404, 'not_found'])
    // Neither price nor quantity can come from the program.
    assert.deepEqual(await refused(program, { previewId, maximumCents: 1 }), [400, 'invalid_request'])
    await t.admin.query('UPDATE jobs.agent_offer SET expires_at=created_at+1 WHERE id=$1', [previewId])
    assert.deepEqual(await refused(program, { previewId }), [410, 'detail_expired'])
  })
})

for (const limit of ['perPurchaseCents', 'perPeriodCents', 'totalCents'] as const) {
  await test(`lowering ${limit} stops a single client's unsent purchase`, async () => {
    await using resources = new AsyncDisposableStack()
    const { installation } = await hosted(resources)
    const t = await buying(resources, installation)
    const { owner, org } = t.fixture
    const program = await t.server.connect('api')
    const budget = await t.agree(program)
    const order = await t.buy(program, ['rosen', 'tulpen'])
    assert.equal(order.state, 'accepted')
    const before = (await t.wallet()) ?? assert.fail()
    assert.equal(before.reserved, 2)
    await connectionBudgets.lowerBudget(t.app, owner, org, program.connection.id, {
      budgetId: budget.id,
      [limit]: Cents.parse(1),
    })
    await t.deliver(order.runs[0] ?? assert.fail())
    assert.deepEqual(t.requests, [])
    assert.deepEqual(await t.wallet(), { balance: before.balance, reserved: 0 })
  })
}

await test('too little balance says what is missing', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await buying(resources, await sampled(resources))
  const program = await t.server.connect('api')
  await t.admin.query('UPDATE billing.wallet SET balance=1')
  const poor = await t.preview(program, { keywordIds: await t.add(['blumen', 'rosen']) })
  assert.partialDeepStrictEqual(poor, {
    previewId: null,
    state: 'insufficient_funds',
    maximumCents: 3,
  })
  assert.equal(poor.missingCents, 3 - (poor.availableCents ?? assert.fail()))
  assert.match(poor.link ?? '', /\/o\/[^/]+\/funds$/)
})
