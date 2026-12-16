import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { KeywordOrder, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import {
  campaignBudget,
  type EditCampaign,
  RankCampaign,
  type ScheduleRankings,
} from '@crawlfoundry/contracts/rank-campaigns'
import { admitRankings, keywordOrderService } from '@crawlfoundry/core'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { editTotals } from '../../apps/web/src/rank-campaign-data.ts'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient } from '../features.ts'
import { confirmation, exampleRates, orderFixture } from '../keyword-orders.ts'
import { rankings } from '../keyword-supplier.ts'

const path = 'keywords/campaigns'
const day = 86400000
const tracking = { kind: 'tracking', depth: 10, fresh: true } as const

function edit(c: RankCampaign, q: KeywordQuote, confirmed: boolean): EditCampaign {
  const { id, priceVersion, maximumCents, externalUsd } = q
  return {
    action: 'edit',
    id: c.id,
    version: c.version,
    targets: q.items.map((item) => ({ id: item.id, version: item.version })),
    offer: { id, priceVersion, maximumCents, externalUsd },
    confirmed,
    ...campaignBudget(q, c.maximumRuns - c.admitted),
  }
}

await test('a running schedule changes keywords from its next open check and keeps the history', async () => {
  const rates = exampleRates({ validUntil: Date.now() + day * 95 })
  await using site = await local({ worker: false, providers: { keywordRates: rates } })
  await using t = await orderFixture(rates, site)
  const { a, b, owner } = site.fixture
  const service = keywordOrderService(site.db, t.rates)
  const worker = await t.worker()
  const [rosen, tulpen] = await t.add(['Rosen', 'Tulpen'])
  assert.ok(rosen && tulpen)
  const first = await service.quote(owner, a, { ...tracking, targets: [rosen] })
  const offer = confirmation(first)
  const schedule: ScheduleRankings = {
    action: 'schedule',
    title: 'Garten',
    firstAt: null,
    confirmed: true,
    targets: [rosen],
    cadence: 'weekly',
    offer,
    ...campaignBudget(offer, 3),
  }
  const plan = await service.campaigns.change(owner, a, schedule)
  assert.equal(plan.canEdit, true)
  const get = async () => RankCampaign.parse((await service.campaigns.list(owner, a, 1)).items[0])
  const change = (body: EditCampaign) => service.campaigns.change(owner, a, body)
  // Readings use whole seconds. Distinct offsets keep both checks apart.
  async function complete(order: KeywordOrder | null, offset: number) {
    assert.ok(order)
    const { id, workspaceId, organizationId } = order
    const payload = { v: 1 as const, id, workspaceId, organizationId }
    const supplier = { rates: t.rates, ...rankings(offset) }
    let state = await processKeywordOrder(worker, payload, supplier)
    for (let attempt = 0; attempt < 4 && state === 'waiting'; attempt++) {
      await t.db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [id])
      state = await processKeywordOrder(worker, payload, supplier)
    }
    assert.equal(state, 'completed')
  }
  const due = async () => {
    const at = Date.now() - 100
    await t.db.query('UPDATE jobs.rank_campaign SET first_at=$1,next_at=$1 WHERE id=$2', [
      at - 7 * day,
      plan.id,
    ])
  }
  const versions = async () => {
    const history = await service.campaigns.runs(owner, a, plan.id)
    return new Map(history.keywords.map((id, i) => [id, history.versions[i] ?? 0]))
  }

  // An admitted check keeps its selection. The edit waits until it settles.
  assert.ok(await admitRankings(site.db, t.rates))
  const running = await get()
  assert.equal(running.admitted, 1)
  assert.equal(running.canEdit, false)
  const early = await service.quote(owner, a, { ...tracking, targets: [rosen, tulpen] })
  await assert.rejects(change(edit(running, early, true)), { code: 'conflict' })
  await complete(running.latest, -10000)

  // Adding raises the price per check and requires consent for the rest.
  const settled = await get()
  assert.equal(settled.canEdit, true)
  const current = await versions()
  const wider = await service.quote(owner, a, {
    ...tracking,
    targets: [{ id: rosen.id, version: current.get(rosen.id) ?? 0 }, tulpen],
  })
  assert.ok(wider.maximumCents > settled.maximumCents)
  const history = await service.campaigns.runs(owner, a, plan.id)
  const totals = editTotals(settled, wider, history.runs)
  assert.deepEqual(totals.extra, {
    negative: false,
    value: String(wider.maximumCents - settled.maximumCents),
  })
  assert.equal(totals.overall, String(first.maximumCents + wider.maximumCents * 2))
  await assert.rejects(change(edit(settled, wider, false)), { code: 'conflict' })
  await assert.rejects(change({ ...edit(settled, wider, true), ...campaignBudget(wider, 3) }), {
    code: 'conflict',
  })
  const consent = edit(settled, wider, true)
  await expectProblem(await t.user.call(path, consent, b), 409)
  for (const role of ['reader', 'editor']) {
    const denied = await featureClient(site, role)
    await expectProblem(await denied.call(path, consent), 403)
  }
  const added = await change(consent)
  assert.deepEqual(added.keywords, [rosen.id, tulpen.id])
  assert.equal(added.maximumCents, wider.maximumCents)
  assert.equal(added.admitted, 1)
  assert.equal(added.nextAt, settled.nextAt)
  assert.equal(added.state, 'active')
  await assert.rejects(change(consent), { code: 'conflict' })

  // The next open check buys the new selection once.
  await due()
  assert.ok(await admitRankings(site.db, t.rates))
  assert.equal(await admitRankings(site.db, t.rates), false)
  const second = await get()
  assert.equal(second.admitted, 2)
  assert.equal(second.latest?.requested, 2)
  assert.equal(second.latest?.maximumCents, wider.maximumCents)
  await complete(second.latest, 0)
  const slots = await t.db.query(
    'SELECT count(*)::int AS n,count(DISTINCT scheduled_at)::int AS slots FROM jobs.keyword_order WHERE campaign_id=$1',
    [plan.id],
  )
  assert.deepEqual(slots.rows, [{ n: 2, slots: 2 }])

  // Removing lowers the maximum without consent. Measured values stay readable.
  const before = await get()
  const latest = await versions()
  const narrow = await service.quote(owner, a, {
    ...tracking,
    targets: [{ id: tulpen.id, version: latest.get(tulpen.id) ?? 0 }],
  })
  assert.ok(narrow.maximumCents < before.maximumCents)
  const removed = await change(edit(before, narrow, false))
  assert.deepEqual(removed.keywords, [tulpen.id])
  assert.equal(removed.maximumCents, narrow.maximumCents)
  const kept = await service.campaigns.runs(owner, a, plan.id)
  assert.deepEqual(kept.keywords, [tulpen.id, rosen.id])
  assert.deepEqual(kept.phrases, ['Tulpen', 'Rosen'])
  assert.equal(kept.runs.length, 2)
  const orders = kept.runs.map((run) => run.order.id)
  const matrix = await service.campaigns.matrix(owner, a, plan.id, orders)
  const rows = new Map(matrix.items.map((item) => [item.row.id, item.points]))
  assert.equal(rows.get(rosen.id)?.filter(Boolean).length, 2)
  assert.deepEqual(
    rows.get(tulpen.id)?.map((point) => !!point),
    [true, false],
  )
  // A removed keyword no longer affects the schedule.
  await t.db.query('UPDATE data.keyword SET tracked=false WHERE id=$1', [rosen.id])
  assert.equal((await get()).state, 'active')
  await expectProblem(await t.user.call(path + '/' + plan.id + '/runs', undefined, b), 404)
})

