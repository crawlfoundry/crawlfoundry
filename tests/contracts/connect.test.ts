import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import {
  connectAction,
  connectTestClient,
  connectTestCloud,
  keywordOrderService,
} from '@crawlfoundry/core'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import { keywordWorker } from '@crawlfoundry/worker/run'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import { Challenge, Consent, RelayRequest, type MetricsRequest } from '@crawlfoundry/contracts/connect'
import { KeywordDelivery, KeywordOrders, OrderId } from '@crawlfoundry/contracts/keyword-orders'
import { Detail } from '@crawlfoundry/contracts/keywords'
import { local, type Local } from '../../tools/local.ts'
import { login, expectProblem } from '../client.ts'
import { ok } from '../features.ts'
import { confirmation, orderFixture } from '../keyword-orders.ts'

async function account(site: Local, person = 'owner') {
  const cookie = await login(site, person)
  const root = site.origin + '/api/v1/'
  return async (body: unknown, path = 'connect', team = site.fixture.org) => {
    const data = Dashboard.parse(await ok(await fetch(root + 'dashboard', { headers: { cookie } })))
    const org = data.directory?.organizations.find((row) => row.organizationId === team)
    return fetch(root + 'organizations/' + team + '/' + path, {
      method: 'POST',
      headers: {
        cookie,
        origin: site.origin,
        'Content-Type': 'application/json',
        'X-Crawl-Session': data.identity.session,
        'X-Crawl-Access': org?.accessRevision ?? 'missing',
      },
      body: JSON.stringify(path === 'change' ? { revision: org?.revision, change: body } : body),
    })
  }
}

