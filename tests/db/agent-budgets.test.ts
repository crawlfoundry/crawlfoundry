// The limits of a budget, exactly to the cent, also with two purchases at once.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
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
