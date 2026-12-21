import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { z } from 'zod'
import { serve } from '@hono/node-server'
import {
  Challenge,
  Consent,
  ConnectEnvelope,
  ConnectOverview,
  SignedReply,
  type ConnectProof,
} from '@crawlfoundry/contracts/connect'
import { KeywordOrders } from '@crawlfoundry/contracts/keyword-orders'
import type { Transport } from '@crawlfoundry/core/providers'
import { createApp } from '@crawlfoundry/server/app'
import { sessions } from '@crawlfoundry/server/auth'
import { secret } from '../../tools/postgres.ts'
import { expectProblem } from '../client.ts'
import { expireLease, simulatedSupplier } from '../cloud-metrics.ts'
import { fund, installation, profile } from '../connect-installation.ts'
import { connectSettings } from '../connect-profile.ts'
import { ok } from '../features.ts'
import { metricsSession, purchase } from '../metrics-session.ts'

const Request = z.strictObject({
  url: z.string(),
  method: z.literal('POST'),
  headers: z.record(z.string(), z.string()),
  body: z.string(),
})

async function runWorker(
  url: string,
  client: unknown,
  restart: boolean,
  relay: (request: z.infer<typeof Request>) => Promise<string>,
) {
  const nonce = randomUUID()
  const child = fork(new URL('../connect-restart-worker.ts', import.meta.url), [nonce], {
    env: { SystemRoot: process.env.SystemRoot },
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  })
  const signal = AbortSignal.timeout(45000)
  const exited = once(child, 'exit', { signal })
  let messages = 0
  child.on('message', () => {
    messages++
  })
  const receive = async () => {
    const message: unknown = (await Promise.race([once(child, 'message', { signal }), exited]))[0]
    assert.ok(message && typeof message === 'object', 'worker exited before its IPC checkpoint')
    return message
  }
  try {
    assert.ok(child.pid && child.pid !== process.pid)
    const identity = z.strictObject({ pid: z.literal(child.pid), nonce: z.literal(nonce) })
    identity.parse(await receive())
    child.send({ nonce, url, client })
    const { request } = identity.extend({ request: Request }).parse(await receive())
    const reply = await relay(request)
    if (restart) {
      child.send(reply)
      assert.equal((await exited)[0], 0, 'restarted worker must exit cleanly')
    } else {
      // Only this fork, identified over its private IPC channel. At this
      // point the cloud has committed and the worker has received no reply.
      assert.equal(child.exitCode, null)
      assert.ok(child.connected && child.kill('SIGKILL'))
      assert.notEqual((await exited)[0], 0)
    }
    assert.equal(messages, 2, 'each worker sends its handshake and exactly one relay request')
    return child.pid
  } finally {
    if (child.connected) child.disconnect()
    await exited
  }
}

