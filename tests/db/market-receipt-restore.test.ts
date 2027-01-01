import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { buyMarket, dashboard, marketOffers, ordersPage, policy, quoteMarket } from '@crawlfoundry/core'
import { marketEntry } from '@crawlfoundry/core/market-library'
import { supplierScope } from '@crawlfoundry/core/market-supplier'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { marketOrders, openDatabase, organizations } from '@crawlfoundry/database'
import { restore, type Connections } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { snapshotSelection } from '../contracts/market-snapshot.ts'

async function connect(resources: AsyncDisposableStack, urls: Connections, epoch: string) {
  const admin = new Client({ connectionString: urls.migrate })
  await admin.connect()
  resources.defer(() => admin.end())
  const app = await openDatabase({ url: urls.app, role: 'app', epoch, policy })
  resources.defer(() => app.close())
  const worker = await openDatabase({ url: urls.worker, role: 'worker', epoch, policy })
  resources.defer(() => worker.close())
  return { admin, app, worker }
}

await test('market receipt recovery after restoring a pending invoice', async (suite) => {
  await using pg = await sharedPostgres()
  const source = await testDatabase(pg)
  const { owner, editor, reader, org, a, b, customerA, customerB } = await seed(
    source.urls.migrate,
    source.epoch,
  )
  const grant = {
    organizationId: org,
    workspaceId: a,
    customerId: customerA,
    grantId: randomUUID(),
    keepCopy: true as const,
  }
  const config = productionSupplier.parse({
    ...grant,
    provider: 'dataforseo',
    login: 'test@example.org',
    password: randomUUID(),
    validUntil: Date.now() + 3600000,
    priceVersion: 4,
    dailyBudgetCents: 50,
    eurPerUsd: '0.95',
    domainSnapshot: { rows: 100 },
  })
  const scope = supplierScope(config)
  const day = new Date().toISOString().slice(0, 10)
  const selection = snapshotSelection(day)
  const request = { selection, refresh: true }
  await using before = new AsyncDisposableStack()
  const db = await connect(before, source.urls, source.epoch)
  await db.admin.query('UPDATE app.customer SET name=id::text WHERE organization_id=$1', [org])
  await db.admin.query(
    "INSERT INTO billing.budget VALUES(gen_random_uuid(),'workspace',$1,'cents','daily',50)",
    [a],
  )
  const quote = await quoteMarket(db.app, owner, a, request, config)
  assert.equal(quote.payer, 'supplier')
  const { id, priceVersion, maximumCents } = quote
  assert.equal(maximumCents, 3)
  const accepted = await buyMarket(
    db.app,
    owner,
    a,
    { id, priceVersion, maximumCents, confirmed: true, externalUsd: quote.pricing?.externalUsd },
    config,
  )
  assert.equal(accepted.payer, 'supplier')
  const beforeCheck = await marketOrders.claim(db.worker, id, scope)
  assert.ok(beforeCheck && !beforeCheck.lookup)
  assert.equal(beforeCheck.sentAt, null)
  // Losing a lease during the free preflight must not consume the purchase.
  await db.admin.query('UPDATE jobs.market_order SET lease_until=NULL,next_check_at=0 WHERE id=$1', [id])
  const retry = await marketOrders.claim(db.worker, id, scope)
  assert.ok(retry && !retry.lookup)
  assert.equal(await marketOrders.authorizeDispatch(db.worker, id, beforeCheck.generation), false)
  assert.equal(await marketOrders.authorizeDispatch(db.worker, id, retry.generation), true)
  assert.equal(await marketOrders.authorizeDispatch(db.worker, id, retry.generation), false)
  await db.admin.query(
    'UPDATE jobs.market_order SET sent_at=sent_at-86400001,lease_until=NULL,next_check_at=0 WHERE id=$1',
    [id],
  )
  assert.equal(await marketOrders.claim(db.worker, id, scope), null)
  const settled = await db.admin.query<{ settled_at: string }>(
    "UPDATE jobs.market_order SET next_check_at=0 WHERE id=$1 AND state='unresolved' RETURNING settled_at",
    [id],
  )
  assert.equal(settled.rowCount, 1)
  await before.disposeAsync()

  const copy = await pg.create(source.name)
  const epoch = await restore(copy.urls.migrate, policy)
  assert.notEqual(epoch, source.epoch)
  const manager = { ...owner, sessionId: randomUUID() }
  const member = { ...editor, sessionId: randomUUID() }
  const viewer = { ...reader, sessionId: randomUUID() }
  await using resources = new AsyncDisposableStack()
  const resume = new Client({ connectionString: copy.urls.migrate })
  await resume.connect()
  try {
    for (const actor of [manager, member, viewer])
      await resume.query(
        `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
         VALUES($1,$2,$3,now()+interval '10 minutes',now(),now())`,
        [actor.sessionId, randomUUID(), actor.subject],
      )
    await resume.query('UPDATE app.installation SET paused=false')
  } finally {
    await resume.end()
  }
  const { app, worker, admin } = await connect(resources, copy.urls, epoch)
  assert.equal((await dashboard(app, manager)).sites.length, 0)
  await admin.query(
    'UPDATE app.membership SET active=true WHERE organization_id=$1 AND user_id IN ($2,$3,$4)',
    [org, manager.subject, member.subject, viewer.subject],
  )
  const assign = (customerId: string) =>
    app.write(manager, async (tx) => {
      const current = await organizations.info(tx, org)
      assert.ok(current)
      return organizations.change(
        tx,
        current,
        { action: 'assign', workspaceId: a, customerId },
        null,
        () => ({}),
        randomUUID(),
      )
    })
  const budget = async () =>
    (
      await admin.query<{ reserved: number; consumed: number }>(
        `SELECT c.reserved,c.consumed FROM billing.counter c JOIN billing.market_hold h
          ON h.budget=c.budget AND h."window"=c."window" JOIN billing.budget b ON b.id=c.budget
          WHERE h.order_id=$1 AND b.period<>'monthly'`,
        [id],
      )
    ).rows
  const wrong = supplierScope({ ...config, grantId: randomUUID() })
  await suite.test(
    'the restored commitment keeps its cost and blocks a customer change, not a new consent',
    async () => {
      assert.deepEqual(await budget(), [{ reserved: 0, consumed: 3 }])
      assert.deepEqual(await assign(customerA), { organizationId: org, workspaceId: a })
      assert.deepEqual(await assign(customerB), { error: 'conflict' })
      const again = await quoteMarket(app, manager, a, request, config)
      assert.ok(!again.pending && again.maximumCents > 0)
      assert.equal((await marketOffers(app, manager, a, selection)).order?.state, 'unresolved')
    },
  )
  await suite.test(
    'the matching account can review the original terms but never claim dispatch',
    async () => {
      assert.equal(await marketOrders.claim(worker, id, scope), null)
      assert.equal(await marketOrders.review(worker, id, wrong), null)
      assert.equal((await marketOrders.review(worker, id, scope))?.plan.priceVersion, priceVersion)
      assert.deepEqual(await marketOrders.reviews(worker, scope), [{ id }])
    },
  )
  const { item } = marketEntry(
    { ...grant, expiresAt: config.validUntil },
    {
      kind: 'domainSnapshot',
      domain: selection.domain,
      market: selection.market,
      source: 'Test',
      origin: 'snapshot',
      partial: false,
      date: day,
      depth: 10,
      total: 0,
      rows: [],
    },
    'purchase',
  )
  const proof = {
    taskId: randomUUID(),
    externalUsd: '0.01212',
    chargedCents: 2,
    documentId: item.id,
    token: item.token,
    body: item.body,
  }
  await suite.test(
    'one receipt corrects the budget without importing data or debiting the wallet',
    async () => {
      assert.equal(await marketOrders.reconcile(worker, id, wrong, proof), false)
      await assert.rejects(marketOrders.reconcile(worker, id, scope, { ...proof, chargedCents: 1 }), {
        code: 'forbidden',
      })
      // The corrected receipt belongs to the closed month, even if a newer
      // charge would cover the same amount in the current counter.
      const { rows } = await admin.query<{ budget: string }>(
        `SELECT budget FROM billing.market_hold WHERE order_id=$1 AND "window"='monthly'`,
        [id],
      )
      const monthly = rows[0]!.budget
      await admin.query(
        `SELECT billing.roll_period(budget,billing.month_end(started_at,zone))
         FROM billing.period_state WHERE budget=$1`,
        [monthly],
      )
      await admin.query(`UPDATE billing.counter SET consumed=9 WHERE budget=$1 AND "window"='monthly'`, [
        monthly,
      ])
      await assert.rejects(
        admin.query("SELECT billing.correct_spend($1,'monthly',$2,4,1)", [
          monthly,
          settled.rows[0]!.settled_at,
        ]),
        { code: '23514' },
      )
      assert.equal(await marketOrders.reconcile(worker, id, scope, proof), true)
      assert.equal(await marketOrders.reconcile(worker, id, scope, proof), false)
      assert.deepEqual(await budget(), [{ reserved: 0, consumed: 2 }])
      const totals = await admin.query(
        `SELECT c.consumed,p.consumed::int AS previous
         FROM billing.counter c JOIN billing.period_close p USING (budget)
         WHERE c.budget=$1 AND c."window"='monthly'`,
        [monthly],
      )
      assert.deepEqual(totals.rows, [{ consumed: 9, previous: 2 }])
      assert.deepEqual(
        (
          await admin.query(
            `SELECT epoch,settled_at,price,receipt->>'chargedCents' AS corrected,charged,document_id
             FROM jobs.market_order WHERE id=$1`,
            [id],
          )
        ).rows,
        [
          {
            epoch: source.epoch,
            settled_at: settled.rows[0]?.settled_at,
            price: maximumCents,
            corrected: '2',
            charged: 0,
            document_id: null,
          },
        ],
      )
      assert.equal(
        (await admin.query("SELECT FROM billing.ledger_event WHERE source='market'")).rowCount,
        0,
      )
      assert.equal((await admin.query('SELECT FROM data.document WHERE id=$1', [item.id])).rowCount, 0)
    },
  )
  await suite.test('the current manager can see the invoice and its original tariff', async () => {
    assert.partialDeepStrictEqual((await marketOffers(app, manager, a, selection)).order, {
      id,
      state: 'failed',
      chargedCents: 2,
      actualUsd: proof.externalUsd,
      budget: { maximumCents: 3, usedCents: 2, eurPerUsd: '0.95' },
      externalUsd: quote.pricing?.externalUsd,
      documentId: null,
    })
    const view = (await dashboard(app, manager)).view
    assert.ok(view)
    const history = await ordersPage(app, manager, { workspaceId: a, view, kind: 'domainSnapshot' })
    assert.partialDeepStrictEqual(history.rows, [
      {
        operationId: id,
        detail: {
          priceVersion,
          actualUsd: proof.externalUsd,
          chargedCents: 2,
          budget: { maximumCents: 3, usedCents: 2, eurPerUsd: '0.95' },
        },
      },
    ])
  })
  await suite.test('the invoice stays with the original customer and authorized members', async () => {
    // Whoever may buy sees what was bought, so nothing is bought twice.
    assert.equal((await marketOffers(app, member, a, selection)).order?.id, id)
    await assert.rejects(marketOffers(app, viewer, a, selection), { code: 'forbidden' })
    assert.equal((await marketOffers(app, manager, b, selection)).order, undefined)
    assert.equal((await quoteMarket(app, manager, a, request, config)).pending, false)
    assert.deepEqual(await assign(customerB), { organizationId: org, workspaceId: a })
    assert.equal((await marketOffers(app, manager, a, selection)).order, undefined)
  })
})
