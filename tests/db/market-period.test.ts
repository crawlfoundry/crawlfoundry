import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { buyMarket, quoteMarket } from '@crawlfoundry/core'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { supplierScope } from '@crawlfoundry/core/market-supplier'
import { marketOrders, spendLimits } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

await test('market quotes, competing admissions and settlement carry open holds into the new month', async () => {
  await using t = await setup()
  const { owner, org, a, customerA } = t.fixture
  const db = t.admin
  await using resources = new AsyncDisposableStack()
  const worker = await t.worker()
  resources.defer(() => worker.close())
  // No supplier transport. Drive the real quote, request, hold and worker APIs.
  const config = productionSupplier.parse({
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true,
    provider: 'dataforseo',
    login: 'test@example.org',
    password: randomUUID(),
    validUntil: Date.now() + 3600000,
    priceVersion: 1,
    dailyBudgetCents: 500,
    eurPerUsd: '0.95',
    domainSnapshot: { rows: 100 },
  })
  const day = new Date().toISOString().slice(0, 10)
  const offer = (domain: string) =>
    quoteMarket(
      t.app,
      owner,
      a,
      {
        selection: MarketSelection.parse({
          domain,
          kind: 'domainSnapshot',
          from: day,
          to: day,
          page: 1,
          market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
        }),
        refresh: true,
      },
      config,
    )
  const accept = (q: MarketQuote, supplier = config) =>
    buyMarket(
      t.app,
      owner,
      a,
      {
        id: q.id,
        priceVersion: q.priceVersion,
        maximumCents: q.maximumCents,
        confirmed: true,
        externalUsd: q.pricing?.externalUsd,
      },
      supplier,
    )
  const prior = await offer('open.example')
  const cost = prior.maximumCents
  assert.ok(cost >= 2)
  const budget = (
    await db.query<{ id: string }>(
      `UPDATE billing.budget SET maximum=$2 WHERE kind='organization' AND subject=$1
       AND unit='cents' AND period='monthly' RETURNING id`,
      [org, 2 * cost],
    )
  ).rows[0]!.id
  const amounts = async () =>
    (
      await db.query<{ reserved: number; consumed: number; closes: number }>(
        `SELECT reserved,consumed,
           (SELECT count(*)::int FROM billing.period_close WHERE budget=$1) AS closes
         FROM billing.counter WHERE budget=$1 AND "window"='monthly'`,
        [budget],
      )
    ).rows[0]
  // A series can expose only coverage without a visible budget.
  const projected = await db.query(
    `SELECT jobs.market_available(j.workspace_id,j.organization_id,j.customer_id,j.actor,j.plan,$2)::int AS raw,
       billing.series_coverage(jsonb_populate_record(NULL::jobs.market_series,
         jsonb_build_object('workspace_id',j.workspace_id,'organization_id',j.organization_id,
           'customer_id',j.customer_id,'plan',j.plan)),$2)::int AS shown
     FROM jobs.market_order j WHERE j.id=$1`,
    [prior.id, Date.now()],
  )
  assert.deepEqual(projected.rows, [{ raw: 2 * cost, shown: cost }])
  await accept(prior)
  const claim = await marketOrders.claim(worker, prior.id, supplierScope(config))
  assert.ok(claim && (await marketOrders.authorizeDispatch(worker, prior.id, claim.generation)))
  await db.query(`UPDATE billing.counter SET consumed=$2 WHERE budget=$1 AND "window"='monthly'`, [
    budget,
    cost,
  ])
  await db.query(
    `UPDATE billing.period_state SET zone='Europe/Berlin',
       started_at=billing.month_start(billing.month_start($2,'Europe/Berlin')-1,'Europe/Berlin')
     WHERE budget=$1`,
    [budget, Date.now()],
  )
  const old = { reserved: cost, consumed: cost, closes: 0 }
  const left = await offer('left.example')
  const right = await offer('right.example')
  assert.deepEqual([left.availableCents, right.availableCents], [cost, cost])
  const standard = await db.query<{ amount: number }>(
    `SELECT jobs.market_available(workspace_id,organization_id,customer_id,actor,plan-'pricing',$2)::int AS amount
     FROM jobs.market_order WHERE id=$1`,
    [left.id, Date.now()],
  )
  assert.equal(standard.rows[0]?.amount, cost)
  assert.deepEqual(await amounts(), old)
  // An expired quote cannot be revived by waiting for new budget.
  const expired = await db.query(
    `SELECT billing.market_reserve(jsonb_populate_record(j,'{"expires_at":1}'),$2) AS accepted
      FROM jobs.market_order j WHERE j.id=$1`,
    [left.id, Date.now()],
  )
  assert.deepEqual(expired.rows, [{ accepted: false }])
  assert.deepEqual(await amounts(), old)
  const allowed = await db.query(`SELECT FROM pg_roles WHERE rolname IN ('cf_app','cf_worker','cf_auth')
    AND has_function_privilege(oid,'billing.market_remaining(uuid,uuid,uuid,text,bigint)','EXECUTE')`)
  assert.equal(allowed.rowCount, 0)
  await assert.rejects(accept(left, { ...config, priceVersion: 2 }), { code: 'conflict' })

  // Either a settlement or an admission can arrive first. Rehearse both
  // under the same rollback boundary, then race the actual requests.
  for (const [sql, id, expected] of [
    ['billing.market_settle(j,2,$2)', prior.id, { reserved: 0, consumed: 2, closes: 1 }],
    ['billing.market_reserve(j,$2)', left.id, { reserved: 2 * cost, consumed: 0, closes: 1 }],
  ] as const) {
    await db.query('BEGIN')
    try {
      await db.query('SELECT ' + sql + ' FROM jobs.market_order j WHERE j.id=$1', [id, Date.now()])
      assert.deepEqual(await amounts(), expected)
    } finally {
      await db.query('ROLLBACK')
    }
    assert.deepEqual(await amounts(), old)
  }
  const [results] = await Promise.all([
    Promise.allSettled([accept(left), accept(right)]),
    spendLimits.rollPeriods(worker),
  ])
  const accepted = results.findIndex((r) => r.status === 'fulfilled')
  assert.ok(accepted >= 0)
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const other = results[1 - accepted]
  assert.ok(other?.status === 'rejected')
  const failure: unknown = other.reason
  assert.ok(failure instanceof Error && 'code' in failure)
  assert.equal(failure.code, 'limit_reached')
  const winner = accepted === 0 ? left : right
  assert.equal((await accept(winner)).id, winner.id)
  assert.equal(await spendLimits.rollPeriods(worker), 0)
  assert.deepEqual(await amounts(), { reserved: 2 * cost, consumed: 0, closes: 1 })
  assert.deepEqual(
    (await db.query('SELECT consumed::int FROM billing.period_close WHERE budget=$1', [budget])).rows,
    [{ consumed: cost }],
  )
  assert.equal(
    (
      await db.query("SELECT FROM pgboss.job WHERE name='market-data-v1' AND id=ANY($1::uuid[])", [
        [left.id, right.id],
      ])
    ).rowCount,
    1,
  )
  const proof = { taskId: randomUUID(), externalUsd: '0.018', chargedCents: 2 }
  assert.equal(await marketOrders.finish(worker, prior.id, claim.generation, 'failed', proof), true)
  assert.deepEqual(await amounts(), { reserved: cost, consumed: 2, closes: 1 })
})
