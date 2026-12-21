// Stopping a paid fetch (paid_cancel.sql): who may stop it, what it charges, that
// repeating it is harmless, that the worker writes nothing afterwards, the
// blocked state of a missing data provider and the stored reason busy.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { buyMarket, cancelAudit, cancelOrder, policy, quoteMarket, startAudit } from '@crawlfoundry/core'
import { domainProfileService } from '@crawlfoundry/core/domain-profile'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { keywordWork, marketOrders } from '@crawlfoundry/database'
import { migrate, validateHistory } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import { disposablePostgres } from '../../tools/postgres.ts'
import { setup, standard, type TestSystem } from '../setup.ts'

const today = new Date().toISOString().slice(0, 10)
const market = {
  engine: 'google',
  market: 'DE',
  language: 'de',
  device: 'desktop',
  location: null,
} as const
const supplier = (t: TestSystem, workspaceId: string) =>
  productionSupplier.parse({
    organizationId: t.fixture.org,
    workspaceId,
    customerId: t.fixture.customerA,
    grantId: randomUUID(),
    keepCopy: true,
    provider: 'dataforseo',
    login: 'test@example.org',
    password: randomUUID(),
    validUntil: Date.now() + 3600000,
    priceVersion: 4,
    dailyBudgetCents: 500,
    eurPerUsd: '0.95',
    domainSnapshot: { rows: 100 },
    marketLinks: { rows: 100 },
  })
const code = async (run: () => Promise<unknown>) => {
  try {
    await run()
    return 'ok'
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  }
}

