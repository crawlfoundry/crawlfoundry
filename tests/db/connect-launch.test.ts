// One payer, two sales channels. The Cloud uses the actual funding rules.
// Test documents, two disposable databases and simulated suppliers only.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempDisposable, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import {
  balanceQuote,
  importKeywords,
  keyword,
  keywordOrderService,
  withoutSupplier,
} from '@crawlfoundry/core'
import { relayConfig } from '@crawlfoundry/core/connect-relay'
import { cloudKeywordSource, keywordSource } from '@crawlfoundry/core/dataforseo'
import type { Transport } from '@crawlfoundry/core/providers'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { readFunds } from '@crawlfoundry/database'
import { agreementCommand } from '../../deploy/supplier-contract.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { confirmation } from '../keyword-orders.ts'
import { metrics } from '../keyword-supplier.ts'
import type { TestSystem } from '../setup.ts'
import { pairInstallation, relaySettings } from './connect-linked-fixture.ts'

async function offer(
  { app, fixture }: Pick<TestSystem, 'app' | 'fixture'>,
  source: ReturnType<typeof cloudKeywordSource>,
  name: string,
) {
  const { owner, a, org } = fixture
  const orders = keywordOrderService(app, source.rates)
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
    entries: Array.from({ length: 15 }, (_, i) => ({ phrase: name + ' ' + String(i), topic: null })),
  })
  const raw = await orders.quote(owner, a, {
    kind: 'metrics',
    depth: null,
    fresh: true,
    targets: ids.map((id) => ({ id, version: 0 })),
  })
  const quote = await withoutSupplier(orders.db, owner, raw, balanceQuote)
  const key = randomUUID()
  const job = KeywordDelivery.parse({ v: 1, id: quote.id, organizationId: org, workspaceId: a })
  return {
    quote,
    buy: () => orders.admit(owner, a, key, confirmation(quote)),
    run: (worker: TestSystem['app']) => processKeywordOrder(worker, job, source),
    read: () => keyword(orders.db, owner, a, ids[0]!),
  }
}

await test('Cloud and Connect sell independently and settle against one paid balance', () =>
  launch(false))
await test('sharing a login keeps the two sales decisions and charges separate', () => launch(true))