// Cut the first TCP connection after the cloud has committed the charge.
async function interrupt(origin: string) {
  let purchase: MetricsRequest | undefined
  const relay = { offline: false, loseActivation: true }
  const calls: string[] = []
  const proxy = createServer((req, res) => {
    void (async () => {
      let body = ''
      for await (const part of req) body += String(part)
      const { call } = RelayRequest.parse((JSON.parse(body) as { request: unknown }).request)
      calls.push(call.action)
      if (relay.offline) {
        res.destroy()
        return
      }
      const upstream = await fetch(origin + '/api/v1/connect-test', {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: req.headers.authorization ?? '', 'content-type': 'application/json' },
        body,
      })
      const content = await upstream.text()
      if (call.action === 'redeem' && upstream.ok && relay.loseActivation) {
        relay.loseActivation = false
        res.destroy()
      } else if (call.action === 'metrics' && upstream.ok && !purchase) {
        purchase = call
        res.destroy()
      } else {
        res.writeHead(upstream.status, { 'content-type': 'application/json' })
        res.end(content)
      }
    })().catch(() => res.destroy())
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const address = proxy.address()
  assert.ok(address && typeof address !== 'string')
  return {
    calls,
    relay,
    purchase: () => purchase,
    origin: 'http://127.0.0.1:' + address.port,
    [Symbol.asyncDispose]: async () => {
      const closed = once(proxy, 'close')
      proxy.close()
      proxy.closeAllConnections()
      await closed
    },
  }
}

await test('two disposable installations approve one test relay, pay only in the cloud and recover a lost response by status', async (suite) => {
  const purchased: unknown[] = []
  const server = connectTestCloud((input) => {
    purchased.push(input)
    return Promise.resolve(
      input.phrases.map(() => ({
        volume: 9,
        difficulty: 13,
        competition: 49,
        cpc: { minor: 25, currency: 'EUR' },
        intent: 'commercial',
        trend: [{ month: '2026-03-01', volume: 10 }],
      })),
    )
  })
  await using cloud = await local({ worker: false, connectTest: server })
  await using links = await interrupt(cloud.origin)
  const client = connectTestClient(links.origin, server.publicKey)
  assert.throws(() => connectTestClient('https://outside.example', server.publicKey))
  await using site = await local({ worker: false, connectTest: client })
  assert.notEqual(site.epoch, cloud.epoch)
  assert.notEqual(new URL(site.urls.migrate).pathname, new URL(cloud.urls.migrate).pathname)
  await using t = await orderFixture(client.rates, site)
  const cash = new Client({ connectionString: cloud.urls.migrate })
  await cash.connect()
  try {
    await cash.query('UPDATE billing.wallet SET balance=100 WHERE organization_id=$1', [
      cloud.fixture.org,
    ])
    const buyer = await account(cloud)
    const operator = await account(site)
    await expectProblem(await operator({ action: 'begin' }), 403)
    await t.db.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
    const status = async () => KeywordOrders.parse(await ok(await t.user.call('keywords/orders')))
    assert.equal((await status()).enabled, false)
    const challenge = Challenge.parse(await ok(await operator({ action: 'begin' })))
    const terms = Consent.parse({ ...challenge, dailyLimit: 14 })
    const consent = { confirmed: true, terms }
    const approve = { ...consent, action: 'approve' }
    await expectProblem(await buyer({ ...approve, confirmed: false }), 400)
    await expectProblem(await buyer({ ...approve, password: 'private' }), 400)
    await expectProblem(
      await buyer({
        ...approve,
        terms: { ...terms, issuedAt: terms.issuedAt - 300001, expiresAt: terms.expiresAt - 300001 },
      }),
      409,
    )
    const clone = connectTestClient(cloud.origin, server.publicKey)
    await assert.rejects(clone.activate(terms, site.fixture.org))
    await expectProblem(await (await account(cloud, 'reader'))(approve), 403)
    await expectProblem(await buyer(approve, 'connect', cloud.fixture.foreignOrg), 403)
    assert.deepEqual(await ok(await buyer(approve)), terms)
    await expectProblem(await buyer(approve), 409)
    // A changed approval window must not consume the one-time cloud grant.
    assert.deepEqual(await ok(await operator({ action: 'begin' })), challenge)
    const calls = links.calls.length
    await expectProblem(
      await operator({
        ...consent,
        action: 'activate',
        terms: { ...terms, issuedAt: terms.issuedAt - 1, expiresAt: terms.expiresAt - 1 },
      }),
      409,
    )
    assert.equal(links.calls.length, calls)
    const activate = { ...consent, action: 'activate' }
    await expectProblem(await operator(activate), 503)
    assert.equal((await status()).enabled, false)
    const redemption = async () =>
      (
        await cash.query<{ redeemed_at: string | null }>(
          'SELECT redeemed_at FROM billing.connect_grant WHERE id=$1',
          [terms.id],
        )
      ).rows[0]?.redeemed_at
    const redeemedAt = await redemption()
    assert.ok(redeemedAt)
    await assert.rejects(client.activate(terms, site.fixture.foreignOrg))
    await expectProblem(await operator({ ...activate, terms: { ...terms, dailyLimit: 15 } }), 403)
    assert.deepEqual(await ok(await operator(activate)), terms)
    await expectProblem(await operator(activate), 403)
    assert.equal(await redemption(), redeemedAt)
    assert.equal(purchased.length, 0)
    assert.equal((await status()).enabled, true)
    const id = terms.id
    const rotate = Consent.parse(await ok(await operator({ action: 'rotate', id, confirmed: true })))
    assert.notEqual(rotate.keyHash, terms.keyHash)
    const balance = () => operator({ action: 'balance', id })
    assert.deepEqual(await ok(await balance()), { kind: 'balance', availableCents: 100 })
    await ok(await operator({ action: 'dailyLimit', maximumCents: 14 }, 'change'))
    const targets = await t.add(['Rosen', 'Tulpen'])
    const quote = await t.offer(targets)
    assert.equal(quote.channel, 'connect')
    assert.equal(quote.simulated, true)
    assert.equal(quote.maximumCents, 14)
    assert.equal(purchased.length, 0)
    const nonce = randomUUID()
    assert.equal((await t.order(quote, nonce)).status, 202)
    const job = KeywordDelivery.parse({
      id: quote.id,
      organizationId: quote.organizationId,
      workspaceId: quote.workspaceId,
      v: 1,
    })
    const source = { rates: client.rates, connect: client }
    const first = await t.worker()
    assert.equal(await processKeywordOrder(first, job, source), 'acceptance_unknown')
    assert.deepEqual(purchased, [{ market: 'DE', language: 'de', phrases: ['Rosen', 'Tulpen'] }])
    assert.deepEqual(await ok(await balance()), { kind: 'balance', availableCents: 86 })
    assert.equal((await t.order(quote, nonce)).status, 202)
    assert.equal((await t.db.query('SELECT FROM billing.connect_receipt')).rowCount, 0)
    await t.db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [quote.id])
    const replacement = await t.worker()
    assert.equal(await processKeywordOrder(replacement, job, source), 'completed')
    assert.deepEqual(links.calls.slice(-3), ['metrics', 'balance', 'status'])
    const recovered = (await status()).orders[0]
    assert.equal(recovered?.chargedCents, 14)
    assert.equal(recovered?.delivered, 2)
    assert.equal((await t.offer(targets.map((x) => ({ ...x, version: 1 })))).maximumCents, 0)
    assert.equal(
      Detail.parse(await ok(await t.user.call('keywords/' + targets[0]?.id))).entry.metrics?.value
        .volume,
      9,
    )
    const request = links.purchase()
    assert.ok(request)
    await assert.rejects(client.send({ ...request, maximumCents: 13 }))
    assert.equal((await client.send(request)).kind, 'settled')
    await assert.rejects(client.send({ ...request, phrases: ['Changed'] }))
    const refused = await client.send({ ...request, operation: OrderId.parse(randomUUID()) })
    assert.ok(
      refused.kind === 'settled' &&
        refused.receipt.state === 'denied' &&
        refused.receipt.chargedCents === 0,
    )
    assert.equal(purchased.length, 1)
    await expectProblem(await buyer({ action: 'dailyLimit', maximumCents: 13 }, 'change'), 409)
    await ok(await buyer({ action: 'dailyLimit', maximumCents: 14 }, 'change'))
    await expectProblem(await t.order(await t.offer(await t.add(['Viola']))), 409)
    const cloudEntries = await cash.query<{
      source: string
      kind: string
      cents: number
      source_id: string
    }>(
      'SELECT source,kind,cents,source_id FROM billing.ledger_event WHERE source IS NOT NULL ORDER BY kind',
    )
    const localProof = (
      await t.db.query<{ sale_id: string; charged: number; order_id: string }>(
        'SELECT sale_id,charged,order_id FROM billing.connect_receipt',
      )
    ).rows
    assert.deepEqual(localProof, [
      { sale_id: cloudEntries.rows[0]?.source_id, charged: 14, order_id: quote.id },
    ])
    await assert.rejects(t.db.query('UPDATE billing.connect_receipt SET charged=0'), { code: '55000' })
    assert.deepEqual(
      cloudEntries.rows,
      ['capture', 'reserve'].map((kind) => ({
        kind,
        source: 'connect',
        cents: 14,
        source_id: localProof[0]?.sale_id,
      })),
    )
    assert.equal((await t.db.query('SELECT FROM billing.ledger_event')).rowCount, 0)
    assert.deepEqual(
      (
        await t.db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
          site.fixture.org,
        ])
      ).rows,
      [{ balance: 0, reserved: 0 }],
    )
    assert.deepEqual(
      (
        await t.db.query(
          "SELECT b.period,consumed,reserved FROM billing.counter c JOIN billing.budget b ON b.id=c.budget WHERE b.unit='cents' AND b.kind='organization' ORDER BY b.period",
        )
      ).rows,
      // The daily limit and the default monthly limit count the same charge.
      [
        { period: 'daily', consumed: 14, reserved: 0 },
        { period: 'monthly', consumed: 14, reserved: 0 },
      ],
    )
    await ok(await operator({ action: 'dailyLimit', maximumCents: 28 }, 'change'))
    const queued = await t.offer(await t.add(['Lilac']))
    assert.equal((await t.order(queued)).status, 202)
    await cash.query("UPDATE billing.connect_sale SET sent_at=sent_at-86400001 WHERE state='completed'")
    await server.cleanup(cloud.db)
    assert.equal(
      (await cash.query('SELECT FROM billing.connect_sale WHERE result IS NOT NULL')).rowCount,
      0,
    )
    assert.equal(
      Detail.parse(await ok(await t.user.call('keywords/' + targets[0]?.id))).entry.metrics?.value
        .volume,
      9,
    )
    await ok(await buyer({ action: 'revoke', id, confirmed: true }))
    await expectProblem(await balance(), 403)
    const redacted = await client.send({ action: 'status', operation: request.operation })
    assert.ok(redacted.kind === 'settled' && redacted.values === null)
    assert.deepEqual(await ok(await operator({ action: 'revoke', id, confirmed: true })), {
      revoked: true,
      cloudConfirmed: true,
    })
    assert.equal((await status()).enabled, false)
    assert.equal(await processKeywordOrder(replacement, { ...job, id: queued.id }, source), 'blocked')
    assert.equal(purchased.length, 1)
    assert.equal(
      (await cash.query('SELECT FROM billing.connect_sale WHERE operation_id=$1', [queued.id])).rowCount,
      0,
    )
    assert.equal(
      Detail.parse(await ok(await t.user.call('keywords/' + targets[0]?.id))).entry.metrics,
      null,
    )

    await suite.test(
      'local revocation blocks a quoted purchase offline and retries without charging',
      async () => {
        const peer = connectTestClient(links.origin, server.publicKey)
        const terms = Consent.parse({ ...peer.challenge(site.fixture.org), dailyLimit: 14 })
        await ok(await buyer({ action: 'approve', terms, confirmed: true }))
        const { owner, org, a } = site.fixture
        const data = await t.user.dashboard()
        const team = data.directory?.organizations.find((row) => row.organizationId === org)
        const workspace = data.sites.find((row) => row.workspaceId === a)
        assert.ok(team && workspace)
        const admin = { ...owner, expectedAccess: team.accessRevision }
        const actor = { ...owner, expectedAccess: workspace.accessRevision }
        await connectAction(site.db, admin, org, peer, { action: 'activate', terms, confirmed: true })
        const revoke = () =>
          connectAction(site.db, admin, org, peer, { action: 'revoke', id: peer.id, confirmed: true })
        const orders = keywordOrderService(site.db, peer.rates)
        const quote = await orders.quote(actor, a, {
          kind: 'metrics',
          depth: null,
          fresh: false,
          targets: await t.add(['Iris']),
        })
        assert.equal(quote.maximumCents, 14)
        links.relay.offline = true
        assert.deepEqual(await revoke(), { revoked: true, cloudConfirmed: false })
        assert.equal(links.calls.at(-1), 'revoke')
        assert.equal((await orders.list(actor, a)).enabled, false)
        await assert.rejects(orders.admit(actor, a, randomUUID(), confirmation(quote)), {
          code: 'limit_reached',
        })
        links.relay.offline = false
        assert.deepEqual(await peer.send({ action: 'balance' }), { kind: 'balance', availableCents: 86 })
        assert.deepEqual(await revoke(), { revoked: true, cloudConfirmed: true })
        await assert.rejects(peer.send({ action: 'balance' }), { code: 'forbidden' })
        assert.equal(purchased.length, 1)
        assert.equal(
          (await cash.query("SELECT FROM billing.ledger_event WHERE source='connect'")).rowCount,
          2,
        )
        assert.equal((await t.db.query('SELECT FROM billing.ledger_event')).rowCount, 0)
      },
    )
  } finally {
    await cash.end()
  }
})

