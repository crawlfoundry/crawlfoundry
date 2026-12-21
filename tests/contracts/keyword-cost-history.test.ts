import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KeywordDelivery, KeywordOrders } from '@crawlfoundry/contracts/keyword-orders'
import { processKeywordOrder, resumeKeywordOrders } from '@crawlfoundry/core/worker'
import { ok } from '../features.ts'
import { exampleRates, orderFixture } from '../keyword-orders.ts'
import { metrics, rankings } from '../keyword-supplier.ts'

await test('direct keyword and scheduled ranking history separate estimates, receipts and missing evidence', async () => {
  await using t = await orderFixture(exampleRates({ channel: 'selfhost' }))
  const { site, user, rates, add, offer, order, db, schedule, runSchedule } = t
  const worker = await t.worker()
  const history = async (id: string) => {
    const data = KeywordOrders.parse(await ok(await user.call('keywords/orders')))
    return data.orders.find((row) => row.id === id)
  }
  const delivery = (id: string) =>
    KeywordDelivery.parse({ v: 1, id, workspaceId: site.fixture.a, organizationId: site.fixture.org })

  const quote = await offer(await add(['Blumen']))
  assert.equal((await order(quote)).status, 202)
  assert.partialDeepStrictEqual(await history(quote.id), { externalUsd: '0.015', actualUsd: null })
  await processKeywordOrder(worker, delivery(quote.id), {
    rates,
    simulate: (request) => Promise.resolve(metrics(request, { cost: 0.006 })),
  })
  const settled = await history(quote.id)
  assert.partialDeepStrictEqual(settled, {
    state: 'completed',
    externalUsd: '0.015',
    actualUsd: '0.006',
    chargedCents: 0,
  })
  assert.doesNotMatch(JSON.stringify(settled), /taskId|accountId|ticket|raw-secret|receipt|costUsd/)

  const targets = await add(['Ranking'])
  const tracking = await offer(targets, { kind: 'tracking', depth: 10, fresh: true })
  // A direct order costs the wallet zero. At parity the supplier's USD 0.0119 needs a 2 cent cap.
  assert.partialDeepStrictEqual(tracking, { maximumCents: 0, externalUsd: '0.0119' })
  const ids = targets.map((target) => target.id)
  const limited = await schedule(ids, 1)
  assert.equal(limited.estimatedRunCents, 2)
  assert.partialDeepStrictEqual(await runSchedule(limited.id), {
    status: 'blocked_budget',
    reason: 'run_cap_exceeded',
    keywordOrderId: null,
  })
  const planned = await schedule(ids, limited.estimatedRunCents)
  const slot = await runSchedule(planned.id)
  assert.equal(slot.status, 'started')
  assert.ok(slot.keywordOrderId)
  assert.partialDeepStrictEqual(await history(slot.keywordOrderId), {
    externalUsd: '0.0119',
    actualUsd: null,
  })
  const job = delivery(slot.keywordOrderId)
  const source = { rates, ...rankings() }
  assert.equal(await processKeywordOrder(worker, job, source), 'waiting')
  await db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [job.id])
  assert.equal(await processKeywordOrder(worker, job, source), 'completed')
  assert.partialDeepStrictEqual(await history(job.id), {
    externalUsd: '0.0119',
    actualUsd: '0.01',
    chargedCents: 0,
  })

  const lost = await offer(await add(['Nelken']))
  assert.equal((await order(lost)).status, 202)
  await processKeywordOrder(worker, delivery(lost.id), {
    rates,
    simulate: () => Promise.reject(new Error('Lost receipt')),
  })
  await db.query('UPDATE jobs.keyword_order SET sent_at=1,lease_until=1,next_check_at=1 WHERE id=$1', [
    lost.id,
  ])
  await resumeKeywordOrders(worker)
  assert.partialDeepStrictEqual(await history(lost.id), { state: 'unresolved', actualUsd: null })
})
