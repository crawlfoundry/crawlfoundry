// What a connection may still spend and which of its purchases wait, as it reads them itself.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ApprovalList } from '@crawlfoundry/contracts/agent/updates'
import type { z } from 'zod'
import { without, type Program } from '../agent.ts'
import { buying, hosted } from '../purchases.ts'

await test('a connection reads its own budget and its open purchases', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const [program, other] = [await t.server.connect('api'), await t.server.connect('api')]
  const read = async (who: Program, path: string) => {
    const { status, body, text } = await t.server.rest(who, 'GET', '/api/v1' + path)
    assert.equal(status, 200, text)
    return body.data as Record<string, unknown>
  }
  const budget = async (who: Program) => {
    const { budget } = await read(who, '/me')
    const spending = await read(who, `/organizations/${t.fixture.org}/spending`)
    assert.deepEqual(spending.budget, budget, 'both say the same')
    return budget as { periodLeftCents: number; totalLeftCents: number; paused: boolean } | null
  }
  const waiting = async (who: Program) =>
    (await read(who, `/organizations/${t.fixture.org}/approvals?waiting[]=purchase`)) as z.infer<
      typeof ApprovalList
    >
  assert.equal(await budget(program), null, 'nobody confirmed a budget')

  await t.agree(program, { perPurchaseCents: 2, perPeriodCents: 3, totalCents: 3 })
  assert.partialDeepStrictEqual(await budget(program), {
    periodLeftCents: 3,
    totalLeftCents: 3,
    paused: false,
  })
  const offers = []
  for (const words of [
    ['eins', 'zwei'],
    ['drei', 'vier'],
  ])
    offers.push(await t.preview(program, { keywordIds: await t.add(words) }))
  const states = []
  for (const { previewId } of offers) states.push((await t.confirm(program, previewId)).state)
  assert.deepEqual(states, ['accepted', 'waiting_approval'])
  assert.partialDeepStrictEqual(await budget(program), { periodLeftCents: 1, totalLeftCents: 1 })

  const { items } = await waiting(program)
  assert.equal(items.length, 1)
  assert.partialDeepStrictEqual(items[0], {
    ...{ id: offers[1]?.previewId, kind: 'purchase', mine: true, decides: false },
    amount: { cents: 2, currency: 'EUR' },
  })
  assert.match(items[0]?.link ?? '', /^https?:\/\/[^/]+\/o\/[^/]+\/w\/[^/]+\/approvals\/\d+$/)

  // Another connection of the same person knows neither.
  assert.deepEqual([await budget(other), (await waiting(other)).items], [null, []])
  await t.admin.query('UPDATE app.grant_mandate SET ended_at=starts_at+1 WHERE grant_id=$1', [
    program.connection.id,
  ])
  assert.equal(await budget(program), null, 'an ended budget allows nothing')
  const reader = await t.server.connect('api', { rights: without('purchases', 'buy') })
  assert.equal(await budget(reader), null)
})