await test('the real queue holds cloud funds once and releases them if approval is revoked during retrieval', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let count = 0
  const server = connectTestCloud(async () => {
    count++
    entered.resolve()
    await release.promise
    return [
      {
        volume: 9,
        difficulty: 13,
        competition: 49,
        cpc: { minor: 25, currency: 'EUR' },
        intent: 'commercial',
        trend: [{ month: '2026-03-01', volume: 10 }],
      },
    ]
  })
  await using cloud = await local({ worker: false, connectTest: server })
  const client = connectTestClient(cloud.origin, server.publicKey)
  await using site = await local({ worker: false, connectTest: client })
  await using t = await orderFixture(client.rates, site)
  const cash = new Client({ connectionString: cloud.urls.migrate })
  await cash.connect()
  const stop = new AbortController()
  try {
    await cash.query('UPDATE billing.wallet SET balance=14 WHERE organization_id=$1', [
      cloud.fixture.org,
    ])
    await t.db.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
    const buyer = await account(cloud),
      operator = await account(site)
    const challenge = Challenge.parse(await ok(await operator({ action: 'begin' })))
    const terms = Consent.parse({ ...challenge, dailyLimit: 500 })
    const consent = { confirmed: true, terms }
    await ok(await buyer({ ...consent, action: 'approve' }))
    await ok(await operator({ ...consent, action: 'activate' }))
    const worker = await t.worker()
    await keywordWorker(worker, stop.signal, { rates: client.rates, connect: client })
    const targets = await t.add(['Rosen'])
    const quote = await t.offer(targets)
    assert.equal((await t.order(quote)).status, 202)
    await Promise.race([
      entered.promise,
      delay(15000, undefined, { ref: false }).then(() => assert.fail('Queue did not reach simulator')),
    ])
    const call: MetricsRequest = {
      action: 'metrics',
      phrases: ['Rosen'],
      market: 'DE',
      language: 'de',
      operation: quote.id,
      maximumCents: 14,
      priceVersion: 1,
    }
    const [same, other] = await Promise.all([
      client.send(call),
      client.send({ ...call, operation: OrderId.parse(randomUUID()) }),
    ])
    assert.equal(same.kind, 'pending')
    assert.ok(other.kind === 'settled' && other.receipt.state === 'denied')
    assert.equal(count, 1)
    const wallet = async () =>
      (
        await cash.query<{ balance: number; reserved: number }>(
          'SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1',
          [cloud.fixture.org],
        )
      ).rows
    assert.deepEqual(await wallet(), [{ balance: 14, reserved: 14 }])
    await ok(await buyer({ action: 'revoke', id: terms.id, confirmed: true }))
    release.resolve()
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      if (
        (await t.db.query('SELECT FROM billing.connect_receipt WHERE order_id=$1', [quote.id])).rowCount
      )
        break
      await delay(150)
    }
    const order = KeywordOrders.parse(await ok(await t.user.call('keywords/orders'))).orders[0]
    assert.equal(order?.state, 'failed')
    assert.equal(order.chargedCents, 0)
    assert.equal(order.delivered, 0)
    assert.deepEqual(await wallet(), [{ balance: 14, reserved: 0 }])
    assert.equal(
      (await cash.query("SELECT FROM billing.ledger_event WHERE kind='return' AND source='connect'"))
        .rowCount,
      1,
    )
    assert.equal((await cash.query("SELECT FROM billing.ledger_event WHERE kind='capture'")).rowCount, 0)
    assert.equal((await t.db.query('SELECT FROM billing.ledger_event')).rowCount, 0)
  } finally {
    stop.abort()
    release.resolve()
    await cash.end()
  }
})

