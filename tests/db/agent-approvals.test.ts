// Outside a budget a person decides. The program asks, waits and never answers itself.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Purchase } from '@crawlfoundry/contracts/agent/purchases'
import { updateService } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import type { Program } from '../agent.ts'
import { buying, hosted } from '../purchases.ts'

await test('a person answers for a program', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const { owner, editor, reader, other: stranger, org, a } = t.fixture
  // The shared list of everything that waits for a person.
  const waiting = async (person: Principal) => {
    const list = updateService(installation.app).approvals(person, org, { kinds: ['purchase'] })
    return (await list).items.map(({ number, decides, mine }) => ({ number, decides, mine }))
  }
  const program = await t.server.connect('mcp')
  const request = async (body: object) =>
    t.data(Purchase, await t.server.call(program, 'approvals_request', body))
  const decide = async (person: Principal, number: number, cents?: number) => {
    const { offerId, preview } = await t.people.price(person, a, number)
    return t.people.approve(person, a, number, {
      offerId: offerId ?? assert.fail(),
      maximumCents: cents ?? preview.maximumCents,
      supplierUsd: preview.supplierUsd,
      confirmed: true,
    })
  }
  const number = ({ approval }: Purchase) => approval?.number ?? assert.fail()

  await suite.test('without a budget everything waits and nothing is reserved', async () => {
    const asked = await t.buy(program, ['eins', 'zwei'])
    assert.partialDeepStrictEqual(asked, {
      state: 'waiting_approval',
      reason: 'no_budget',
      runs: [],
      chargedCents: 0,
      budget: null,
    })
    const n = number(asked)
    assert.match(asked.approval?.url ?? '', new RegExp(`/o/[^/]+/w/[^/]+/approvals/${String(n)}$`))
    assert.equal((await t.wallet())?.reserved, 0)
    // Its own words arrive with the question.
    const again = await request({
      action: 'ask',
      previewId: asked.previewId,
      reason: 'Für den Themenplan.',
    })
    assert.equal(number(again), n)
    const { items } = await t.people.approvals(owner, a)
    assert.partialDeepStrictEqual(items[0], {
      number: n,
      text: 'Für den Themenplan.',
      decides: true,
      connection: { id: program.connection.id },
      shown: { maximumCents: 2, items: [{ quantity: 2 }] },
    })
    assert.deepEqual(await waiting(owner), [{ number: n, decides: true, mine: true }])
    assert.deepEqual(await waiting(editor), [{ number: n, decides: true, mine: false }])
    assert.deepEqual(await waiting(reader), [{ number: n, decides: false, mine: false }])
    await assert.rejects(waiting(stranger))
    // Reading is enough to see it, not to answer it.
    assert.equal((await t.people.approval(reader, a, n)).decides, false)
    await assert.rejects(decide(reader, n), { code: 'forbidden' })
    // The page of a person is closed to every program, also with its own number.
    const page = `/api/v1/workspaces/${a}/purchase-approvals/${String(n)}`
    const other = await t.server.connect('api')
    for (const [method, path] of [
      ['GET', page],
      ['POST', page + '/price'],
      ['POST', page + '/approve'],
    ] as const)
      assert.notEqual(
        (await t.server.rest(other, method, path, method === 'GET' ? undefined : {})).status,
        200,
        path,
      )
    await assert.rejects(decide(owner, n, 1), { code: 'conflict' })

    const done = await decide(editor, n)
    assert.partialDeepStrictEqual(done, { state: 'accepted', person: editor.name })
    assert.deepEqual(await waiting(owner), [])
    const bought = await t.confirm(program, asked.previewId)
    assert.partialDeepStrictEqual(bought, { state: 'accepted', budget: null })
    assert.equal(await t.deliver(bought.runs[0] ?? assert.fail()), 'completed')
    assert.equal((await t.confirm(program, asked.previewId)).chargedCents, 2)
    // Answered once is answered. The same consent again changes nothing.
    await assert.rejects(t.people.decline(owner, a, n), { code: 'conflict' })
  })

  await suite.test('an approved purchase is not taken from the budget', async () => {
    await t.agree(program, { perPurchaseCents: 1, perPeriodCents: 10, totalCents: 10 })
    const asked = await t.buy(program, ['drei', 'vier'])
    assert.equal(asked.reason, 'per_purchase')
    await decide(owner, number(asked))
    const bought = await t.confirm(program, asked.previewId)
    assert.partialDeepStrictEqual(bought, { state: 'accepted', budget: { periodLeftCents: 10 } })
    const { items } = await t.people.approvals(owner, a)
    assert.equal(items.find((item) => item.number === number(asked))?.runs.length, 1)
  })

  await suite.test('declined, withdrawn and forgotten questions buy nothing', async () => {
    const reserved = (await t.wallet())?.reserved
    const declined = await t.buy(program, ['fünf'])
    await t.people.decline(owner, a, number(declined))
    assert.equal((await t.confirm(program, declined.previewId)).state, 'declined')

    const withdrawn = await t.buy(program, ['sechs'])
    assert.equal(
      (await request({ action: 'withdraw', previewId: withdrawn.previewId })).state,
      'withdrawn',
    )
    await assert.rejects(decide(owner, number(withdrawn)), { code: 'conflict' })

    const forgotten = await t.buy(program, ['sieben'])
    await t.admin.query('UPDATE jobs.agent_offer SET open_until=asked_at+1 WHERE id=$1', [
      forgotten.previewId,
    ])
    assert.equal((await t.confirm(program, forgotten.previewId)).state, 'expired')
    await assert.rejects(decide(owner, number(forgotten)), { code: 'conflict' })
    assert.equal((await t.wallet())?.reserved, reserved)
  })

  await suite.test('fresh data although current data is there needs a person', async () => {
    await t.agree(program)
    const keywordIds = await t.add(['eins', 'zwei'])
    const current = await t.preview(program, { keywordIds })
    assert.partialDeepStrictEqual(current, { state: 'nothing_to_buy', reused: { count: 2 } })
    const fresh = await t.preview(program, { keywordIds, fresh: true })
    assert.partialDeepStrictEqual(fresh, { state: 'needs_approval', reason: 'fresh', maximumCents: 2 })
    // Where nothing is known yet, fresh asks for nothing special.
    const unknown = await t.preview(program, { keywordIds: await t.add(['neun']), fresh: true })
    assert.equal(unknown.state, 'ready')
  })

  await suite.test('without the right to buy a connection cannot even ask', async () => {
    const program: Program = await t.server.connect('api', { rights: { keywords: ['read', 'write'] } })
    const { status, body } = await t.send(program, '/keywords/data/preview', {
      keywordIds: await t.add(['zehn']),
    })
    assert.deepEqual([status, body.error], [403, 'forbidden'])
  })
})
