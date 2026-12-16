import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import {
  campaignBudget,
  type ScheduleRankings,
  RankCampaign,
  RankCampaigns,
  RankHistory,
} from '@crawlfoundry/contracts/rank-campaigns'
import { admitRankings, keywordOrderService } from '@crawlfoundry/core'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { local } from '../../tools/local.ts'
import { ok, featureClient } from '../features.ts'
import { expectProblem } from '../client.ts'
import { orderFixture, confirmation, exampleRates } from '../keyword-orders.ts'
import { rankings } from '../keyword-supplier.ts'

const path = 'keywords/campaigns'
const day = 86400000
const pricing = () => exampleRates({ validUntil: Date.now() + day * 95 })
const tracking = { kind: 'tracking', depth: 10, fresh: true } as const
function approve(q: KeywordQuote, maximumRuns = 2): ScheduleRankings {
  const offer = confirmation(q)
  return {
    action: 'schedule',
    title: 'Atelier',
    firstAt: Date.now() + day,
    confirmed: true,
    targets: q.items.map(({ id, version }) => ({ id, version })),
    cadence: 'weekly',
    offer,
    ...campaignBudget(offer, maximumRuns),
  }
}

await test('a manager reviews a bounded, single-market plan, separate from a one-off order', async () => {
  await using t = await orderFixture(pricing())
  const { site, add, offer, user, order } = t
  const targets = await add(['Atelier Köln', 'Atelier Bonn'])
  const q = await offer(targets, tracking)
  const consent = approve(q)
  const list = async () => RankCampaigns.parse(await ok(await user.call(path + '/page/1')))
  assert.deepEqual((await list()).items, [])
  for (const bad of [
    { totalCents: 0 },
    { maximumRuns: 4 },
    { targets: targets.slice(0, 1) },
    { offer: { ...consent.offer, maximumCents: q.maximumCents + 1 } },
  ])
    await expectProblem(await user.call(path, { ...consent, ...bad }), 409)
  await expectProblem(await user.call(path, { ...consent, confirmed: false }), 400)
  await expectProblem(await user.call(path, { ...consent, firstAt: Date.now() + day * 92 }), 400)
  await expectProblem(await user.call(path, approve(await offer(targets))), 409)
  const desktop = await add(['Atelier Köln'], 'desktop')
  await expectProblem(
    await user.call(path, approve(await offer([...targets, ...desktop], tracking))),
    409,
  )
  for (const role of ['reader', 'editor']) {
    const denied = await featureClient(site, role)
    await expectProblem(await denied.call(path + '/page/1'), 403)
    await expectProblem(await denied.call(path, consent), 403)
  }
  const otherSession = await featureClient(site, 'owner')
  await expectProblem(await otherSession.call(path, consent), 409)
  const create = async () => RankCampaign.parse(await ok(await user.call(path, consent)))
  const [first, duplicate] = await Promise.all([create(), create()])
  assert.deepEqual(duplicate, first)
  assert.equal(first.nextAt, consent.firstAt)
  assert.equal(first.admitted, 0)
  assert.equal(first.state, 'active')
  assert.equal(first.maximumCents, q.maximumCents)
  assert.deepEqual(
    first.keywords,
    targets.map(({ id }) => id),
  )
  assert.equal(first.market.device, 'mobile')
  assert.equal(first.latest, null)
  await expectProblem(await order(q), 409)
  await expectProblem(await user.call(path, { ...consent, title: 'Changed' }), 409)
  await expectProblem(await user.call(path, approve(await offer(targets, tracking))), 409)
  assert.equal((await list()).total, 1)
  assert.equal(await admitRankings(site.db, t.rates), false)
  const history = RankHistory.parse(await ok(await user.call(path + '/' + first.id + '/runs')))
  assert.deepEqual(history.phrases, ['Atelier Köln', 'Atelier Bonn'])
  assert.deepEqual(history.runs, [])
  await expectProblem(await user.call(path + '/' + first.id + '/runs', undefined, site.fixture.b), 404)
  const pause = { action: 'pause', id: first.id, version: first.version }
  await expectProblem(await user.call(path, pause, site.fixture.b), 409)
  const change = async (body: unknown) => RankCampaign.parse(await ok(await user.call(path, body)))
  const paused = await change(pause)
  assert.equal(paused.state, 'paused')
  assert.equal(paused.canResume, true)
  assert.deepEqual(paused.breakdown, q.breakdown)
  assert.deepEqual((await list()).items[0]?.breakdown, q.breakdown)
  assert.equal(paused.nextAt, null)
  assert.equal(paused.resumeAt, first.nextAt)
  await expectProblem(await user.call(path, pause), 409)
  const resume = {
    action: 'resume',
    id: first.id,
    version: paused.version,
    resumeAt: paused.resumeAt,
    offer: consent.offer,
    confirmed: true,
    ...campaignBudget(consent.offer, consent.maximumRuns),
  }
  await expectProblem(await user.call(path, { ...resume, ...campaignBudget(consent.offer, 5) }), 409)
  await expectProblem(await user.call(path, { ...resume, resumeAt: Date.now() + day * 3 }), 409)
  const resumed = await change(resume)
  assert.equal(resumed.nextAt, first.nextAt)
  const ended = await change({ action: 'end', id: first.id, version: resumed.version })
  assert.equal(ended.state, 'ended')
  assert.equal(ended.canResume, false)
  await expectProblem(await user.call(path, { ...resume, version: ended.version }), 409)
})