await test('an abandoned paid dispatch returns its hold after 24 hours and cannot run again', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let count = 0
  const server = connectTestCloud(async () => {
    count++
    entered.resolve()
    await release.promise
    return []
  })
  await using cloud = await local({ worker: false, connectTest: server })
  const client = connectTestClient(cloud.origin, server.publicKey)
  const cash = new Client({ connectionString: cloud.urls.migrate })
  await cash.connect()
  try {
    await cash.query('UPDATE billing.wallet SET balance=14 WHERE organization_id=$1', [
      cloud.fixture.org,
    ])
    const buyer = await account(cloud)
    const terms = Consent.parse({ ...client.challenge(cloud.fixture.org), dailyLimit: 14 })
    await ok(await buyer({ action: 'approve', terms, confirmed: true }))
    await client.activate(terms, cloud.fixture.org)
    const call: MetricsRequest = {
      action: 'metrics',
      phrases: ['Rosen'],
      market: 'DE',
      language: 'de',
      operation: OrderId.parse(randomUUID()),
      maximumCents: 14,
      priceVersion: 1,
    }
    const inflight = client.send(call)
    await Promise.race([entered.promise, inflight.then(() => assert.fail('Expected a pending request'))])
    await cash.query("UPDATE billing.connect_sale SET sent_at=sent_at-86400001 WHERE state='sent'")
    await server.cleanup(cloud.db)
    await server.cleanup(cloud.db)
    release.resolve()
    const reply = await inflight
    assert.ok(reply.kind === 'settled' && reply.receipt.state === 'unresolved')
    assert.deepEqual(await client.send(call), reply)
    assert.equal(count, 1)
    assert.deepEqual(await client.send({ action: 'balance' }), { kind: 'balance', availableCents: 14 })
    assert.equal(
      (await cash.query("SELECT FROM billing.ledger_event WHERE kind='return' AND source='connect'"))
        .rowCount,
      1,
    )
  } finally {
    release.resolve()
    await cash.end()
  }
})