async function launch(shared: boolean) {
  await using stack = new AsyncDisposableStack()
  const cloud = await agreedCloud(stack)
  const { epoch, call, bank, payment, wallet, foreignOrg } = cloud
  await using folder = await mkdtempDisposable('.agent-work/staging/connect-launch-')
  const options = { home: folder.path, confirm: true }
  const supplier = 'dataforseo'
  type Channel = 'cloud' | 'connect'
  async function agree(channel: Channel, accountHash: string) {
    const file = join(folder.path, channel)
    const terms = JSON.stringify({
      channel,
      supplier,
      accountHash,
      reference: 'test-' + channel,
      // The local provider switch covers keyword figures and search results together.
      products: channel === 'cloud' ? ['keywordMetrics'] : ['keywordMetrics', 'organic'],
      uses: channel === 'cloud' ? ['wallet', 'app'] : ['wallet', 'app', 'export', 'connect'],
      startsAt: '2026-01-01',
      endsAt: null,
    })
    await writeFile(file, terms)
    return call(agreementCommand('record-agreement', { ...options, receipt: [file] }, epoch, terms))
  }
  const sales = (channel: Channel, open: boolean) =>
    call(agreementCommand(open ? 'open-sales' : 'close-sales', { ...options, channel, supplier }, epoch))

  const posts = { cloud: 0, connect: 0 }
  const simulate =
    (channel: Channel): Transport =>
    (request) => {
      if (request.url.endsWith('/user_data')) return Promise.resolve(priceReply())
      assert.ok(request.url.endsWith('/keyword_overview/live'))
      assert.equal(request.method, 'POST')
      posts[channel]++
      return Promise.resolve(metrics(request, { cost: 0.0138, demo: true }))
    }
  const { card, account } = cloud.secret
  const secret = shared
    ? { account, card: { ...card, sharedLogin: true, connectLoginHash: card.approvedLoginHash } }
    : cloud.secret
  const direct = cloudKeywordSource(secret, cloud.origin, epoch, simulate('cloud'))
  const config = relayConfig({
    ...relaySettings,
    dataforseo: shared ? account : { login: 'relay@example.org', password: randomUUID() },
    eurPerUsd: '1',
  })
  assert.equal(config.accounts.dataforseo, secret.card.connectLoginHash)
  assert.notEqual(config.accounts.dataforseo, cloud.profile)
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  await bank.credit(payment)
  // Neither opening the channel nor recording terms alone enables a purchase.
  const orders = keywordOrderService(cloud.app, cloud.rates)
  const enabled = async () => (await orders.list(cloud.owner, cloud.a)).enabled
  await sales('cloud', true)
  assert.equal(await enabled(), false)
  await sales('cloud', false)
  await agree('cloud', cloud.profile)
  assert.equal(await enabled(), false)
  await sales('cloud', true)
  assert.equal(await enabled(), true)
  await agree('connect', config.accounts.dataforseo)
  await call(agreementCommand('limit-connect', { ...options, euros: '10' }, epoch))
  await sales('connect', true)
  const linked = await pairInstallation(
    stack,
    { admin: cloud.cash, fixture: cloud.fixture },
    cloud.app,
    config,
    simulate('connect'),
  )
  const remote = keywordSource(linked.profile)
  assert.ok(remote)

  // 15 keyword figures cost 0.0138 USD at parity. Round once after the markup.
  const hosted = await offer(cloud, direct, 'hosted')
  const local = await offer(linked.own, remote, 'local')
  assert.deepEqual([hosted.quote.channel, local.quote.channel], ['cloud', 'connect'])
  assert.deepEqual([hosted.quote.externalUsd, local.quote.externalUsd], [null, null])
  assert.deepEqual([hosted.quote.maximumCents, local.quote.maximumCents], [3, 2])
  assert.deepEqual(posts, { cloud: 0, connect: 0 })
  await hosted.buy()
  await local.buy()
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 3 })
  assert.equal(await local.run(linked.worker), 'completed')
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 5 })
  // The sale was completed but the installation lost the acknowledgement.
  let closes = 0
  linked.wire.line = async (action, forward) => {
    const reply = await forward()
    if (action === 'close' && ++closes === 1) return new Response(null, { status: 502 })
    return reply
  }
  await linked.upkeep()
  assert.equal(closes, 2)
  assert.deepEqual(await wallet(), { balance: 998, reserved: 3 })
  assert.equal(await hosted.run(cloud.worker), 'completed')
  assert.deepEqual(await wallet(), { balance: 995, reserved: 0 })
  assert.deepEqual(posts, { cloud: 1, connect: 1 })
  for (const [order, worker] of [
    [hosted, cloud.worker],
    [local, linked.worker],
  ] as const) {
    assert.equal((await order.buy()).id, order.quote.id)
    assert.equal(await order.run(worker), null)
    assert.equal((await order.read()).metricsHistory.length, 1)
  }
  assert.deepEqual(posts, { cloud: 1, connect: 1 })
  assert.deepEqual(await wallet(foreignOrg), { balance: 0, reserved: 0 })
  assert.deepEqual(await wallet(), { balance: 995, reserved: 0 })
  const funds = await cloud.app.read(cloud.owner, (tx) => readFunds(tx, cloud.org))
  assert.deepEqual(
    funds.bookings
      .filter((b) => b.entry === 'capture')
      .map((b) => [b.purpose, b.amountCents])
      .sort(),
    [
      ['connect', 2],
      ['keywords', 3],
    ],
  )

  // An approved local order cannot bypass a stop on the relay.
  const queued = await offer(linked.own, remote, 'paused')
  await queued.buy()
  await sales('connect', false)
  assert.equal(await enabled(), true)
  assert.equal(await queued.run(linked.worker), 'blocked')
  await linked.upkeep()
  assert.equal((await local.read()).metricsHistory.length, 1)
  assert.deepEqual(posts, { cloud: 1, connect: 1 })
  assert.deepEqual(await wallet(), { balance: 995, reserved: 0 })
  assert.equal(await linked.held(), 0)

  // A partial return changes the same balance. Replayed receipts have no effect.
  const entry = () => ({
    ...payment,
    id: randomUUID(),
    reference: randomUUID(),
    bookedAtMs: Date.now(),
    basis: 'voluntary',
    netCents: 500,
    grossCents: 595,
    taxCents: 95,
    feeCents: 0,
  })
  const hold = { ...entry(), kind: 'hold' }
  await bank.record(hold)
  const refund = { ...entry(), kind: 'refund', linked: hold.id, cumulativeGrossCents: 595 }
  await bank.record(refund)
  await bank.record(refund)
  assert.deepEqual(await wallet(), { balance: 495, reserved: 0 })
  assert.equal((await linked.refresh()).view.link?.availableCents, 495)
  const report = await bank.statement({
    fromMs: payment.bookedAtMs,
    untilMs: Date.now() + 1,
    openingCents: 0,
    closingCents: 1190 - 23 - 595,
    entries: [payment, refund].map(({ kind, reference, grossCents, feeCents, bookedAtMs }) => ({
      kind,
      reference,
      grossCents,
      feeCents,
      bookedAtMs,
    })),
  })
  assert.deepEqual(report.findings, [])
  assert.equal(report.matched, true)
  assert.equal(report.debtCents, 0)
}