type OrderTest = Awaited<ReturnType<typeof orderFixture>>
async function schedule(t: OrderTest, count = 2) {
  const { a, owner } = t.site.fixture
  const service = keywordOrderService(t.site.db, t.rates)
  const target = await t.add(['Blumen'])
  const q = await service.quote(owner, a, { ...tracking, targets: target })
  const cmd = { ...approve(q, count), firstAt: null }
  const campaign = await service.campaigns.change(owner, a, cmd)
  const get = async () => RankCampaign.parse((await service.campaigns.list(owner, a, 1)).items[0])
  return { get, service, campaign, cmd, q }
}

await test('concurrent schedulers share one slot, worker and ledger, and missed dates are not backfilled', async () => {
  await using site = await local({ worker: false })
  await using t = await orderFixture(pricing(), site)
  const { db, rates } = t
  const { a, owner } = site.fixture
  const { get, service, campaign, q } = await schedule(t)
  const worker = await t.worker()
  const tick = () => admitRankings(site.db, rates)
  const initial = await Promise.all(Array.from({ length: 6 }, tick))
  assert.equal(initial.filter(Boolean).length, 1)
  const first = await get()
  assert.equal(first.nextAt, campaign.firstAt + 7 * day)
  assert.equal(first.admitted, 1)
  assert.equal(first.latest?.state, 'queued')
  assert.equal(first.latest?.maximumCents, q.maximumCents)
  async function run(c: RankCampaign, offset: number) {
    const order = c.latest
    assert.ok(order)
    const { id, workspaceId, organizationId } = order
    const payload = { v: 1 as const, id, workspaceId, organizationId }
    const supplier = { rates, ...rankings(offset) }
    assert.equal(await processKeywordOrder(worker, payload, supplier), 'waiting')
    if (c.state === 'active') {
      // The first task has been sent but has not yet been collected.
      await db.query('UPDATE jobs.rank_campaign SET next_at=first_at WHERE id=$1', [c.id])
      assert.equal(await tick(), false)
      assert.equal((await get()).state, 'active')
    }
    await db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [id])
    assert.equal(await processKeywordOrder(worker, payload, supplier), 'completed')
    assert.equal((await get()).latest?.chargedCents, q.maximumCents)
  }
  await run(first, -10000)
  const before = Date.now() - day * 15
  // Age the complete timeline, keeping the previous and upcoming slots in order.
  await db.query('UPDATE jobs.keyword_order SET scheduled_at=$1 WHERE campaign_id=$2', [
    before - 7 * day,
    first.id,
  ])
  await db.query('UPDATE jobs.rank_campaign SET first_at=$1,next_at=$2 WHERE id=$3', [
    before - 7 * day,
    before,
    first.id,
  ])
  assert.equal(await tick(), true)
  const skipped = await get()
  assert.equal(skipped.admitted, 1)
  assert.equal(skipped.nextAt, before + 21 * day)
  assert.equal(await tick(), false)
  const due = Date.now() - 100
  await db.query('UPDATE jobs.rank_campaign SET first_at=$1,next_at=$2 WHERE id=$3', [
    due - 21 * day,
    due - 14 * day,
    first.id,
  ])
  assert.equal(await tick(), true)
  const second = await get()
  assert.equal(second.state, 'complete')
  assert.equal(second.admitted, 2)
  assert.equal(second.nextAt, null)
  assert.notEqual(second.latest?.id, first.latest?.id)
  await run(second, 0)
  assert.equal(await tick(), false)
  const history = await service.campaigns.runs(owner, a, first.id)
  assert.equal(history.runs.length, 2)
  assert.equal(history.runs[0]?.scheduledAt, due)
  const orders = history.runs.map((r) => r.order.id)
  const matrix = await service.campaigns.matrix(owner, a, first.id, orders)
  assert.deepEqual(matrix.orders, orders)
  assert.equal(matrix.items.length, 1)
  const [newest, oldest] = matrix.items[0]?.points ?? []
  assert.ok(newest && oldest && newest.observedAt > oldest.observedAt)
  assert.equal(newest.organic, 3)
  await assert.rejects(service.campaigns.matrix(owner, a, first.id, [first.id]), { code: 'not_found' })
  const query = path + '/' + first.id + '/matrix'
  await expectProblem(await t.user.call(query, [...orders, ...orders]), 400)
  await expectProblem(await t.user.call(query, orders, site.fixture.b), 404)
  const editor = await featureClient(site, 'editor')
  await expectProblem(await editor.call(query, orders), 403)
  const count = await db.query(
    'SELECT count(*)::int AS n FROM data.keyword_reading WHERE workspace_id=$1',
    [a],
  )
  assert.deepEqual(count.rows, [{ n: 2 }])
  const wallet = await db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
    site.fixture.org,
  ])
  assert.deepEqual(wallet.rows, [{ reserved: 0, balance: 1000 - q.maximumCents * 2 }])
})