await test('a running market purchase stops at once, charges nothing and the worker stores nothing', async () => {
  await using t = await setup()
  const { a, org, owner, editor, reader, other } = t.fixture
  await t.admin.query(
    "INSERT INTO billing.budget VALUES(gen_random_uuid(),'workspace',$1,'cents','daily',500)",
    [a],
  )
  await t.admin.query('UPDATE app.customer SET name=id::text WHERE organization_id=$1', [org])
  const config = supplier(t, a)
  const selection = MarketSelection.parse({
    kind: 'domainSnapshot',
    domain: 'shop.example',
    from: today,
    to: today,
    page: 1,
    market,
  })
  const quote = await quoteMarket(t.app, owner, a, { selection, refresh: true }, config)
  assert.ok(quote.maximumCents > 0)
  const order = await buyMarket(
    t.app,
    owner,
    a,
    {
      id: quote.id,
      priceVersion: quote.priceVersion,
      maximumCents: quote.maximumCents,
      confirmed: true,
      externalUsd: quote.pricing?.externalUsd,
    },
    config,
  )
  assert.equal(order.state, 'queued')
  const worker = await t.worker()
  try {
    // The worker holds the order and is about to send it.
    const scope = (
      await t.admin.query<{ scope: string }>(
        "SELECT plan->>'scope' AS scope FROM jobs.market_order WHERE id=$1",
        [order.id],
      )
    ).rows[0]?.scope
    assert.ok(scope)
    const claim = await marketOrders.claim(worker, order.id, scope)
    assert.ok(claim)
    const profile = domainProfileService(t.app, config)
    const ranked = async () =>
      (
        await profile.status(owner, a, { domain: 'shop.example', group: 'keywords', market })
      ).modules.find((m) => m.module === 'ranked')
    // Not sent yet: the overview offers to stop it.
    assert.equal((await ranked())?.canCancel, true)

    // Another organization does not see it, a reader and an editor who did not
    // start it may not stop it.
    assert.equal(await code(() => cancelOrder(t.app, other, a, 'market', order.id)), 'not_found')
    assert.equal(await code(() => cancelOrder(t.app, reader, a, 'market', order.id)), 'forbidden')
    assert.equal(await code(() => cancelOrder(t.app, editor, a, 'market', order.id)), 'forbidden')
    assert.equal(await code(() => cancelOrder(t.app, owner, a, 'market', randomUUID())), 'not_found')
    assert.equal(await code(() => cancelOrder(t.app, owner, a, 'keywords', order.id)), 'not_found')

    const stopped = await cancelOrder(t.app, owner, a, 'market', order.id)
    assert.deepEqual(stopped, {
      kind: 'market',
      id: order.id,
      state: 'cancelled',
      cancelled: true,
      chargedCents: 0,
      releasedCents: quote.maximumCents,
      heldCents: 0,
    })
    // A second cancellation answers the same settlement.
    assert.deepEqual(await cancelOrder(t.app, owner, a, 'market', order.id), stopped)

    // The worker's fenced steps find a closed order and write nothing.
    assert.equal(await marketOrders.authorizeDispatch(worker, order.id, claim.generation), false)
    assert.equal(await marketOrders.finish(worker, order.id, claim.generation, 'failed'), false)
    assert.equal(await marketOrders.finish(worker, order.id, claim.generation, 'pending'), false)
    assert.equal(await marketOrders.claim(worker, order.id, scope), null)
    assert.deepEqual(
      (
        await t.admin.query(
          'SELECT state,charged,document_id,failure,cancelled_by FROM jobs.market_order WHERE id=$1',
          [order.id],
        )
      ).rows,
      [
        {
          state: 'cancelled',
          charged: 0,
          document_id: null,
          failure: null,
          cancelled_by: owner.subject,
        },
      ],
    )
    assert.equal(
      (
        await t.admin.query('SELECT FROM billing.market_hold WHERE order_id=$1 AND NOT settled', [
          order.id,
        ])
      ).rowCount,
      0,
    )
    assert.deepEqual(
      (
        await t.admin.query(
          `SELECT c.reserved,c.consumed FROM billing.counter c JOIN billing.budget b ON b.id=c.budget
           WHERE b.subject=$1::text AND b.unit='cents'`,
          [a],
        )
      ).rows,
      [{ reserved: 0, consumed: 0 }],
    )

    // The domain overview shows the stopped module with its order, charge and retry price.
    const status = await profile.status(owner, a, {
      domain: 'shop.example',
      group: 'keywords',
      market,
    })
    const module = status.modules.find((m) => m.module === 'ranked')
    assert.equal(module?.state, 'cancelled')
    assert.equal(module.orderId, order.id)
    assert.equal(module.chargedCents, 0)
    assert.ok((module.retryCents ?? 0) > 0)
    assert.equal(module.canCancel, false)
    assert.equal(status.running, false)
    assert.equal(status.blocked, null)

    // Once the request went to the supplier it can no longer be stopped.
    const again = await quoteMarket(t.app, owner, a, { selection, refresh: true }, config)
    const sent = await buyMarket(
      t.app,
      owner,
      a,
      {
        id: again.id,
        priceVersion: again.priceVersion,
        maximumCents: again.maximumCents,
        confirmed: true,
        externalUsd: again.pricing?.externalUsd,
      },
      config,
    )
    const held = await marketOrders.claim(worker, sent.id, scope)
    assert.ok(held)
    assert.equal(await marketOrders.authorizeDispatch(worker, sent.id, held.generation), true)
    assert.equal((await ranked())?.canCancel, false)
    await assert.rejects(cancelOrder(t.app, owner, a, 'market', sent.id), (error: unknown) => {
      const fault = error as { code?: string; details?: { reason?: string } }
      return fault.code === 'conflict' && fault.details?.reason === 'already_sent'
    })
    assert.equal(
      (
        await t.admin.query<{ state: string }>('SELECT state FROM jobs.market_order WHERE id=$1', [
          sent.id,
        ])
      ).rows[0]?.state,
      'checking',
    )
  } finally {
    await worker.close()
  }
})

