import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { buyMarket, policy, quoteMarket } from '@crawlfoundry/core'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import { marketEntry } from '@crawlfoundry/core/market-library'
import { supplierScope } from '@crawlfoundry/core/market-supplier'
import { marketOrders, openDatabase } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { links, snapshotSelection } from '../contracts/market-snapshot.ts'
import { beforeMigration } from './before-migration.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { checkFunctionAccess } from './migration-catalog.ts'

await test('direct backlink receipts survive upgrade and reconcile counts once without rewriting supplier cost', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, epoch, urls, upgrade } = await beforeMigration(resources, '0083_backlink_rows.sql')
  const { owner, org, a, customerA } = f
  const now = Date.now()
  const scope = { organization: org, workspace: a, fromMs: now - 60000, untilMs: now + 60000 }
  const cmd = { action: 'check-invoice', email: 'owner@demo.example', ...scope } as const
  const old = { id: randomUUID(), taskId: randomUUID(), externalUsd: '0.0276', chargedCents: 3 }
  // A 401 expense has no response count. Neither the price nor the document proves it.
  await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await db.query(
    `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,
    session_hash,access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,
    created_at,expires_at,accepted_at,sent_at,settled_at,charged,receipt)
    VALUES ($1,$2,$3,$4,$5,'fixture','s','a','m',repeat('1',64),repeat('1',64),$6,'marketLinks',
      'failed',3,2,$7,$8,$7,$7,$7,0,$9)`,
    [
      old.id,
      a,
      org,
      customerA,
      epoch,
      {
        simulated: false,
        rows: 100,
        priceVersion: 2,
        pricing: {
          baseUsd: '0.024',
          rowUsd: '0.000036',
          externalUsd: '0.0276',
          eurPerUsd: '0.95',
        },
      },
      now,
      now + 60000,
      old,
    ],
  )
  await db.query('COMMIT')
  await upgrade('all')
  await checkFunctionAccess(db)
  const receipt = async (id: string) =>
    (await db.query<{ receipt: unknown }>('SELECT receipt FROM jobs.market_order WHERE id=$1', [id]))
      .rows[0]?.receipt
  assert.deepEqual(await receipt(old.id), old)
  const check = async (...ids: string[]) =>
    compareInvoice(
      Invoice.parse({
        ...scope,
        currency: 'USD',
        totalUsd: ids.length === 1 ? '0.0276' : '0.0552',
        items: ids.map((externalId) => ({
          provider: 'dataforseo',
          externalId,
          amountUsd: '0.0276',
          baseFeeUsd: '0.024',
        })),
      }),
      await maintain(urls.migrate, epoch, cmd),
    )
  const legacy = await check(old.taskId)
  assert.equal(legacy.matched, true)
  assert.partialDeepStrictEqual(legacy.orders[0]?.backlinkRows, {
    priceVersion: 2,
    state: 'failed',
    received: null,
    expectedUsd: null,
  })

  const app = await openDatabase({ url: urls.app, role: 'app', policy, epoch })
  resources.defer(() => app.close())
  const worker = await openDatabase({ url: urls.worker, role: 'worker', policy, epoch })
  resources.defer(() => worker.close())
  const config = marketSupplier({ fixture: f }, a)
  const date = new Date(now).toISOString().slice(0, 10)
  const selection = { ...snapshotSelection(date), kind: links.kind }
  const q = await quoteMarket(app, owner, a, { selection, refresh: true }, config)
  await buyMarket(
    app,
    owner,
    a,
    {
      id: q.id,
      priceVersion: q.priceVersion,
      maximumCents: q.maximumCents,
      confirmed: true,
      externalUsd: q.pricing?.externalUsd,
    },
    config,
  )
  const { id } = q
  const claim = await marketOrders.claim(worker, id, supplierScope(config))
  assert.ok(claim && (await marketOrders.authorizeDispatch(worker, id, claim.generation)))
  const counts = { index: 481444, received: 99, valid: 98 }
  const { item } = marketEntry(
    { ...config, expiresAt: config.validUntil },
    {
      ...links,
      date,
      globalLinks: true,
      partial: true,
      total: counts.index,
      links: Array.from({ length: counts.valid }, (_, i) => ({
        from: 'https://ref.example/' + i,
        to: 'https://shop.example/',
        anchor: null,
        follow: null,
        first: null,
        lost: null,
      })),
    },
    'purchase',
  )
  const taskId = randomUUID()
  const finish = (backlinkRows?: typeof counts, task = taskId) =>
    marketOrders.finish(worker, id, claim.generation, 'complete', {
      externalUsd: old.externalUsd,
      chargedCents: 3,
      taskId: task,
      backlinkRows,
      documentId: item.id,
      token: item.token,
      body: item.body,
    })
  for (const invalid of [
    undefined,
    { ...counts, index: 481445 },
    { ...counts, received: 101 },
    { ...counts, received: 97 },
    { ...counts, received: 98.5 },
    { ...counts, valid: 97 },
    { ...counts, extra: 1 },
  ])
    await assert.rejects(finish(invalid))
  await assert.rejects(finish(counts, old.taskId))
  assert.equal(await receipt(id), null)
  assert.equal(await finish(counts), true)
  assert.equal(await finish({ ...counts, received: 100 }), false)
  const original = { ...old, id, taskId, backlinkRows: counts }
  assert.deepEqual(await receipt(id), original)
  const actual = await check(old.taskId, taskId)
  const row = actual.orders.find((o) => o.backlinkRows?.priceVersion === q.priceVersion)
  assert.ok(row)
  assert.deepEqual(actual.findings, [
    { issue: 'row_amount', order: row.ref, expectedUsd: '0.027564', recordedUsd: '0.0276' },
  ])
  assert.partialDeepStrictEqual(row, {
    operatorCents: 3,
    walletCapturedCents: 0,
    backlinkRows: {
      ...counts,
      requested: 100,
      state: 'complete',
      discarded: 1,
      expectedUsd: '0.027564',
    },
  })
  assert.doesNotMatch(JSON.stringify(actual), /ref[.]example|shop[.]example/)
  assert.deepEqual(await receipt(id), original)
})