await test('calendar cadence recovers month end, including leap years, without replaying missed weeks', async () => {
  await using t = await orderFixture()
  for (const [first, now, expected, cadence = 'monthly'] of [
    ['2027-01-31', '2027-01-31', '2027-02-28'],
    ['2027-01-31', '2027-02-28', '2027-03-31'],
    ['2028-01-31', '2028-02-10', '2028-02-29'],
    ['2028-01-31', '2028-02-29', '2028-03-31'],
    ['2028-01-31', '2029-03-31', '2029-04-30'],
    ['2028-01-31', '2028-01-30', '2028-01-31'],
    ['2027-01-31', '2027-02-25', '2027-02-26', 'daily'],
    ['2027-01-31', '2027-02-25', '2027-02-28', 'weekly'],
  ] as const) {
    const stamp = (date: string) => Date.parse(date + 'T12:34:56.789Z')
    const result = await t.db.query('SELECT jobs.campaign_after($1,$2,$3) AS next', [
      stamp(first),
      cadence,
      stamp(now),
    ])
    assert.deepEqual(result.rows, [{ next: String(stamp(expected)) }])
  }
})

await test('revocation after queuing prevents dispatch, releases funds and keeps the slot spent', async () => {
  await using site = await local({ worker: false })
  await using t = await orderFixture(pricing(), site)
  const { a, owner, org } = site.fixture
  const { service, get, cmd } = await schedule(t)
  assert.ok(await admitRankings(site.db, t.rates))
  const first = await get()
  assert.ok(first.latest)
  const { id, workspaceId, organizationId } = first.latest
  const worker = await t.worker()
  const source = { rates: t.rates, ...rankings() }
  const paused = await service.campaigns.change(owner, a, {
    action: 'pause',
    version: first.version,
    id: first.id,
  })
  assert.ok(paused.resumeAt)
  const { offer, confirmed, totalCents, totalExternalUsd, maximumRuns } = cmd
  const resumed = await service.campaigns.change(owner, a, {
    action: 'resume',
    version: paused.version,
    id: paused.id,
    resumeAt: paused.resumeAt,
    offer,
    confirmed,
    totalCents,
    totalExternalUsd,
    maximumRuns,
  })
  assert.equal(resumed.nextAt, first.nextAt)
  const payload = { v: 1 as const, id, workspaceId, organizationId }
  assert.equal(await processKeywordOrder(worker, payload, source), 'blocked')
  assert.deepEqual(source.calls, [])
  const matrix = await service.campaigns.matrix(owner, a, first.id, [id])
  assert.deepEqual(matrix.items[0]?.points, [null])
  assert.equal((await get()).admitted, 1)
  assert.equal((await get()).latest?.chargedCents, 0)
  const wallet = await t.db.query(
    'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
    [org],
  )
  assert.deepEqual(wallet.rows, [{ balance: 1000, reserved: 0 }])
  await t.db.query('UPDATE data.keyword SET tracked=false WHERE workspace_id=$1', [a])
  await t.db.query('UPDATE data.keyword SET tracked=true WHERE workspace_id=$1', [a])
  const stopped = await get()
  assert.equal(stopped.state, 'blocked')
  assert.equal(stopped.reason, 'selection')
  assert.equal(stopped.canResume, false)
})

