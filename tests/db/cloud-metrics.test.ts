import { Cents } from '@crawlfoundry/contracts/access'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { importKeywords, keyword, keywordOrderService } from '@crawlfoundry/core'
import { cloudCard } from '@crawlfoundry/core/cloud-metrics'
import { cloudKeywordSource } from '@crawlfoundry/core/dataforseo'
import { compareInvoice } from '@crawlfoundry/core/invoice'
import { checkedSource, processKeywordOrder } from '@crawlfoundry/core/worker'
import { revokeSupplierContract } from '../../packages/database/src/supplier-contract.ts'
import { cloudFixture, simulatedSupplier } from '../cloud-metrics.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { confirmation } from '../keyword-orders.ts'
import { metrics } from '../keyword-supplier.ts'

await test('hosted overview locks the price, reconciles lost responses and charges the wallet only for delivered values', async () => {
  await using resources = new AsyncDisposableStack()
  const { app, worker, owner, a, org, rates, issue, secret, origin, epoch, cash } =
    await cloudFixture(resources)
  const { card, account } = secret
  const requests: string[] = []
  const transport = simulatedSupplier(requests, () => assert.fail('unexpected crash'))
  const source = () => cloudKeywordSource(secret, origin, epoch, transport)
  assert.throws(() => cloudCard(secret, origin, epoch))
  assert.throws(() => cloudCard({ ...card, validUntil: Date.now() }, origin, epoch))
  assert.throws(() => cloudCard({ ...card, connectLoginHash: card.approvedLoginHash }, origin, epoch))
  assert.throws(() => cloudCard(card, 'https://different.example.org', epoch))
  assert.throws(() => cloudKeywordSource(secret, origin, randomUUID(), transport))
  assert.throws(() =>
    cloudKeywordSource({ card, account: { ...account, login: 'other' } }, origin, epoch, transport),
  )
  assert.throws(() => checkedSource({ ...source() }))
  assert.ok(!JSON.stringify(source()).includes(account.password))
  const orders = keywordOrderService(app, rates)
  await issue('wallet')
  assert.equal((await orders.list(owner, a)).enabled, false)
  const permission = await issue('app')
  assert.equal((await orders.list(owner, a)).enabled, true)
  assert.equal((await keywordOrderService(app, { ...rates }).list(owner, a)).enabled, false)
  const otherEpoch = randomUUID()
  const restored = cloudCard({ ...card, epoch: otherEpoch }, origin, otherEpoch)
  assert.equal((await keywordOrderService(app, restored).list(owner, a)).enabled, false)
  const wallet = async () =>
    (
      await cash.query<{ balance: number; reserved: number }>(
        'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows[0]
  async function prepare(phrase: string) {
    const {
      ids: [id],
    } = await importKeywords(orders.db, owner, a, {
      market: 'DE',
      language: 'de',
      device: 'mobile',
      engine: 'google',
      location: null,
      source: 'manual',
      list: null,
      maximumCents: 0,
      tracked: true,
      entries: [{ phrase, topic: null }],
    })
    assert.ok(id)
    const targets = [{ id, version: 0 }]
    await assert.rejects(orders.quote(owner, a, { kind: 'serp', depth: 10, targets, fresh: false }))
    const quote = await orders.quote(owner, a, { kind: 'metrics', depth: null, targets, fresh: false })
    assert.equal(quote.maximumCents, 2)
    assert.equal(quote.externalUsd, null)
    const key = randomUUID()
    const admit = () => orders.admit(owner, a, key, confirmation(quote))
    await assert.rejects(
      orders.admit(owner, a, randomUUID(), { ...confirmation(quote), maximumCents: Cents.parse(1) }),
    )
    await admit()
    const job = KeywordDelivery.parse({ id: quote.id, organizationId: org, workspaceId: a, v: 1 })
    return { job, id, replay: admit, execute: () => processKeywordOrder(worker, job, source()) }
  }
  const ok = await prepare('blumen')
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 2 })
  const stale = cloudKeywordSource(
    { card: { ...card, epoch: otherEpoch }, account },
    origin,
    otherEpoch,
    transport,
  )
  await assert.rejects(processKeywordOrder(worker, ok.job, stale), /match installation/)
  assert.equal(requests.length, 0)
  assert.equal(await ok.execute(), 'completed')
  assert.equal(await ok.execute(), null)
  assert.equal((await ok.replay()).chargedCents, 2)
  assert.equal((await keyword(orders.db, owner, a, ok.id)).entry.metrics?.value.volume, 40)
  assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })

  for (const revoked of [false, true]) {
    const lost = await prepare(revoked ? 'verlust nach widerruf' : 'verlust')
    assert.equal(await lost.execute(), 'acceptance_unknown')
    assert.deepEqual(await wallet(), { balance: 998, reserved: 2 })
    if (revoked) assert.equal(await revokeSupplierContract(cash, epoch, permission), true)
    await cash.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [lost.job.id])
    assert.equal(await lost.execute(), revoked ? 'blocked' : 'failed')
    assert.equal(await lost.execute(), null)
    assert.equal((await lost.replay()).chargedCents, 0)
    assert.equal((await keyword(orders.db, owner, a, lost.id)).entry.metrics, null)
    assert.deepEqual(await wallet(), { balance: 998, reserved: 0 })
    const {
      rows: [row],
    } = await cash.query<{ cost: string }>(
      "SELECT receipt->>'costUsd' AS cost FROM jobs.keyword_order WHERE id=$1",
      [lost.job.id],
    )
    assert.equal(row?.cost, '0.01212')
  }
  assert.equal((await orders.list(owner, a)).enabled, false)
  assert.equal((await keyword(orders.db, owner, a, ok.id)).entry.metrics, null)
  assert.equal(requests.filter((p) => p.endsWith('/live')).length, 3)
  assert.equal(requests.filter((p) => p.endsWith('/id_list')).length, 2)
})

