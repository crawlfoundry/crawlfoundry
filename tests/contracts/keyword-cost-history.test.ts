import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KeywordDelivery, KeywordOrders } from '@crawlfoundry/contracts/keyword-orders'
import { campaignBudget, RankCampaigns, RankHistory } from '@crawlfoundry/contracts/rank-campaigns'
import { admitRankings } from '@crawlfoundry/core'
import { processKeywordOrder, resumeKeywordOrders } from '@crawlfoundry/core/worker'
import { ok } from '../features.ts'
import { confirmation, exampleRates, orderFixture } from '../keyword-orders.ts'
import { metrics, rankings } from '../keyword-supplier.ts'

await test('direct keyword and scheduled ranking history separate estimates, receipts and missing evidence', async () => {
  await using t = await orderFixture(exampleRates({ channel: 'selfhost' }))
  const { site, user, rates, add, offer, order, db } = t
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
  const approved = confirmation(tracking)
  const path = 'keywords/campaigns'
  await ok(
    await user.call(path, {
      action: 'schedule',
      title: 'Checks',
      cadence: 'weekly',
      firstAt: null,
      confirmed: true,
      targets,
      offer: approved,
      ...campaignBudget(approved, 1),
    }),
  )
  assert.ok(await admitRankings(site.db, rates))
  const campaign = async () => RankCampaigns.parse(await ok(await user.call(path + '/page/1'))).items[0]
  const plan = await campaign()
  assert.ok(plan?.latest)
  assert.partialDeepStrictEqual(plan.latest, { externalUsd: '0.0119', actualUsd: null })
  const job = delivery(plan.latest.id)
  const source = { rates, ...rankings() }
  assert.equal(await processKeywordOrder(worker, job, source), 'waiting')
  await db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [job.id])
  assert.equal(await processKeywordOrder(worker, job, source), 'completed')
  const runs = RankHistory.parse(await ok(await user.call(path + '/' + plan.id + '/runs')))
  const receipt = runs.runs[0]?.order
  assert.partialDeepStrictEqual(receipt, { externalUsd: '0.0119', actualUsd: '0.01', chargedCents: 0 })
  assert.deepEqual((await campaign())?.latest, receipt)
  assert.deepEqual(await history(job.id), receipt)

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
