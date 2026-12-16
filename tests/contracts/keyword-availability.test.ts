import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { admitRankings, keywordOrderService } from '@crawlfoundry/core'
import { KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { RankCampaign, RankCampaigns, campaignBudget } from '@crawlfoundry/contracts/rank-campaigns'
import { confirmation, exampleRates, orderFixture } from '../keyword-orders.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'

await test('keyword previews respect billing permissions, hold no funds and recheck shared limits', async () => {
  await using t = await orderFixture()
  const { db, site, add, offer, order } = t
  const { org, editor } = site.fixture
  await db.query(
    "INSERT INTO billing.budget VALUES(gen_random_uuid(),'organization',$1,'jobs','parallel',1)",
    [org],
  )
  const a = await add(['Apfel'])
  const b = await add(['Birne'])
  const first = await offer(a)
  const second = await offer(b)
  assert.equal(first.availability?.availableCents, 1000)
  assert.equal(second.availability?.reason, null)
  await db.query(
    "UPDATE app.membership SET level='manage',billing=false WHERE organization_id=$1 AND user_id=$2",
    [org, editor.subject],
  )
  const manager = await featureClient(site, 'editor')
  const request = { targets: b, kind: 'metrics', depth: null, fresh: false }
  const restricted = KeywordQuote.parse(await ok(await manager.call('keywords/quotes', request)))
  assert.equal(restricted.availability?.availableCents, null)
  assert.equal(restricted.availability?.giftCents, null)
  assert.equal(restricted.availability?.reason, null)
  await expectProblem(await manager.call('keywords/quotes', request, site.fixture.b), 404)
  assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, 0)
  assert.equal((await db.query('SELECT FROM billing.counter')).rowCount, 0)
  assert.equal((await order(first)).status, 202)
  assert.equal((await offer(b)).availability?.reason, 'limit')
  await expectProblem(await order(second), 429)
  assert.equal((await db.query('SELECT FROM billing.keyword_journal')).rowCount, 1)
})

await test('own-account requests check local daily costs and rolling exposure even at zero platform price', async () => {
  await using t = await orderFixture(exampleRates({ channel: 'selfhost', riskLimitCents: 2 }))
  const { org } = t.site.fixture
  const first = await t.offer(await t.add(['Hecken']))
  const other = await t.add(['Bäume'])
  assert.equal(first.maximumCents, 0)
  assert.equal(first.availability?.reason, null)
  await t.db.query(
    "INSERT INTO billing.budget VALUES(gen_random_uuid(),'organization',$1,'cents','daily',1)",
    [org],
  )
  const limited = await t.offer(other)
  assert.equal(limited.availability?.availableCents, 1)
  assert.equal(limited.availability?.reason, 'limit')
  await expectProblem(await t.order(limited), 429)
  await t.db.query("UPDATE billing.budget SET maximum=20 WHERE subject=$1 AND unit='cents'", [org])
  assert.equal((await t.order(first)).status, 202)
  const busy = await t.offer(other)
  assert.equal(busy.availability?.availableCents, 18)
  assert.equal(busy.availability?.reason, 'capacity')
  await expectProblem(await t.order(busy), 429)
})

await test('a paused campaign shows current coverage for one check independently of its lifetime cap', async () => {
  const day = 86400000
  await using t = await orderFixture(exampleRates({ validUntil: Date.now() + 40 * day }))
  const targets = await t.add(['Blüte'])
  const q = await t.offer(targets, { kind: 'tracking', depth: 100, fresh: true })
  const path = 'keywords/campaigns'
  const offer = confirmation(q)
  const plan = RankCampaign.parse(
    await ok(
      await t.user.call(path, {
        action: 'schedule',
        title: 'Blumen',
        cadence: 'daily',
        firstAt: Date.now() + day,
        targets,
        offer,
        ...campaignBudget(offer, 30),
        confirmed: true,
      }),
    ),
  )
  const paused = RankCampaign.parse(
    await ok(await t.user.call(path, { action: 'pause', id: plan.id, version: plan.version })),
  )
  assert.equal(paused.availability?.reason, null)
  const current = async () => RankCampaigns.parse(await ok(await t.user.call(path + '/page/1'))).items[0]
  await t.db.query(
    "INSERT INTO billing.budget VALUES(gen_random_uuid(),'organization',$1,'cents','daily',15)",
    [t.site.fixture.org],
  )
  assert.equal((await current())?.availability?.availableCents, 15)
  assert.equal((await current())?.availability?.reason, null)
  await t.db.query("UPDATE billing.budget SET maximum=14 WHERE subject=$1 AND unit='cents'", [
    t.site.fixture.org,
  ])
  assert.equal((await current())?.availability?.reason, 'limit')
  assert.equal((await t.db.query('SELECT FROM billing.keyword_journal')).rowCount, 0)
})

