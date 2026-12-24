import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { importKeywords } from '@crawlfoundry/core'
import { KeywordDelivery, OrderId, type OrderPlan } from '@crawlfoundry/contracts/keyword-orders'
import { keywordOrders as orders, keywords, keywordWork as work } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { preparePlan } from '../../packages/core/src/keyword-quote.ts'
import { revokeSupplierContract } from '../../packages/database/src/supplier-contract.ts'
import { cloudFixture, fingerprint } from '../cloud-metrics.ts'
import { confirmation } from '../keyword-orders.ts'

await test('hosted metrics require two licenses at offer, reservation and dispatch, revoked purchases retain only invoice review', async () => {
  await using resources = new AsyncDisposableStack()
  const { worker, db, cash, rates, org, owner, a, foreignOrg, epoch, profile, issue } =
    await cloudFixture(resources)
  const { ids } = await importKeywords(db, owner, a, {
    market: 'DE',
    language: 'de',
    device: 'mobile',
    engine: 'google',
    location: null,
    source: 'manual',
    list: null,
    maximumCents: 0,
    tracked: true,
    entries: [{ phrase: 'Blumen', topic: null }],
  })
  const [id] = ids
  assert.ok(id)
  const plan = await moduleCommand('keywords', db, owner, a, async (tx, s) => {
    const rows = await keywords.selected(tx, s, ids)
    return preparePlan(
      s,
      OrderId.parse(randomUUID()),
      rates,
      { kind: 'metrics', depth: null, fresh: false, targets: [{ id, version: 0 }] },
      rows,
      new Map(),
      Date.now(),
    )
  })
  const enabled = () =>
    moduleCommand('keywords', db, owner, a, (tx, s) =>
      orders.cloudEnabled(tx, s, rates, profile, 'keywordMetrics'),
    )
  const offer = (proposal: OrderPlan) =>
    moduleCommand('keywords', db, owner, a, (tx, s) => orders.offer(tx, s, proposal))
  const reserve = () =>
    moduleCommand('keywords', db, owner, a, async (tx, s, queue) => {
      const key = randomUUID()
      const previous = await orders.lockRequest(tx, s, plan.quote.id, key, fingerprint(key))
      assert.equal(previous?.state, 'pending')
      return orders.decide(tx, s, queue, key, confirmation(plan.quote), true)
    })
  assert.equal(await enabled(), false)
  await assert.rejects(offer(plan))
  const wallet = await issue('wallet')
  await issue('app', foreignOrg)
  assert.equal(await enabled(), false)
  await assert.rejects(offer(plan))
  const appLicense = await issue('app')
  assert.equal(await enabled(), true)
  for (const modified of [
    { ...plan, scope: fingerprint(randomUUID()) },
    { ...plan, rates: { ...rates, connectTest: true as const } },
    { ...plan, rates: { ...rates, accountId: randomUUID() } },
    { ...plan, quote: { ...plan.quote, kind: 'serp' as const } },
  ])
    await assert.rejects(offer(modified))
  assert.equal(await offer(plan), true)
  assert.equal(await revokeSupplierContract(cash, epoch, wallet), true)
  assert.equal(await reserve(), 'conflict')
  assert.equal((await cash.query("SELECT FROM billing.ledger_event WHERE kind='reserve'")).rowCount, 0)
  await issue('wallet')
  assert.equal(await reserve(), 'queued')
  const job = KeywordDelivery.parse({ id: plan.quote.id, v: 1, organizationId: org, workspaceId: a })
  const claim = await work.claim(worker, job, rates)
  assert.ok(claim?.allowed)
  const tags = [{ id, tag: fingerprint(randomUUID()) }]
  assert.equal(await orders.cloudReview(worker, job, claim.generation, profile), 'denied')
  assert.equal(await revokeSupplierContract(cash, epoch, appLicense), true)
  assert.equal(await work.dispatch(worker, job, claim.generation, rates, tags), null)
  const license = await issue('app')
  assert.ok(await work.dispatch(worker, job, claim.generation, rates, tags))
  assert.equal(await work.canPoll(worker, job, claim.generation), true)
  await revokeSupplierContract(cash, epoch, license)
  assert.equal(await work.canPoll(worker, job, claim.generation), false)
  assert.equal(await work.dispatch(worker, job, claim.generation, rates, tags), null)
  assert.equal(
    await orders.cloudReview(worker, job, claim.generation, fingerprint('different')),
    'denied',
  )
  assert.equal(
    await orders.cloudReview(worker, { ...job, organizationId: foreignOrg }, claim.generation, profile),
    'denied',
  )
  assert.equal(await orders.cloudReview(worker, job, claim.generation, profile), 'receipt_only')
  const status = await work.save(worker, job, claim.generation, {
    action: 'ready',
    readings: [],
    progress: null,
    proof: {
      costUsd: '0.01',
      costCents: 1,
      tickets: tags.map((row) => ({ ...row, taskId: randomUUID(), costUsd: '0.01' })),
      statuses: [{ id, state: 'failed' }],
    },
  })
  assert.equal(status, 'blocked')
  assert.equal(await orders.cloudReview(worker, job, claim.generation, profile), 'denied')
  assert.deepEqual(
    (await cash.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [org]))
      .rows,
    [{ balance: 1000, reserved: 0 }],
  )
  assert.equal(
    (await cash.query('SELECT FROM data.keyword_reading WHERE order_id=$1', [job.id])).rowCount,
    0,
  )
})