await test('wallet, rights and current rates are checked again at admission without a logged-in user', async () => {
  await using site = await local({ worker: false })
  await using t = await orderFixture(pricing(), site)
  const { a, owner, org } = site.fixture
  const { service, get } = await schedule(t)
  const due = () =>
    t.db.query(
      'UPDATE jobs.rank_campaign SET first_at=$1,next_at=$1 WHERE workspace_id=$2 AND state=$3',
      [Date.now() - day * 15, a, 'active'],
    )
  await t.db.query('UPDATE billing.wallet SET balance=0 WHERE organization_id=$1', [org])
  assert.ok(await admitRankings(site.db, t.rates))
  const unfunded = await get()
  assert.equal(unfunded.reason, 'budget')
  assert.equal(unfunded.latest, null)
  assert.equal(unfunded.admitted, 0)
  assert.equal(unfunded.canResume, true)
  assert.ok(unfunded.resumeAt)
  const { maximumRuns, id, version } = unfunded
  const offer = {
    id,
    confirmed: true as const,
    externalUsd: unfunded.externalUsd,
    maximumCents: unfunded.maximumCents,
    priceVersion: unfunded.priceVersion,
  }
  const resumed = await service.campaigns.change(owner, a, {
    id,
    version,
    action: 'resume',
    resumeAt: unfunded.resumeAt,
    offer,
    confirmed: true,
    ...campaignBudget(offer, maximumRuns),
  })
  assert.equal(resumed.state, 'active')
  assert.ok(resumed.nextAt && resumed.nextAt > Date.now())
  await t.db.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [org])
  await due()
  assert.ok(await admitRankings(site.db, { ...t.rates, priceVersion: 9 }))
  const expired = await get()
  assert.equal(expired.reason, 'rates')
  assert.equal(expired.canResume, false)
  assert.equal(expired.latest, null)
  await service.campaigns.change(owner, a, { id, version: expired.version, action: 'end' })
  const target = await t.add(['Sommer'])
  const terms = await service.quote(owner, a, { ...tracking, targets: target })
  const plan = await service.campaigns.change(owner, a, { ...approve(terms), firstAt: null })
  await t.db.query('UPDATE app.workspace SET access_revision=access_revision+1 WHERE id=$1', [a])
  assert.ok(await admitRankings(site.db, t.rates))
  const denied = await t.db.query('SELECT state,reason,admitted FROM jobs.rank_campaign WHERE id=$1', [
    plan.id,
  ])
  assert.deepEqual(denied.rows, [{ state: 'blocked', reason: 'permission', admitted: 0 }])
  assert.deepEqual((await t.db.query('SELECT entry FROM billing.keyword_journal')).rows, [])
})

await test('pausing after dispatch collects the receipt exactly once without ordering again', async () => {
  await using site = await local({ worker: false })
  await using t = await orderFixture(pricing(), site)
  const { a, owner, org } = site.fixture
  const { get, service, q, cmd } = await schedule(t)
  assert.ok(await admitRankings(site.db, t.rates))
  const current = await get()
  assert.ok(current.latest)
  const { id, workspaceId, organizationId } = current.latest
  const payload = { v: 1 as const, id, workspaceId, organizationId }
  const supplier = { rates: t.rates, ...rankings() }
  const worker = await t.worker()
  assert.equal(await processKeywordOrder(worker, payload, supplier), 'waiting')
  const paused = await service.campaigns.change(owner, a, {
    action: 'pause',
    id: current.id,
    version: current.version,
  })
  assert.equal(paused.state, 'paused')
  await t.db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [id])
  assert.equal(await processKeywordOrder(worker, payload, supplier), 'completed')
  await processKeywordOrder(worker, payload, supplier)
  assert.deepEqual(supplier.calls, ['POST', 'GET'])
  assert.deepEqual(
    (await t.db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [org]))
      .rows,
    [{ balance: 1000 - q.maximumCents, reserved: 0 }],
  )
  const expired = keywordOrderService(site.db, { ...t.rates, validUntil: Date.now() - 1 })
  const replay = await expired.campaigns.change(owner, a, cmd)
  assert.equal(replay.id, paused.id)
  assert.equal(replay.state, 'paused')
  assert.equal(replay.latest?.chargedCents, q.maximumCents)
  assert.equal(await admitRankings(site.db, t.rates), false)
})