await test('direct allowance spans both order types, survives a new epoch and isolates the workspace', async () => {
  await using t = await orderFixture(exampleRates({ channel: 'selfhost' }))
  const { db, site } = t
  const { owner, org, a, b, customerA } = site.fixture
  const direct = { organizationId: org, workspaceId: a, customerId: customerA, grantId: randomUUID() }
  const rates = exampleRates({ channel: 'selfhost', simulated: false, direct, riskLimitCents: 20 })
  const service = keywordOrderService(site.db, rates)
  const targets = await t.add(['Blatt'])
  const quote = async () =>
    KeywordQuote.parse(
      await service.quote(owner, a, {
        targets,
        kind: 'metrics',
        fresh: false,
        depth: null,
      }),
    )
  const q = await quote()
  assert.equal(q.availability?.availableCents, 20)
  const tariff = { simulated: false, channel: 'selfhost' }
  const allowed = async (binding: typeof direct) =>
    (
      await db.query<{ ok: boolean }>('SELECT jobs.keyword_direct_allowed($1,$2,$3,$4) AS ok', [
        a,
        org,
        customerA,
        { quote: tariff, rates: { ...tariff, direct: binding } },
      ])
    ).rows[0]?.ok
  assert.equal(await allowed(direct), true)
  assert.equal(await allowed({ ...direct, workspaceId: b }), false)
  assert.equal(await allowed({ ...direct, customerId: randomUUID() }), false)

  // An older, still open market commitment races with an already priced keyword.
  // Keep the worker disabled. No supplier credential or transport is involved.
  const id = randomUUID()
  const day = 86400000
  const now = Date.now()
  const market = { pricing: { externalUsd: '0.19' }, dailyBudgetCents: 20, simulated: false }
  await db.query('BEGIN')
  await db.query('SELECT billing.lock_parents($1,$2,$3,$4)', [a, org, customerA, owner.subject])
  const admission = service.admit(owner, a, randomUUID(), confirmation(q))
  const denied = assert.rejects(admission, { code: 'limit_reached' })
  await db.query(
    `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,
    session_hash,access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,
    created_at,expires_at,accepted_at)
    SELECT $1,workspace_id,organization_id,customer_id,gen_random_uuid(),actor,session_hash,access_stamp,
      modules_stamp,scope_key,scope_key,$2,'domainSnapshot','queued',19,1,$3,expires_at,$3
    FROM jobs.keyword_order WHERE id=$4`,
    [id, market, now - day, q.id],
  )
  await db.query('COMMIT')
  await denied
  assert.equal((await quote()).availability?.reason, 'limit')
  const remaining = async (workspace: string, time: number) =>
    Number(
      (
        await db.query<{ amount: string }>('SELECT jobs.market_available($1,$2,$3,$4,$5,$6) AS amount', [
          workspace,
          org,
          customerA,
          owner.subject,
          market,
          time,
        ])
      ).rows[0]?.amount,
    )
  assert.equal(await remaining(a, now), 1)
  assert.equal(await remaining(b, now), 20)
  await db.query("UPDATE jobs.market_order SET state='unresolved',settled_at=$1,charged=0 WHERE id=$2", [
    now,
    id,
  ])
  assert.equal(await remaining(a, now), 1)
  await db.query("UPDATE jobs.market_order SET state='failed',receipt=$1 WHERE id=$2", [
    { chargedCents: 7 },
    id,
  ])
  assert.equal(await remaining(a, now - day), 13)
  assert.equal(await remaining(a, now), 20)
  const next = await quote()
  await service.admit(owner, a, randomUUID(), confirmation(next))
  assert.equal(await remaining(a, Date.now()), 18)

  const schedule = async (term: string, firstAt: number | null) => {
    const targets = await t.add([term])
    const offer = confirmation(
      await service.quote(owner, a, {
        targets,
        kind: 'tracking',
        depth: 10,
        fresh: true,
      }),
    )
    const approval = { offer, ...campaignBudget(offer, 2), confirmed: true as const }
    const plan = await service.campaigns.change(owner, a, {
      action: 'schedule',
      title: term,
      cadence: 'daily',
      firstAt,
      targets,
      ...approval,
    })
    return { plan, approval }
  }
  const { plan, approval } = await schedule('Knospe', Date.now() + 600000)
  const paused = await service.campaigns.change(owner, a, {
    action: 'pause',
    id: plan.id,
    version: plan.version,
  })
  assert.ok(paused.resumeAt)
  const resume = {
    action: 'resume' as const,
    id: plan.id,
    version: paused.version,
    resumeAt: paused.resumeAt,
    ...approval,
  }
  const changed = keywordOrderService(site.db, {
    ...rates,
    direct: { ...direct, grantId: randomUUID() },
  })
  await assert.rejects(changed.campaigns.change(owner, a, resume), { code: 'conflict' })
  assert.equal((await service.campaigns.change(owner, a, resume)).state, 'active')
  await schedule('Stängel', null)
  assert.equal(await admitRankings(site.db, { ...rates, direct: { ...direct, workspaceId: b } }), false)
  assert.equal(await admitRankings(site.db, rates), true)
  assert.equal(await remaining(a, Date.now()), 16)
})
