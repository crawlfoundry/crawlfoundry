// A Connect hub stops while it sells. The sale it sent is stored for the customer, a sale
// that is still being checked is closed without cost.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { ConnectEnvelope, Challenge, Consent } from '@crawlfoundry/contracts/connect'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { connectAction, finishPurchases, keywordOrderService } from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { fund, installation, profile } from '../connect-installation.ts'
import { connectSettings } from '../connect-profile.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { confirmation } from '../keyword-orders.ts'
import { metrics } from '../keyword-supplier.ts'
import { liveSupplier } from '../live-supplier.ts'

async function stopDuring(t: TestContext, phase: 'check' | 'purchase') {
  await using resources = new AsyncDisposableStack()
  const site = await installation(resources, 'connect-local')
  const cloud = await installation(resources, 'connect-cloud')
  const { org, a, owner } = site.fixture
  const settings = connectSettings(cloud.fixture.org)
  // The pace of the account checks is kept per login of the hub, one check per case.
  const relay = { ...settings.relay, epoch: cloud.epoch }
  const client = { ...settings.client, epoch: site.epoch, organizationId: org }
  const hub = profile(relay)
  assert.ok(hub.side === 'cloud')
  const stopped = Promise.withResolvers<string>()
  const sale = async () =>
    (
      await cloud.sql.query<{ state: string; charged: number }>(
        'SELECT state,charged FROM billing.connect_sale',
      )
    ).rows
  const { purchases } = liveSupplier(t, async (request) => {
    const check = request.method === 'GET'
    if (check === (phase === 'check')) {
      stopped.resolve(finishPurchases(cloud.db).then(async () => JSON.stringify(await sale())))
      if (check) await stopped.promise
    }
    return check
      ? { after: 1000, body: priceReply() }
      : { after: 12000, body: metrics(request, { cost: 0.01212 }) }
  })
  // The connection of the customer breaks when the hub stops.
  const transport: Transport = async ({ body, headers }) => {
    const envelope = ConnectEnvelope.parse(JSON.parse(body ?? ''))
    const reply = await hub.relay(cloud.db, envelope, headers?.authorization ?? '')
    if (envelope.request.call.action === 'metrics') throw new Error('Connection closed')
    return JSON.stringify(reply)
  }
  const peer = profile(client, transport)
  assert.ok(peer.side === 'local')
  await site.sql.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const local = (command: Parameters<typeof connectAction>[4]) =>
    connectAction(site.db, site.admin, org, peer, command)
  const terms = Consent.parse({
    ...Challenge.parse(await local({ action: 'begin' })),
    dailyLimit: 7,
  })
  await connectAction(cloud.db, cloud.admin, cloud.fixture.org, hub, {
    action: 'approve',
    terms,
    confirmed: true,
  })
  await local({ action: 'activate', terms, confirmed: true })
  await fund(cloud.sql, cloud, terms.id, relay.agreement.reference)
  await local({ action: 'allocate', id: terms.id, dailyLimit: 5, confirmed: true })
  const orders = keywordOrderService(site.db, peer.rates)
  const targets = await site.add(['Tulpen'])
  const quote = await orders.quote(site.actor, a, {
    kind: 'metrics',
    depth: null,
    fresh: false,
    targets,
  })
  await orders.admit(site.actor, a, randomUUID(), confirmation(quote))
  const job = KeywordDelivery.parse({ id: quote.id, organizationId: org, workspaceId: a, v: 1 })
  const worker = await site.worker()
  const run = () => processKeywordOrder(worker, job, { rates: peer.rates, connect: peer })
  assert.equal(await run(), 'acceptance_unknown')
  // What the database held when the hub was allowed to close it.
  const stored = JSON.parse(await stopped.promise) as unknown
  await site.sql.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [job.id])
  const recovered = await run()
  const wallet = await cloud.sql.query(
    'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
    [cloud.fixture.org],
  )
  return { stored, recovered, wallet: wallet.rows, bought: purchases().length }
}

await test('a sale that left is stored before the hub stops, and the customer reads it later', async (t) => {
  const { wallet, ...result } = await stopDuring(t, 'purchase')
  assert.deepEqual(result, {
    stored: [{ state: 'completed', charged: 2 }],
    recovered: 'completed',
    bought: 1,
  })
  assert.partialDeepStrictEqual(wallet, [{ balance: 98, reserved: 0 }])
})

await test('a sale that is still being checked ends without purchase, charge or reservation', async (t) => {
  const { stored, wallet, bought } = await stopDuring(t, 'check')
  assert.deepEqual(stored, [{ state: 'failed', charged: 0 }])
  assert.partialDeepStrictEqual(wallet, [{ balance: 100, reserved: 0 }])
  assert.equal(bought, 0)
})
