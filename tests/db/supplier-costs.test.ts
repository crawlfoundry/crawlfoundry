// What the supplier billed stays visible apart from the customer amount
// (supplier_costs.sql). Synthetic supplier, no connection is opened.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { organizationService } from '@crawlfoundry/core'
import { organizations } from '@crawlfoundry/database'
import type { Transport } from '@crawlfoundry/core/providers'
import { setup, type TestSystem } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import { member, order, row, run, supplier } from './market-dispatch-fixture.ts'

// Two tasks: one keyword arrived, the other was billed and could not be read.
async function partialKeywords(t: TestSystem) {
  const { a, org, customerA, owner } = t.fixture
  const [kept, lost] = [randomUUID(), randomUUID()]
  const ticket = (id: string) => ({ id, tag: 'a'.repeat(64), taskId: randomUUID(), costUsd: '0.00465' })
  const now = Date.now()
  await t.admin.query(
    `INSERT INTO jobs.keyword_order(id,workspace_id,organization_id,customer_id,epoch,actor,
       session_hash,access_stamp,modules_stamp,scope_key,plan,state,price,price_version,exposure,
       created_at,expires_at,accepted_at,sent_at,generation,settled_at,charged,delivered,receipt,tags)
     VALUES ($1,$2,$3,$4,$5,$6,repeat('a',64),repeat('b',64),repeat('c',64),repeat('d',64),$7,'partial',
       0,4,2,$8::bigint,$8::bigint+300000,$8::bigint,$8::bigint,3,$8::bigint,0,1,$9,$10)`,
    [
      randomUUID(),
      a,
      org,
      customerA,
      t.epoch,
      owner.subject,
      {
        quote: {
          kind: 'serp',
          channel: 'selfhost',
          depth: 10,
          items: [kept, lost].map((id) => ({ id, version: 0, unit: id, measuredAt: null })),
        },
        rates: { direct: {}, eurPerUsd: '0.95' },
      },
      now,
      {
        costUsd: '0.0093',
        costCents: 1,
        tickets: [kept, lost].map(ticket),
        statuses: [
          { id: kept, state: 'complete' },
          { id: lost, state: 'failed' },
        ],
      },
      JSON.stringify([kept, lost].map((id) => ({ id, tag: 'a'.repeat(64) }))),
    ],
  )
}

await test('billed answers without a delivery count for the supplier, never for the customer', async () => {
  await using t = await setup()
  const { owner, org, a, customerA } = t.fixture
  const config = marketSupplier(t, a)
  const worker = await t.worker()
  try {
    const { send } = supplier()
    // The supplier answers and bills, the content does not match any known report.
    const unreadable: Transport = async (request) => {
      const reply = await send(request)
      return request.url.endsWith('/appendix/user_data')
        ? reply
        : reply.replace('"rank_group":4', '"rank_group":"x"')
    }
    const delivered = await order(t, config, 'delivered.example')
    await run(worker, config, send).processOrder(delivered)
    const lost = await order(t, config, 'lost.example')
    await run(worker, config, unreadable).processOrder(lost)
    const unsent = await order(t, config, 'unsent.example')
    await member(t, false)
    await run(worker, config, send).processOrder(unsent)
    await member(t, true)
    assert.partialDeepStrictEqual(await row(t, delivered), { state: 'complete' })
    assert.partialDeepStrictEqual(await row(t, lost), {
      state: 'failed',
      failure: 'unreadable',
      sent: true,
    })
    assert.partialDeepStrictEqual(await row(t, unsent), { state: 'failed', sent: false })
    // Failed orders of the first version carry a receipt but no reason.
    await t.admin.query('UPDATE jobs.market_order SET failure=NULL WHERE id=$1', [lost])
    await partialKeywords(t)
    await t.admin.query("UPDATE app.customer SET name='Garten' WHERE id=$1", [customerA])

    const service = organizationService(t.app, randomBytes(32))
    const current = await t.app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(current)
    const who = { ...owner, expectedAccess: current.accessRevision }
    const request = {
      customerId: customerA,
      month: new Date().toISOString().slice(0, 7),
      markupBps: 1000,
    }
    const report = await service.billingReport(who, org, request)
    assert.deepEqual(
      report.lines.map((line) => [line.service, line.basis, line.count, line.costEur]).sort(),
      [
        // 0.01212 USD and 0.00465 USD at 0.95 EUR.
        ['market', 'direct', 1, '0.011514'],
        ['market', 'undelivered', 1, '0.011514'],
        ['serp', 'direct', 1, '0.0044175'],
        ['serp', 'undelivered', 1, '0.0044175'],
      ],
    )
    assert.equal(report.baseCents, 2)
    assert.equal(report.totalCents, 2)
    assert.equal(report.undeliveredCents, 2)

    const funds = await service.funds(who, org)
    assert.deepEqual(funds.supplier, {
      billedUsd: '0.03354',
      undeliveredUsd: '0.01677',
      undelivered: 2,
      unclear: 0,
    })
    assert.equal(funds.usage.chargedCents, 0)
    // The monthly limit counts both market answers in full cents, as before.
    const { rows } = await t.admin.query(
      `SELECT sum(c.consumed)::int AS spent FROM billing.counter c JOIN billing.budget b ON b.id=c.budget
       WHERE b.kind='organization' AND b.subject=$1 AND b.unit='cents' AND b.period='monthly'`,
      [org],
    )
    assert.deepEqual(rows, [{ spent: 4 }])
  } finally {
    await worker.close()
  }
})