await test('a keyword order stops for its starter or a manager and publishes nothing', async () => {
  await using t = await setup()
  const { a, org, customerA, owner, editor, reader, other } = t.fixture
  const now = Date.now()
  const insert = async (actor: string, sent = false) => {
    const id = randomUUID()
    await t.admin.query(
      `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
         access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,created_at,expires_at,accepted_at,
         sent_at,tags)
       VALUES ($1,$2,$3,$4,$5,$6,'x','x','x',$7,'{}',$10,0,1,10,$8,$9,$8,$11,$12)`,
      [
        id,
        a,
        org,
        customerA,
        t.epoch,
        actor,
        'a'.repeat(64),
        now,
        now + 600000,
        sent ? 'acceptance_unknown' : 'queued',
        sent ? now : null,
        sent ? '[]' : null,
      ],
    )
    return id
  }
  const mine = await insert(editor.subject)
  const theirs = await insert(owner.subject)
  // A request already at the supplier stays, nothing is settled.
  const out = await insert(editor.subject, true)
  await assert.rejects(cancelOrder(t.app, editor, a, 'keywords', out), (error: unknown) => {
    const fault = error as { code?: string; details?: { reason?: string } }
    return fault.code === 'conflict' && fault.details?.reason === 'already_sent'
  })
  assert.deepEqual(
    (await t.admin.query('SELECT state,settled_at FROM jobs.keyword_order WHERE id=$1', [out])).rows,
    [{ state: 'acceptance_unknown', settled_at: null }],
  )
  assert.equal(await code(() => cancelOrder(t.app, other, a, 'keywords', mine)), 'not_found')
  assert.equal(await code(() => cancelOrder(t.app, reader, a, 'keywords', mine)), 'forbidden')
  // An editor stops its own order but not the owner's.
  assert.equal(await code(() => cancelOrder(t.app, editor, a, 'keywords', theirs)), 'forbidden')
  const own = await cancelOrder(t.app, editor, a, 'keywords', mine)
  assert.deepEqual(own, {
    kind: 'keywords',
    id: mine,
    state: 'cancelled',
    cancelled: true,
    chargedCents: 0,
    releasedCents: 0,
    heldCents: 0,
  })
  assert.deepEqual(await cancelOrder(t.app, editor, a, 'keywords', mine), own)
  // A manager stops another person's order.
  assert.equal((await cancelOrder(t.app, owner, a, 'keywords', theirs)).state, 'cancelled')
  const worker = await t.worker()
  try {
    for (const id of [mine, theirs])
      assert.equal(
        await keywordWork.claim(
          worker,
          KeywordDelivery.parse({ v: 1, id, workspaceId: a, organizationId: org }),
        ),
        null,
      )
  } finally {
    await worker.close()
  }
  assert.deepEqual(
    (
      await t.admin.query(
        'SELECT state,charged,result,delivered,cancelled_by FROM jobs.keyword_order WHERE id=$1',
        [mine],
      )
    ).rows,
    [{ state: 'cancelled', charged: 0, result: null, delivered: 0, cancelled_by: editor.subject }],
  )
})

await test('a manager stops another person’s site audit crawl, which charged nothing', async () => {
  await using t = await setup()
  const { a, owner, editor, reader } = t.fixture
  const { operationId } = await startAudit(t.app, editor, a, randomUUID(), standard)
  assert.equal(
    await code(() => cancelAudit(t.app, reader, a, operationId, { confirmed: true })),
    'forbidden',
  )
  const job = await cancelAudit(t.app, owner, a, operationId, { confirmed: true })
  assert.equal(job.status, 'cancelled')
  assert.equal(job.chargedCents, 0)
  assert.equal(job.retryCents, 0)
})