await test('removing an invalid keyword pauses a blocked schedule for renewed approval', async () => {
  await using t = await orderFixture(exampleRates({ validUntil: Date.now() + day * 95 }))
  const { a, owner } = t.site.fixture
  const service = keywordOrderService(t.site.db, t.rates)
  const [rosen, nelken] = await t.add(['Rosen', 'Nelken'])
  assert.ok(rosen && nelken)
  const q = await service.quote(owner, a, { ...tracking, targets: [rosen, nelken] })
  const offer = confirmation(q)
  const plan = await service.campaigns.change(owner, a, {
    action: 'schedule',
    title: 'Beet',
    firstAt: Date.now() + day,
    confirmed: true,
    targets: [rosen, nelken],
    cadence: 'daily',
    offer,
    ...campaignBudget(offer, 2),
  })
  await t.db.query('UPDATE data.keyword SET tracked=false WHERE id=$1', [nelken.id])
  const blocked = RankCampaign.parse((await service.campaigns.list(owner, a, 1)).items[0])
  assert.equal(blocked.reason, 'selection')
  assert.equal(blocked.canEdit, true)
  const narrow = await service.quote(owner, a, { ...tracking, targets: [rosen] })
  const fixed = await service.campaigns.change(owner, a, edit(blocked, narrow, false))
  assert.equal(fixed.id, plan.id)
  assert.equal(fixed.state, 'paused')
  assert.equal(fixed.reason, null)
  assert.equal(fixed.canResume, true)
  assert.deepEqual(fixed.keywords, [rosen.id])
})
