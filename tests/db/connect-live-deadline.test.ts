// A paired installation waits 35 seconds in total, its hub up to 10 for the check and 35 for
// the purchase. The customer may give up first and still receives the paid values.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Challenge, ConnectEnvelope, Consent } from '@crawlfoundry/contracts/connect'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { connectAction, keywordOrderService } from '@crawlfoundry/core'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { fund, installation, profile } from '../connect-installation.ts'
import { connectSettings } from '../connect-profile.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { confirmation } from '../keyword-orders.ts'
import { metrics } from '../keyword-supplier.ts'
import { liveSupplier } from '../live-supplier.ts'

await test('a customer who gave up reads the values its hub stored, with one purchase and one charge', async (t) => {
  await using resources = new AsyncDisposableStack()
  const site = await installation(resources, 'connect-local')
  const cloud = await installation(resources, 'connect-cloud')
  const { org, a, owner } = site.fixture
  const settings = connectSettings(cloud.fixture.org)
  const relay = { ...settings.relay, epoch: cloud.epoch }
  const client = { ...settings.client, epoch: site.epoch, organizationId: org }
  // Neither side gets a substitute: both use the transport and deadlines of production.
  const hub = profile(relay)
  const peer = profile(client)
  assert.ok(hub.side === 'cloud' && peer.side === 'local')

  const calls: string[] = []
  let answered: Promise<unknown> = Promise.resolve()
  const relayed = async ({ body, headers }: ProviderRequest) => {
    const envelope = ConnectEnvelope.parse(JSON.parse(body ?? ''))
    const { action } = envelope.request.call
    calls.push(action)
    const reply = hub.relay(cloud.db, envelope, headers?.authorization ?? '')
    if (action === 'metrics') answered = reply
    return { after: 0, body: JSON.stringify(await reply) }
  }
  const { elapsed, purchases } = liveSupplier(t, (request) => {
    if (request.url.startsWith(relay.origin)) return relayed(request)
    return request.method === 'GET'
      ? { after: 9000, body: priceReply() }
      : { after: 30000, body: metrics(request, { cost: 0.01212 }) }
  })

  await site.sql.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const local = (command: Parameters<typeof connectAction>[4]) =>
    connectAction(site.db, site.admin, org, peer, command)
  const challenge = Challenge.parse(await local({ action: 'begin' }))
  const terms = Consent.parse({ ...challenge, dailyLimit: 7 })
  await connectAction(cloud.db, cloud.admin, cloud.fixture.org, hub, {
    action: 'approve',
    terms,
    confirmed: true,
  })
  await local({ action: 'activate', terms, confirmed: true })
  await fund(cloud.sql, cloud, terms.id, relay.agreement.reference)
  await local({ action: 'allocate', id: terms.id, dailyLimit: 5, confirmed: true })

  const orders = keywordOrderService(site.db, peer.rates)
  const quote = await orders.quote(site.actor, a, {
    kind: 'metrics',
    depth: null,
    fresh: false,
    targets: await site.add(['Tulpen']),
  })
  await orders.admit(site.actor, a, randomUUID(), confirmation(quote))
  const job = KeywordDelivery.parse({ id: quote.id, organizationId: org, workspaceId: a, v: 1 })
  const worker = await site.worker()
  const run = () => processKeywordOrder(worker, job, { rates: peer.rates, connect: peer })

  calls.length = 0
  const before = elapsed()
  // The check takes 9 seconds and the answer 30. The customer left after 35.
  assert.equal(await run(), 'acceptance_unknown')
  await answered
  assert.equal(elapsed() - before, 39000)
  const sales = await cloud.sql.query('SELECT state,charged FROM billing.connect_sale')
  assert.deepEqual(sales.rows, [{ state: 'completed', charged: 2 }])

  await site.sql.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [job.id])
  assert.equal(await run(), 'completed')
  assert.equal(await run(), null)
  assert.deepEqual(calls, ['metrics', 'status'])
  assert.equal(purchases().length, 1)
  const order = await site.sql.query('SELECT state,delivered FROM jobs.keyword_order WHERE id=$1', [
    job.id,
  ])
  assert.deepEqual(order.rows, [{ state: 'completed', delivered: 1 }])
  const receipts = await site.sql.query('SELECT order_id,charged FROM billing.connect_receipt')
  assert.deepEqual(receipts.rows, [{ order_id: job.id, charged: 2 }])
  const charges = await cloud.sql.query(
    "SELECT cents FROM billing.ledger_event WHERE source='connect' AND kind='capture'",
  )
  assert.deepEqual(charges.rows, [{ cents: 2 }])
})