await test('a missing data provider names who can set it up', async () => {
  await using t = await setup()
  const { a, owner, editor } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const name = (
    await t.admin.query<{ name: string }>('SELECT name FROM auth."user" WHERE id=$1', [owner.subject])
  ).rows[0]?.name
  const query = { domain: 'shop.example', group: 'keywords', market } as const
  const missing = domainProfileService(t.app)
  // The operator sets it up in place. Everyone else asks the operator by name.
  assert.deepEqual((await missing.status(owner, a, query)).blocked, {
    reason: 'provider',
    canSetUp: true,
    contact: null,
  })
  assert.ok(name)
  const asked = { reason: 'provider', canSetUp: false, contact: { name, kind: 'operator' } }
  assert.deepEqual((await missing.status(editor, a, query)).blocked, asked)
  assert.deepEqual((await missing.prices(editor, a, query)).blocked, asked)
  // With a provider the manager buys and a member asks for the right to.
  const ready = domainProfileService(t.app, supplier(t, a))
  assert.equal((await ready.status(owner, a, query)).blocked, null)
  // A member without the right to buy is sent to a person who may grant it.
  assert.deepEqual((await ready.status(editor, a, query)).blocked, {
    reason: 'rights',
    canSetUp: false,
    contact: { name, kind: 'admin' },
  })
})

await test('the upgrade renames the stored discovery reason provider to busy', async () => {
  await using pg = await disposablePostgres()
  const { epoch, urls } = await pg.create()
  await migrate(urls.migrate, epoch, policy, { baseline: true })
  const f = await seed(urls.migrate, epoch)
  const now = Date.now()
  const run = randomUUID()
  const task = randomUUID()
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  try {
    const { pending } = await validateHistory(db)
    const cut = pending.findIndex(({ source }) => source.includes('keyword_order_cancel'))
    assert.ok(cut > 0)
    await db.query('BEGIN')
    for (const { id, source, digest } of pending.slice(0, cut)) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    const sources = {
      related: { source: 'related', state: 'failed', found: 0, done: 1, total: 1, issue: 'provider' },
      autocomplete: {
        source: 'autocomplete',
        state: 'partial',
        found: 3,
        done: 1,
        total: 2,
        issue: 'rate_limited',
      },
    }
    await db.query(
      `INSERT INTO data.discovery_run(id,workspace_id,organization_id,number,seeds,market,language,groups,
         sources,created_by,created_at,updated_at)
       VALUES ($1,$2,$3,1,'["Kaffee"]','DE','de','{base}',$4,$5,$6,$6)`,
      [run, f.a, f.org, JSON.stringify(sources), f.owner.subject, now - 60000],
    )
    await db.query(
      `INSERT INTO data.discovery_task(id,workspace_id,organization_id,customer_id,run_id,kind,state,plan,
         maximum_cents,charged_cents,found,actor,idempotency,created_at,expires_at,accepted_at,finished_at,issue)
       VALUES ($1,$2,$3,$4,$5,'metrics','failed','{}',30,0,0,$6,$7,$8,$9,$8,$8,'provider')`,
      [task, f.a, f.org, f.customerA, run, f.owner.subject, randomUUID(), now - 40000, now - 1],
    )
    await db.query('COMMIT')
    const { pending: rest } = await validateHistory(db)
    await db.query('BEGIN')
    for (const { id, source, digest } of rest) {
      await db.query(source)
      await db.query('INSERT INTO cf_schema.change(id,digest) VALUES ($1,$2)', [id, digest])
    }
    await db.query('COMMIT')

    assert.deepEqual(
      (await db.query('SELECT issue FROM data.discovery_task WHERE id=$1', [task])).rows,
      [{ issue: 'busy' }],
    )
    const stored = (
      await db.query<{ sources: typeof sources }>('SELECT sources FROM data.discovery_run WHERE id=$1', [
        run,
      ])
    ).rows[0]?.sources
    assert.deepEqual(stored, {
      related: { ...sources.related, issue: 'busy' },
      autocomplete: sources.autocomplete,
    })
    // The tightened check refuses the old name.
    await assert.rejects(
      db.query("UPDATE data.discovery_task SET issue='provider' WHERE id=$1", [task]),
      { code: '23514' },
    )
  } catch (error) {
    await db.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    await db.end()
  }
})
