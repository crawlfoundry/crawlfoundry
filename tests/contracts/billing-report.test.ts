import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { BillingReport } from '@crawlfoundry/contracts/billing-report'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { campaignBudget, RankCampaigns } from '@crawlfoundry/contracts/rank-campaigns'
import { admitRankings } from '@crawlfoundry/core'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { readFunds } from '@crawlfoundry/database'
import { login, expectProblem } from '../client.ts'
import { metrics } from '../keyword-supplier.ts'
import { confirmation, exampleRates, orderFixture } from '../keyword-orders.ts'
import { ok } from '../features.ts'

await test('direct cost cap, simulated supplier evidence and customer export need no prepaid wallet', async () => {
  await using t = await orderFixture(
    exampleRates({ channel: 'selfhost', metricsBase: '0.005', metricsEach: '0.005' }),
  )
  const { site, db, rates, add, offer, order } = t
  const { owner, customerA, org, foreignOrg } = site.fixture
  await db.query("UPDATE app.customer SET name='Alpha' WHERE id=$1", [customerA])
  const { rows } = await db.query<{ matched: boolean; balance: number }>(
    `SELECT balance,(billing.reconciliation(organization_id,$2)->>'matched')::boolean AS matched
       FROM billing.wallet WHERE organization_id=$1`,
    [org, Date.now()],
  )
  assert.deepEqual(rows, [{ balance: 0, matched: true }])
  const cookie = await login(site, 'owner')
  const root = site.origin + '/api/v1/'
  const data = Dashboard.parse(await ok(await fetch(root + 'dashboard', { headers: { cookie } })))
  const o = data.directory?.organizations.find((row) => row.organizationId === org)
  assert.ok(o)
  const call = (path: string, body: unknown, team = org, stamp = o.accessRevision) =>
    fetch(root + 'organizations/' + team + '/' + path, {
      method: 'POST',
      headers: {
        cookie,
        origin: site.origin,
        'Content-Type': 'application/json',
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access': stamp,
      },
      body: JSON.stringify(body),
    })
  const limit = (maximumCents: number) =>
    call('change', { revision: o.revision, change: { action: 'dailyLimit', maximumCents } })
  await expectProblem(await limit(-1), 400)
  await expectProblem(await limit(0.1), 400)
  await expectProblem(await limit(2147483648), 400)
  await ok(await limit(3))
  const month = new Date().toISOString().slice(0, 7)
  const request = { customerId: customerA, month, markupBps: 5000 }
  const report = async () => {
    const response = await call('billing-report', request)
    assert.match(response.headers.get('cache-control') ?? '', /no-store/)
    return BillingReport.parse(await ok(response))
  }
  await expectProblem(await call('billing-report', request, foreignOrg), 404)
  await expectProblem(await call('billing-report', request, org, 'f'.repeat(64)), 403)
  for (const invalid of [
    { month: '2026-13' },
    { month: '9999-12' },
    { markupBps: -1 },
    { markupBps: 0.1 },
    { customerId: 'oops' },
    { organizationId: org },
  ])
    await expectProblem(await call('billing-report', { ...request, ...invalid }), 400)
  const first = await offer(await add(['Rosen']))
  const second = await offer(await add(['Tulpen', 'Lilien']))
  const third = await offer(await add(['Garten']))
  assert.equal(first.maximumCents, 0)
  assert.equal((await order(first)).status, 202)
  assert.equal((await order(second)).status, 202)
  await expectProblem(await order(third), 429)
  const funds = () => site.db.read(owner, (tx) => readFunds(tx, org))
  assert.equal((await funds()).limits[0]?.reserved, 3)
  assert.equal((await report()).lines.length, 0)
  const worker = await t.worker()
  const run = (offer: typeof first, omit?: number) =>
    processKeywordOrder(
      worker,
      KeywordDelivery.parse({ id: offer.id, workspaceId: offer.workspaceId, organizationId: org, v: 1 }),
      {
        rates,
        simulate: (request) =>
          Promise.resolve(metrics(request, { cost: 0.006, ...(omit === undefined ? {} : { omit }) })),
      },
    )
  assert.equal(await run(first), 'completed')
  assert.equal(await run(second, 1), 'partial')
  assert.equal((await funds()).limits[0]?.reserved, 0)
  assert.equal((await funds()).limits[0]?.consumed, 2)
  assert.equal((await funds()).wallet, null)
  const statement = await report()
  assert.equal(statement.baseCents, 1)
  assert.equal(statement.totalCents, 1)
  assert.deepEqual(
    statement.lines.map((r) => [r.basis, r.costEur]),
    [
      ['direct', '0.006'],
      ['unpriced', null],
    ],
  )
  assert.doesNotMatch(
    JSON.stringify(statement),
    /Rosen|Tulpen|taskId|costUsd|accountId|receipt|supplier|example/,
  )
  assert.equal((await order(third)).status, 202)
  assert.equal(await run(third), 'completed')
  assert.equal((await report()).totalCents, 2)
  assert.equal((await funds()).wallet, null)
  assert.equal((await funds()).usage.chargedCents, 0)
  assert.equal((await funds()).limits[0]?.consumed, 3)
  // A scheduled slot also has to fit the same direct purchasing allowance.
  const targets = await add(['Rankings'])
  const quote = await offer(targets, { kind: 'tracking', depth: 10, fresh: true })
  const approved = confirmation(quote)
  await ok(
    await t.user.call('keywords/campaigns', {
      action: 'schedule',
      title: 'Daily allowance',
      firstAt: null,
      confirmed: true,
      targets,
      cadence: 'weekly',
      offer: approved,
      ...campaignBudget(approved, 1),
    }),
  )
  await admitRankings(site.db, rates)
  const campaign = RankCampaigns.parse(await ok(await t.user.call('keywords/campaigns/page/1'))).items[0]
  assert.equal(campaign?.reason, 'budget')
  assert.equal(campaign?.admitted, 0)
  assert.equal(campaign?.latest, null)
  assert.equal((await funds()).limits[0]?.consumed, 3)
  await db.query('UPDATE app.membership SET active=false WHERE user_id=$1 AND organization_id=$2', [
    owner.subject,
    org,
  ])
  const revoked = await call('billing-report', request)
  assert.ok([403, 404].includes(revoked.status))
})