await test('Cloud checks the exact USD ceiling for all requested metrics even when rounded cents agree', async () => {
  await using resources = new AsyncDisposableStack()
  const { app, worker, owner, a, org, rates, issue, secret, origin, epoch, cash, call } =
    await cloudFixture(resources)
  await issue('wallet')
  await issue('app')
  const orders = keywordOrderService(app, rates)
  const { ids } = await importKeywords(orders.db, owner, a, {
    market: 'DE',
    language: 'de',
    device: 'mobile',
    engine: 'google',
    location: null,
    source: 'manual',
    list: null,
    maximumCents: 0,
    tracked: true,
    entries: ['tulpen', 'rosen'].map((phrase) => ({ phrase, topic: null })),
  })
  const quote = await orders.quote(owner, a, {
    kind: 'metrics',
    depth: null,
    targets: ids.map((id) => ({ id, version: 0 })),
    fresh: true,
  })
  assert.equal(quote.externalUsd, null)
  const job = KeywordDelivery.parse({ id: quote.id, organizationId: org, workspaceId: a, v: 1 })
  const period = {
    organization: org,
    workspace: a,
    fromMs: Date.now() - 60000,
    untilMs: Date.now() + 60000,
  }
  await orders.admit(owner, a, randomUUID(), confirmation(quote))
  // Two purchased units, one delivered measurement, one shared supplier task.
  const source = cloudKeywordSource(secret, origin, epoch, (req) =>
    Promise.resolve(
      req.url.endsWith('/appendix/user_data') ? priceReply() : metrics(req, { cost: 0.01225, omit: 1 }),
    ),
  )
  await processKeywordOrder(worker, job, source)
  const {
    rows: [receipt],
  } = await cash.query<{ id: string; delivered: number }>(
    "SELECT receipt#>>'{tickets,0,taskId}' AS id,delivered FROM jobs.keyword_order WHERE id=$1",
    [job.id],
  )
  assert.ok(receipt?.id)
  assert.equal(receipt.delivered, 1)
  const check = async () =>
    compareInvoice(
      {
        ...period,
        currency: 'USD',
        totalUsd: '0.01225',
        items: [
          { provider: 'dataforseo', externalId: receipt.id, amountUsd: '0.01225', baseFeeUsd: '0.012' },
        ],
      },
      await call({ action: 'check-invoice', email: 'owner@demo.example', ...period }),
    )
  const over = await check()
  assert.equal(over.orders[0]?.operatorCents, 2)
  assert.equal(over.orders[0]?.operatorMaximumCents, 2)
  assert.deepEqual(
    over.findings.map((f) => f.issue),
    ['receipt'],
  )

  // An older tariff can allow the same invoice. Never infer a missing price.
  await cash.query(
    `UPDATE jobs.keyword_order SET plan=jsonb_set(plan,'{rates,metricsEach}','"0.000125"') WHERE id=$1`,
    [job.id],
  )
  assert.equal((await check()).matched, true)
  await cash.query("UPDATE jobs.keyword_order SET plan=plan #- '{rates,metricsEach}' WHERE id=$1", [
    job.id,
  ])
  assert.equal((await check()).matched, false)

  await cash.query(
    `UPDATE jobs.keyword_order SET receipt=receipt||'{"costUsd":null,"costCents":null}'::jsonb WHERE id=$1`,
    [job.id],
  )
  const missing = await check()
  assert.equal(missing.orders[0]?.internalUsd, null)
  assert.equal(missing.orders[0]?.operatorCents, null)
  assert.deepEqual(
    missing.findings.map((f) => f.issue),
    ['unknown'],
  )
})