// Exercise the real HTTP apps, including login, tenant checks and relay middleware.
// Only loopback TCP is used. As behind a TLS terminator, the original HTTPS host
// is forwarded here. Neither public TLS nor a real supplier or bank is tested.
async function connectApp(
  resources: AsyncDisposableStack,
  site: Awaited<ReturnType<typeof installation>>,
  origin: string,
  connect: ReturnType<typeof profile>,
  password: string,
) {
  const auth = await sessions(site.urls.auth, origin, secret(), site.epoch)
  resources.defer(() => auth.close())
  const service = await createApp({ db: site.db, auth, origin, connect, events: { listen: false } })
  resources.defer(() => service.close())
  const host = new URL(origin).host
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      request.headers.set('host', host)
      return service.app.fetch(request)
    },
  })
  await once(server, 'listening')
  resources.defer(async () => {
    const closed = once(server, 'close')
    server.close()
    await closed
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const request = (path: string, init: RequestInit) =>
    fetch('http://127.0.0.1:' + address.port + '/api/v1/' + path, { ...init, redirect: 'error' })
  const login = (person: 'owner' | 'editor') =>
    metricsSession(request, site.fixture, origin, password, person)
  return { request, ...(await login('owner')), editor: () => login('editor') }
}

await test('authenticated Connect purchase recovers by signed status after worker process death', async () => {
  await using resources = new AsyncDisposableStack()
  const password = secret()
  const site = await installation(resources, 'connect-local', password)
  const cloud = await installation(resources, 'connect-cloud', password)
  const { org, a, owner } = site.fixture
  const config = connectSettings(cloud.fixture.org)
  const client = { ...config.client, epoch: site.epoch, organizationId: org }
  const relay = { ...config.relay, epoch: cloud.epoch }
  const requests: string[] = []
  const server = profile(
    relay,
    simulatedSupplier(requests, () => assert.fail('unexpected supplier interruption')),
  )
  assert.ok(server.side === 'cloud')
  const buyer = await connectApp(resources, cloud, relay.origin, server, password)
  const relayActions: string[] = []
  let intercept: 'tamper' | 'operator-loss' | undefined
  const send: Transport = async (request) => {
    assert.equal(request.url, relay.origin + '/api/v1/connect')
    const { call } = ConnectEnvelope.parse(JSON.parse(request.body ?? '')).request
    relayActions.push(call.action)
    const response = await buyer.request('connect', {
      method: 'POST',
      headers: request.headers ?? {},
      body: request.body ?? '',
    })
    assert.equal(response.status, 200)
    const reply = await response.text()
    if (call.action === 'balance-status') {
      if (intercept === 'tamper') return reply.replace(/"availableCents":\d+/, '"availableCents":999')
      if (intercept === 'operator-loss')
        await site.sql.query('UPDATE app.installation SET operator_id=NULL')
    }
    return reply
  }
  const peer = profile(client, send)
  assert.ok(peer.side === 'local')
  await site.sql.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const local = await connectApp(resources, site, client.origin, peer, password)
  const { manage, keywords } = local
  const inspect = { action: 'overview' } as const
  const refresh = { ...inspect, refreshBalance: true }
  const view = async () => ConnectOverview.parse(await manage(inspect))
  const fresh = async () => ConnectOverview.parse(await manage(refresh))
  for (const [app, f] of [
    [local, site.fixture],
    [buyer, cloud.fixture],
  ] as const) {
    await expectProblem(await app.command(inspect, f.foreignOrg), 403)
    await expectProblem(await app.command(inspect, f.org, 'stale'), 403)
    await expectProblem(await app.command(refresh), 403)
  }
  assert.partialDeepStrictEqual(await view(), {
    scope: 'operator',
    organizationId: org,
    installation: site.epoch,
    state: 'unpaired',
    steps: ['begin'],
    localDailyLimitCents: null,
    cloudDailyLimitCents: null,
    cloudBalance: null,
    service: 'keyword-metrics',
    disclosure: { recipient: 'crawl-foundry-cloud', supplier: 'dataforseo' },
  })
  assert.partialDeepStrictEqual(await buyer.manage(inspect), {
    scope: 'cloud',
    organizationId: cloud.fixture.org,
    installation: null,
    state: 'unselected',
    steps: ['approve'],
  })
  assert.deepEqual(relayActions, [])
  const start = Challenge.parse(await manage({ action: 'begin' }))
  assert.equal(start.service, 'keyword-metrics')
  assert.equal(start.priceVersion, client.priceVersion)
  assert.equal(start.installation, site.epoch)
  const terms = Consent.parse({ ...start, dailyLimit: 7 })
  assert.partialDeepStrictEqual(await view(), {
    state: 'issued',
    redeemUntil: start.issuedAt + 300000,
    cloudDailyLimitCents: null,
    localRemainingCents: null,
    priceVersion: start.priceVersion,
  })
  const selected = { ...inspect, id: terms.id }
  await expectProblem(await buyer.command(selected), 403)
  assert.deepEqual(await buyer.manage({ action: 'approve', terms, confirmed: true }), terms)
  assert.partialDeepStrictEqual(await buyer.manage(selected), {
    state: 'approved',
    installation: site.epoch,
    cloudDailyLimitCents: 7,
    localDailyLimitCents: null,
  })
  assert.deepEqual(relayActions, [])
  assert.deepEqual(await manage({ action: 'activate', terms, confirmed: true }), terms)
  assert.partialDeepStrictEqual(await buyer.manage(selected), { state: 'blocked', blockedBy: 'license' })
  assert.equal((await fresh()).cloudBalance?.availableCents, 0)
  await fund(cloud.sql, cloud, terms.id, relay.agreement.reference)
  assert.partialDeepStrictEqual(await buyer.manage(selected), { state: 'active', blockedBy: null })
  assert.deepEqual(await manage({ action: 'allocate', id: terms.id, dailyLimit: 5, confirmed: true }), {
    id: terms.id,
    organizationId: org,
    dailyLimit: 5,
  })
  const snapshot = await view()
  assert.partialDeepStrictEqual(snapshot, {
    state: 'active',
    localDailyLimitCents: 5,
    localRemainingCents: 5,
    cloudDailyLimitCents: 7,
    cloudBalance: null,
  })
  assert.ok(snapshot.steps.includes('balance'))
  for (const hidden of [
    cloud.fixture.org,
    relay.account.login,
    relay.origin,
    terms.keyHash,
    relay.agreement.reference,
  ])
    assert.ok(!JSON.stringify(snapshot).includes(hidden))
  assert.deepEqual(relayActions, ['redeem', 'balance-status'])
  const confirmed = (await fresh()).cloudBalance
  assert.ok(confirmed && confirmed.checkedAt >= snapshot.checkedAt && confirmed.availableCents === 100)
  assert.equal((await view()).cloudBalance, null)
  assert.deepEqual(relayActions, ['redeem', 'balance-status', 'balance-status'])
  for (const app of [local, buyer]) {
    const member = await app.editor()
    await expectProblem(await member.command(inspect), 403)
    await expectProblem(await member.command(refresh), 403)
  }
  assert.deepEqual(relayActions, ['redeem', 'balance-status', 'balance-status'])
  const balance = () => manage({ action: 'balance', id: terms.id })
  assert.deepEqual(await balance(), { kind: 'balance', availableCents: 100 })
  const { quote, queued, replay, detail, cached } = await purchase(local, 'Tulpen', 'connect')
  const price = {
    organizationId: org,
    workspaceId: a,
    channel: 'connect',
    simulated: false,
    maximumCents: 2,
    priceVersion: terms.priceVersion,
  }
  assert.partialDeepStrictEqual(quote, { ...price, externalUsd: null })
  assert.equal(quote.availability?.reason, null)
  assert.ok(quote.expiresAt > Date.now())
  assert.partialDeepStrictEqual(queued, { ...price, id: quote.id, state: 'queued' })
  assert.deepEqual(requests, [])

  const postings = async () =>
    (
      await cloud.sql.query<{ kind: string; cents: number; organization_id: string }>(
        "SELECT kind,cents,organization_id FROM billing.ledger_event WHERE source='connect' ORDER BY kind",
      )
    ).rows
  const expected = [
    { kind: 'capture', cents: 2, organization_id: cloud.fixture.org },
    { kind: 'reserve', cents: 2, organization_id: cloud.fixture.org },
  ]
  let proof: ConnectProof | undefined
  const worker = (restart: boolean) =>
    runWorker(site.urls.worker, client, restart, async (request) => {
      const { call } = ConnectEnvelope.parse(JSON.parse(request.body)).request
      assert.equal(call.action, restart ? 'status' : 'metrics')
      assert.ok('operation' in call && call.operation === quote.id)
      const raw = await send(request)
      const { reply } = SignedReply.parse(JSON.parse(raw))
      assert.ok(reply.kind === 'settled' && reply.receipt.state === 'completed')
      assert.equal(reply.receipt.operation, quote.id)
      assert.equal(reply.receipt.chargedCents, 2)
      assert.equal(reply.receipt.costUsd, '0.01212')
      assert.ok(reply.receipt.supplierTask)
      if (!restart) proof = reply.receipt
      else assert.deepEqual(reply.receipt, proof)
      assert.deepEqual(await postings(), expected)
      return raw
    })
  const first = await worker(false)
  assert.ok(proof)
  assert.partialDeepStrictEqual(await replay(), { id: quote.id, state: 'acceptance_unknown' })
  assert.equal((await site.sql.query('SELECT FROM billing.connect_receipt')).rowCount, 0)
  await expireLease(site.sql, quote.id)
  assert.notEqual(await worker(true), first)
  const status = KeywordOrders.parse(await ok(await keywords('orders')))
  assert.equal(status.orders.length, 1)
  assert.partialDeepStrictEqual(status.orders[0], {
    ...price,
    id: quote.id,
    state: 'completed',
    delivered: 1,
    chargedCents: 2,
  })
  const entry = await detail()
  assert.equal(entry.metrics?.value.volume, 40)
  assert.equal((await cached()).maximumCents, 0)
  assert.partialDeepStrictEqual(await fresh(), {
    localDailyLimitCents: 5,
    localRemainingCents: 3,
    cloudDailyLimitCents: 7,
    cloudBalance: { availableCents: 98 },
  })
  assert.deepEqual(requests, [
    '/v3/appendix/user_data',
    '/v3/dataforseo_labs/google/keyword_overview/live',
  ])
  assert.deepEqual(await postings(), expected)
  assert.deepEqual(await balance(), { kind: 'balance', availableCents: 98 })
  assert.equal((await site.sql.query('SELECT FROM billing.ledger_event')).rowCount, 0)
  assert.equal(
    (await site.sql.query('SELECT FROM data.keyword_reading WHERE order_id=$1', [quote.id])).rowCount,
    1,
  )
  assert.deepEqual(
    (await site.sql.query('SELECT order_id,sale_id,charged FROM billing.connect_receipt')).rows,
    [{ order_id: quote.id, sale_id: proof.saleId, charged: 2 }],
  )
  assert.deepEqual(
    (
      await site.sql.query(
        'SELECT state,generation FROM jobs.keyword_order WHERE id=$1 AND settled_at IS NOT NULL',
        [quote.id],
      )
    ).rows,
    [{ state: 'completed', generation: 2 }],
  )
  intercept = 'tamper'
  await expectProblem(await local.command(refresh), 403)
  intercept = 'operator-loss'
  await expectProblem(await local.command(refresh), 403)
  await expectProblem(await local.command(inspect), 403)
  intercept = undefined
  await site.sql.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  // Diverge only the disposable projection from its book. An unproven amount
  // cannot be reported as either zero or the last successful balance.
  await cloud.sql.query('UPDATE billing.wallet SET balance=balance+1 WHERE organization_id=$1', [
    cloud.fixture.org,
  ])
  assert.equal((await fresh()).cloudBalance?.availableCents, null)
  await buyer.manage({ action: 'revoke', id: terms.id, confirmed: true })
  assert.partialDeepStrictEqual(await buyer.manage(selected), { state: 'blocked', blockedBy: 'revoked' })
  assert.deepEqual(await postings(), expected)
})
