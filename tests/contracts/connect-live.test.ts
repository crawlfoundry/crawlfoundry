import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { connectSettings as settings } from '../connect-profile.ts'
import {
  recordSupplierContract,
  revokeSupplierContract,
} from '../../packages/database/src/supplier-contract.ts'
import { rankingService } from '@crawlfoundry/core/rankings'
import { ProviderError } from '../../packages/core/src/fault.ts'
import { test } from 'node:test'
import {
  connectAction,
  addReading,
  keyword,
  keywordOrderService,
  mountedConnect,
  dashboard,
  connectTestCloud,
  headerBalanceService,
} from '@crawlfoundry/core'
import { connect } from '@crawlfoundry/database'
import { maintain, requireKeywordIdle } from '@crawlfoundry/database/operator'
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkedSource, processKeywordOrder } from '@crawlfoundry/core/worker'
import type { Transport } from '@crawlfoundry/core/providers'
import {
  Challenge,
  Consent,
  ConnectEnvelope,
  ConnectOverview,
  type MetricsRequest,
} from '@crawlfoundry/contracts/connect'
import { KeywordDelivery, OrderId } from '@crawlfoundry/contracts/keyword-orders'
import { configuredConnect } from '../../packages/core/src/connect-live.ts'
import { connectRoutes } from '../../apps/server/src/routes/connect-test.ts'
import { profile, installation, fund } from '../connect-installation.ts'
import { confirmation } from '../keyword-orders.ts'
import { simulatedSupplier } from '../cloud-metrics.ts'

await test('live profiles bind agreement, installation, payer, account, HTTPS peer and signing key', () => {
  const { client, relay } = settings()
  assert.throws(() => profile({ ...relay, cloudLoginHash: relay.approvedLoginHash }))
  assert.throws(() => profile({ ...relay, sharedLogin: true }))
  assert.doesNotThrow(() =>
    profile({ ...relay, sharedLogin: true, cloudLoginHash: relay.approvedLoginHash }),
  )
  assert.throws(() => profile({ ...relay, account: { ...relay.account, login: 'other@example.org' } }))
  assert.throws(() =>
    profile({ ...relay, agreement: { ...relay.agreement, validUntil: Date.now() - 1 } }),
  )
  assert.throws(() => profile({ ...client, priceVersion: 1 }))
  assert.throws(() => profile({ ...client, relayOrigin: 'http://outside.example.org' }))
  assert.throws(() => configuredConnect(client, client.id, client.origin, randomUUID()))
  assert.throws(() =>
    configuredConnect({ ...client, account: relay.account }, client.id, client.origin, client.epoch),
  )
  const peer = profile(client)
  assert.ok(peer.side === 'local')
  assert.throws(() => checkedSource({ rates: peer.rates, connect: { ...peer } }))
  assert.throws(() => checkedSource({ rates: { ...peer.rates, simulated: true }, connect: peer }))
})

await test('the mounted profile is opt-in and rejects a conflicting market source or changed epoch', async () => {
  const { client } = settings()
  const directory = await mkdtemp(join(tmpdir(), 'cf-connect-'))
  const path = join(directory, 'connect')
  const env = { CF_CONNECT_PROFILE: client.id }
  try {
    await writeFile(path, JSON.stringify(client), { mode: 0o600 })
    assert.equal(await mountedConnect({}, client.origin, client.epoch, directory), undefined)
    const mounted = await mountedConnect(env, client.origin, client.epoch, directory)
    assert.ok(mounted?.side === 'local' && !mounted.simulated)
    const restarted = profile(client)
    assert.ok(restarted.side === 'local' && restarted.id === mounted.id)
    for (const other of [
      profile({ ...client, organizationId: randomUUID() }),
      profile({ ...client, payer: randomUUID() }),
      profile({ ...client, priceVersion: 3 }),
    ])
      assert.ok(other.side === 'local' && other.id !== mounted.id)
    await assert.rejects(
      mountedConnect({ ...env, CF_MARKET_MODE: 'installation' }, client.origin, client.epoch, directory),
    )
    await assert.rejects(mountedConnect(env, client.origin, randomUUID(), directory))
  } finally {
    await unlink(path)
    await rmdir(directory)
  }
})

await test('live Connect settles once, signs status after restart and records actual cost in a separate payer ledger', async (context) => {
  await using resources = new AsyncDisposableStack()
  const site = await installation(resources, 'connect-local')
  const cloud = await installation(resources, 'connect-cloud')
  const config = settings(cloud.fixture.org)
  const relay = { ...config.relay, epoch: cloud.epoch }
  const client = { ...config.client, epoch: site.epoch, organizationId: site.fixture.org }
  const { admin: buyer } = cloud
  const { admin, actor } = site
  const requests: string[] = []
  let crash = false
  const supplier = simulatedSupplier(requests, () => {
    crash = true
  })
  const server = profile(relay, supplier)
  assert.ok(server.side === 'cloud')
  const routes = connectRoutes(
    {
      db: {
        ...cloud.db,
        entry: (run) => {
          if (crash) {
            crash = false
            return Promise.reject(new Error('Relay stopped before settlement'))
          }
          return cloud.db.entry(run)
        },
      },
      actor: () => Promise.resolve(buyer),
    },
    server,
  )
  routes.onError((_error, c) => c.json({ error: 'denied' }, 403))
  const calls: string[] = []
  let mode: 'online' | 'offline' | 'tampered' = 'online'
  let checks = 0
  let loseApproval = true
  let removeOperator = false
  let purchase: MetricsRequest | undefined
  const transport: Transport = async (req) => {
    assert.equal(req.url, relay.origin + '/api/v1/connect')
    const body = req.body ?? ''
    const { call } = ConnectEnvelope.parse(JSON.parse(body)).request
    if (call.action === 'keyword-access') {
      checks++
      assert.deepEqual(call, { action: 'keyword-access' })
      if (mode === 'offline') throw new ProviderError('unavailable')
    } else if (call.action === 'agent-models' && mode === 'offline')
      throw new ProviderError('unavailable')
    else calls.push(call.action)
    const result = await routes.request(req.url, { method: 'POST', headers: req.headers ?? {}, body })
    if (!result.ok) throw new Error('Rejected request')
    const data = await result.text()
    if (call.action === 'keyword-access' && mode === 'tampered')
      return data.replace(/"checkedAt":\d+/, '"checkedAt":1')
    if (call.action === 'redeem' && loseApproval) {
      loseApproval = false
      throw new Error('Lost activation response')
    }
    if (call.action === 'redeem' && removeOperator)
      await site.sql.query('UPDATE app.installation SET operator_id=NULL')
    if (call.action === 'metrics' && !purchase) {
      purchase = call
      throw new Error('Lost paid reply')
    }
    if (call.action === 'metrics' && interruptLocal) {
      interruptLocal = false
      throw new Error('Lost second organization reply')
    }
    return data
  }
  let interruptLocal = false
  const peer = profile(client, transport)
  assert.ok(peer.side === 'local')
  const cash = cloud.sql
  const checkStatus = async (approved: boolean, pending: number) => {
    const status = await maintain(cloud.urls.migrate, cloud.epoch, { action: 'status' })
    assert.partialDeepStrictEqual(status, {
      connect: { direct: false, pending, approved, simulation: false },
    })
  }
  await checkStatus(false, 0)
  await site.sql.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  const { org, a } = site.fixture
  const orders = keywordOrderService(site.db, peer.rates)
  const first = Challenge.parse(await connectAction(site.db, admin, org, peer, { action: 'begin' }))
  const oldTerms = Consent.parse({ ...first, dailyLimit: 5 })
  await connectAction(cloud.db, buyer, cloud.fixture.org, server, {
    action: 'approve',
    terms: oldTerms,
    confirmed: true,
  })
  for (const sql of [site.sql, cloud.sql])
    await sql.query(
      'UPDATE billing.connect_grant SET issued_at=issued_at-300001,expires_at=expires_at-300001 WHERE id=$1',
      [first.id],
    )
  await assert.rejects(
    connectAction(site.db, admin, org, peer, { action: 'activate', terms: oldTerms, confirmed: true }),
  )
  const challenge = Challenge.parse(await connectAction(site.db, admin, org, peer, { action: 'begin' }))
  assert.ok(challenge.issuedAt > first.issuedAt)
  assert.equal(challenge.service, 'keyword-metrics')
  const terms = Consent.parse({ ...challenge, dailyLimit: 7 })
  const approve = { action: 'approve', terms, confirmed: true } as const
  const simulated = connectTestCloud(() => Promise.resolve(null))
  const sample = {
    ...approve,
    terms: { ...terms, priceVersion: 1, service: 'keyword-metrics-test' } as const,
  }
  await assert.rejects(connectAction(cloud.db, buyer, cloud.fixture.org, simulated, sample))
  await assert.rejects(connectAction(cloud.db, buyer, cloud.fixture.foreignOrg, server, approve))
  await connectAction(cloud.db, buyer, cloud.fixture.org, server, approve)
  await checkStatus(true, 0)
  await connectAction(cloud.db, buyer, cloud.fixture.org, server, approve)
  const changedTerms = profile(
    { ...relay, agreement: { ...relay.agreement, reference: randomUUID() } },
    supplier,
  )
  await assert.rejects(connectAction(cloud.db, buyer, cloud.fixture.org, changedTerms, approve))
  assert.equal((await orders.list(actor, a)).enabled, false)
  const afterApproval = profile(client, transport)
  assert.deepEqual(
    await connectAction(site.db, admin, org, afterApproval, { action: 'begin' }),
    challenge,
  )
  const activate = { action: 'activate', terms, confirmed: true } as const
  await assert.rejects(connectAction(site.db, admin, org, afterApproval, activate), {
    code: 'unavailable',
  })
  const redeemed = async () =>
    (
      await cloud.sql.query<{ redeemed_at: string }>(
        'SELECT redeemed_at FROM billing.connect_grant WHERE id=$1',
        [terms.id],
      )
    ).rows[0]?.redeemed_at
  const original = await redeemed()
  assert.ok(original)
  assert.equal((await orders.list(actor, a)).enabled, false)
  removeOperator = true
  await assert.rejects(connectAction(site.db, admin, org, profile(client, transport), activate))
  assert.equal((await orders.list(actor, a)).enabled, false)
  const beforeDenied = calls.length
  await assert.rejects(connectAction(site.db, admin, org, profile(client, transport), activate))
  assert.equal(calls.length, beforeDenied)
  removeOperator = false
  await site.sql.query('UPDATE app.installation SET operator_id=$1', [site.fixture.owner.subject])
  for (const installed of [profile(client, transport), profile(client, transport)])
    assert.deepEqual(await connectAction(site.db, admin, org, installed, activate), terms)
  assert.equal(await redeemed(), original)
  await assert.rejects(
    connectAction(site.db, admin, org, peer, { ...activate, terms: { ...terms, dailyLimit: 6 } }),
  )
  assert.equal(
    (await site.sql.query('SELECT FROM billing.connect_grant WHERE redeemed_at IS NOT NULL')).rowCount,
    1,
  )
  assert.deepEqual(await peer.send({ action: 'balance' }), { kind: 'balance', availableCents: 0 })
  const contract = await fund(cash, cloud, terms.id, relay.agreement.reference)
  await connectAction(site.db, admin, org, peer, {
    action: 'allocate',
    id: terms.id,
    dailyLimit: 5,
    confirmed: true,
  })
  assert.deepEqual(await peer.send({ action: 'balance' }), { kind: 'balance', availableCents: 100 })
  // The signing context stays identical when only the private supplier
  // login changes. The relay must not expose the prior account's balance.
  const login = 'replacement@example.org'
  const swapped = profile(
    {
      ...relay,
      account: { ...relay.account, login },
      approvedLoginHash: createHash('sha256').update(login).digest('hex'),
    },
    supplier,
  )
  assert.ok(swapped.side === 'cloud')
  const changedAccount = profile(client, async (request) => {
    const body = ConnectEnvelope.parse(JSON.parse(request.body ?? ''))
    return JSON.stringify(await swapped.relay(cloud.db, body, request.headers?.authorization ?? ''))
  })
  assert.ok(changedAccount.side === 'local')
  for (const action of ['balance', 'balance-status'] as const)
    await assert.rejects(changedAccount.send({ action }))
  await assert.rejects(
    connectAction(cloud.db, buyer, cloud.fixture.org, swapped, { action: 'overview', id: terms.id }),
    { code: 'forbidden' },
  )
  calls.length = 0
  const targets = await site.add(['Tulpen'])
  const quote = await orders.quote(actor, a, { kind: 'metrics', depth: null, fresh: false, targets })
  assert.equal(quote.channel, 'connect')
  assert.equal(quote.simulated, false)
  assert.equal(quote.maximumCents, 2)
  assert.equal(quote.externalUsd, null)
  assert.equal(requests.length, 0)
  await orders.admit(actor, a, randomUUID(), confirmation(quote))
  const job = KeywordDelivery.parse({ id: quote.id, organizationId: org, workspaceId: a, v: 1 })
  const worker = await site.worker()
  assert.equal(
    await processKeywordOrder(worker, job, { rates: peer.rates, connect: peer }),
    'acceptance_unknown',
  )
  assert.ok(purchase)
  await site.sql.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [job.id])
  const replacement = profile(client, transport)
  assert.ok(replacement.side === 'local')
  assert.equal(
    await processKeywordOrder(await site.worker(), job, {
      rates: replacement.rates,
      connect: replacement,
    }),
    'completed',
  )
  assert.deepEqual(calls, ['metrics', 'status'])
  assert.deepEqual(await replacement.send({ action: 'balance' }), {
    kind: 'balance',
    availableCents: 98,
  })
  const replay = await replacement.send(purchase)
  assert.ok(replay.kind === 'settled' && replay.receipt.state === 'completed')
  assert.equal(replay.receipt.costUsd, '0.01212')
  assert.equal(replay.receipt.chargedCents, 2)
  assert.ok(replay.receipt.supplierTask)
  assert.equal(replay.values?.[0]?.volume, 40)
  await assert.rejects(peer.send({ ...purchase, phrases: ['Rosen'] }))
  assert.deepEqual(requests, [
    '/v3/appendix/user_data',
    '/v3/dataforseo_labs/google/keyword_overview/live',
  ])
  assert.equal((await site.sql.query('SELECT FROM billing.ledger_event')).rowCount, 0)
  assert.deepEqual(
    (await site.sql.query('SELECT order_id,sale_id,charged FROM billing.connect_receipt')).rows,
    [{ order_id: quote.id, sale_id: replay.receipt.saleId, charged: 2 }],
  )
  const ledger = await cash.query(
    "SELECT kind,organization_id,cents FROM billing.ledger_event WHERE source='connect' ORDER BY kind",
  )
  assert.deepEqual(
    ledger.rows,
    ['capture', 'reserve'].map((kind) => ({ kind, organization_id: cloud.fixture.org, cents: 2 })),
  )
  const absent = { ...purchase, operation: OrderId.parse(randomUUID()), phrases: ['verlust'] }
  const lost = await replacement.send(absent)
  assert.ok(lost.kind === 'settled' && lost.receipt.state === 'failed')
  assert.equal(lost.receipt.chargedCents, 0)
  assert.equal(lost.receipt.costUsd, '0.01212')
  assert.ok(lost.receipt.supplierTask)
  assert.deepEqual(await replacement.send(absent), lost)
  assert.deepEqual(requests.slice(2), [
    '/v3/appendix/user_data',
    '/v3/dataforseo_labs/google/keyword_overview/live',
    '/v3/dataforseo_labs/id_list',
  ])
  const interrupted = { ...purchase, operation: OrderId.parse(randomUUID()), phrases: ['abbruch'] }
  await assert.rejects(replacement.send(interrupted))
  const [unsettled] = (
    await cash.query<{ id: string; supplier_tag: string }>(
      "UPDATE billing.connect_sale SET next_review_at=1 WHERE operation_id=$1 AND state='sent' RETURNING id,supplier_tag",
      [interrupted.operation],
    )
  ).rows
  assert.ok(unsettled?.supplier_tag)
  await checkStatus(true, 1)
  const inconsistent = {
    supplierTag: unsettled.supplier_tag,
    supplierTask: randomUUID(),
    costUsd: '0.01212',
    actualCents: 2,
    chargedCents: 2,
    delivered: 1,
    values: [null],
  }
  await assert.rejects(cloud.db.entry((tx) => connect.finish(tx, unsettled.id, inconsistent)))
  const observation = { ...replay.values?.[0] }
  await assert.rejects(
    cloud.db.entry((tx) =>
      connect.finish(tx, unsettled.id, { ...inconsistent, values: [observation], chargedCents: 1 }),
    ),
  )
  await assert.rejects(
    cloud.db.entry((tx) =>
      connect.finish(tx, unsettled.id, { ...inconsistent, values: [observation], supplierTask: null }),
    ),
  )
  // Returning the payer's reservation does not settle a missing supplier invoice.
  await cloud.db.entry((tx) => connect.finish(tx, unsettled.id, null))
  const pending = await replacement.send({ action: 'status', operation: interrupted.operation })
  assert.ok(pending.kind === 'settled' && pending.receipt.state === 'unresolved')
  assert.equal(pending.receipt.chargedCents, 0)
  assert.equal(pending.receipt.costUsd, null)
  assert.partialDeepStrictEqual(await maintain(cloud.urls.migrate, cloud.epoch, { action: 'status' }), {
    pending: 1,
    reserved: '0',
    connect: { pending: 1 },
  })
  await assert.rejects(
    maintain(cloud.urls.migrate, cloud.epoch, { action: 'recovery-roles', targetEpoch: randomUUID() }),
    /pending Connect sales/,
  )
  const restarted = profile(relay, supplier)
  assert.ok(restarted.side === 'cloud')
  await restarted.cleanup(cloud.db)
  await restarted.cleanup(cloud.db)
  const recovered = await replacement.send({ action: 'status', operation: interrupted.operation })
  assert.ok(recovered.kind === 'settled' && recovered.receipt.state === 'failed')
  assert.equal(recovered.receipt.costUsd, '0.01212')
  assert.equal(recovered.receipt.settledAt, pending.receipt.settledAt)
  assert.equal(recovered.receipt.chargedCents, 0)
  assert.ok(recovered.receipt.supplierTask)
  await checkStatus(true, 0)
  await requireKeywordIdle(cash)
  assert.deepEqual(await peer.send(interrupted), recovered)
  assert.deepEqual(requests.slice(5), [
    '/v3/appendix/user_data',
    '/v3/dataforseo_labs/google/keyword_overview/live',
    '/v3/dataforseo_labs/id_list',
  ])
  assert.deepEqual(await replacement.send({ action: 'balance' }), {
    kind: 'balance',
    availableCents: 98,
  })
  const part = await orders.quote(actor, a, {
    kind: 'metrics',
    depth: null,
    fresh: false,
    targets: await site.add(Array.from({ length: 20 }, (_, i) => 'pflanze ' + i)),
  })
  assert.equal(part.maximumCents, 3)
  await orders.admit(actor, a, randomUUID(), confirmation(part))
  assert.equal(
    await processKeywordOrder(worker, { ...job, id: part.id }, { rates: peer.rates, connect: peer }),
    'partial',
  )
  const proof = await replacement.send({ action: 'status', operation: part.id })
  assert.ok(proof.kind === 'settled' && proof.receipt.state === 'completed')
  assert.equal(proof.receipt.delivered, 19)
  assert.equal(proof.receipt.chargedCents, 2)
  assert.deepEqual(
    (
      await site.sql.query(
        'SELECT supplier_task,delivered,charged,cost_usd FROM billing.connect_receipt WHERE order_id=$1',
        [part.id],
      )
    ).rows,
    [{ supplier_task: proof.receipt.supplierTask, delivered: 19, charged: 2, cost_usd: '0.01428' }],
  )
  assert.deepEqual(await replacement.send({ action: 'balance' }), {
    kind: 'balance',
    availableCents: 96,
  })
  assert.equal(requests.length, 10)
  interruptLocal = true
  await localOrganizations(site, peer, calls)
  assert.deepEqual(await peer.send({ action: 'balance' }), { kind: 'balance', availableCents: 94 })
  const denied = await peer.send({ ...purchase, operation: OrderId.parse(randomUUID()) })
  assert.ok(denied.kind === 'settled' && denied.receipt.state === 'denied')
  const entries = await cash.query(
    "SELECT kind,cents FROM billing.ledger_event WHERE source='connect' AND source_id=$1 ORDER BY kind",
    [proof.receipt.saleId],
  )
  assert.deepEqual(entries.rows, [
    { kind: 'capture', cents: 2 },
    { kind: 'reserve', cents: 3 },
    { kind: 'return', cents: 1 },
  ])
  assert.equal(requests.length, 12)
  assert.equal((await site.sql.query('SELECT FROM billing.ledger_event')).rowCount, 0)
  const reuse = () =>
    orders.quote(actor, a, {
      kind: 'metrics',
      depth: null,
      fresh: false,
      targets: targets.map((row) => ({ ...row, version: 1 })),
    })
  assert.equal((await reuse()).maximumCents, 0)
  const [retained] = targets
  assert.ok(retained)
  const read = async () =>
    (await keyword(orders.db, actor, a, retained.id)).entry.metrics?.value.volume ?? null
  const measured = (await keyword(orders.db, actor, a, retained.id)).entry.metrics
  assert.ok(measured)
  const rankings = rankingService(site.db, peer.rates)
  const date = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
  const download = () =>
    rankings.exportCsv(actor, a, { period: { from: date(13), to: date(0) }, filter: {}, sort: 'phrase' })
  const before = checks
  assert.deepEqual(await Promise.all([read(), read()]), [40, 40])
  assert.equal(checks, before + 1)
  const copied = keywordOrderService(site.db, { ...peer.rates })
  assert.equal((await keyword(copied.db, actor, a, retained.id)).entry.metrics, null)
  await assert.rejects(download(), { code: 'forbidden' })
  mode = 'offline'
  assert.equal(await read(), null)
  await assert.rejects(reuse(), { code: 'unavailable' })
  assert.ok((await orders.list(actor, a)).orders.some((row) => row.id === quote.id))
  const evidence = await cash.query<{ account_hash: string; installation: string }>(
    `
    SELECT account_hash,installation FROM billing.connect_grant WHERE id=$1`,
    [terms.id],
  )
  const binding = evidence.rows[0]!
  const offlineUntil = Date.now() + 600000
  const permit = (product: string) =>
    recordSupplierContract(
      cash,
      {
        mode: 'connect-cloud',
        epoch: cloud.epoch,
        organizationId: cloud.fixture.org,
        workspaceId: null,
        supplier: 'dataforseo',
        channel: 'connect',
        product,
        accountHash: binding.account_hash,
        recipient: binding.installation,
        reference: relay.agreement.reference,
        expiresAt: offlineUntil,
      },
      createHash('sha256')
        .update('Explicit fixture permission for ' + product)
        .digest('hex'),
    )
  await permit('keywordMetrics.app.offline')
  mode = 'online'
  const access = await peer.send({ action: 'keyword-access' })
  assert.ok(access.kind === 'keyword-access' && access.validUntil !== null)
  assert.equal(access.offlineUntil, Math.min(offlineUntil, access.validUntil))
  assert.equal(await read(), 40)
  mode = 'offline'
  assert.equal(await read(), 40)
  // Asking for the agent models during an outage leaves the offline rights alone.
  await assert.rejects(peer.send({ action: 'agent-models' }), { code: 'unavailable' })
  assert.equal(await read(), 40)
  await assert.rejects(reuse(), { code: 'unavailable' })
  await assert.rejects(download(), { code: 'forbidden' })
  const clock = context.mock.method(Date, 'now', () => offlineUntil)
  try {
    assert.equal(await read(), null)
  } finally {
    clock.mock.restore()
  }
  assert.equal(await read(), null)
  mode = 'online'
  assert.equal(await read(), 40)
  mode = 'tampered'
  assert.equal(await read(), null)
  mode = 'offline'
  assert.equal(await read(), null)
  mode = 'online'
  assert.equal(await read(), 40)
  // Only the cloud delivery contract changes. The local organization
  // remains assigned and an independent offline contract is still unexpired.
  assert.equal(await revokeSupplierContract(cash, cloud.epoch, contract), true)
  assert.equal(await read(), null)
  await assert.rejects(reuse(), { code: 'unavailable' })
  await assert.rejects(download(), { code: 'forbidden' })
  mode = 'offline'
  assert.equal(await read(), null)
  mode = 'online'
  assert.equal(
    (
      await site.sql.query(
        'SELECT FROM billing.connect_allocation WHERE grant_id=$1 AND organization_id=$2 AND revoked_at IS NULL',
        [terms.id, org],
      )
    ).rowCount,
    1,
  )
  assert.equal(requests.length, 12)
  assert.deepEqual(await replacement.send({ action: 'status', operation: part.id }), {
    ...proof,
    values: null,
  })
  await addReading(orders.db, actor, a, {
    id: retained.id,
    reading: {
      kind: 'metrics',
      source: 'manual',
      costCents: 0,
      observedAt: measured.observedAt - 1000,
      value: { volume: 17, difficulty: null, competition: null, cpc: null, intent: null, trend: [] },
    },
  })
  assert.equal(await read(), 17)
  // Restore delivery first, isolating the local revocation in its own check.
  await permit('keywordMetrics')
  assert.equal(await read(), 40)
  await connectAction(site.db, admin, org, peer, { action: 'unassign', id: terms.id, confirmed: true })
  assert.equal(await read(), 17)
  await connectAction(cloud.db, buyer, cloud.fixture.org, server, {
    action: 'revoke',
    id: terms.id,
    confirmed: true,
  })
  assert.deepEqual(await replacement.send({ action: 'status', operation: part.id }), {
    ...proof,
    values: null,
  })
  await cash.query('UPDATE app.installation SET epoch=$1', [randomUUID()])
  await assert.rejects(replacement.send({ action: 'balance' }))
  await assert.rejects(replacement.send({ action: 'status', operation: job.id }))
})

async function localOrganizations(
  site: Awaited<ReturnType<typeof installation>>,
  peer: Extract<ReturnType<typeof configuredConnect>, { side: 'local' }>,
  calls: string[],
) {
  const { db, sql, fixture } = site
  const { owner, other, foreignOrg: team, c, a, org } = fixture
  const { id, rates } = peer
  const orders = keywordOrderService(db, rates)
  const command = { action: 'allocate', id, dailyLimit: 2, confirmed: true } as const
  const customer = await dashboard(db, other)
  const customerAdmin = customer.directory?.organizations.find((row) => row.organizationId === team)
  const workspace = customer.sites.find((row) => row.workspaceId === c)
  assert.ok(customerAdmin && workspace)
  const foreign = { ...other, expectedAccess: customerAdmin.accessRevision }
  const overview = async () =>
    ConnectOverview.parse(await connectAction(db, foreign, team, peer, { action: 'overview' }))
  await assert.rejects(overview(), { code: 'forbidden' })
  const actor = { ...other, expectedAccess: workspace.accessRevision }
  assert.equal((await orders.list(actor, c)).enabled, false)
  await assert.rejects(connectAction(db, foreign, team, peer, command))
  await assert.rejects(connectAction(db, site.admin, team, peer, command))
  await sql.query(
    "INSERT INTO app.membership(user_id,organization_id,role,scope,level) VALUES($1,$2,'owner','all','edit')",
    [owner.subject, team],
  )
  const local = (await dashboard(db, owner)).directory?.organizations.find(
    (row) => row.organizationId === team,
  )
  assert.ok(local)
  const operator = { ...owner, expectedAccess: local.accessRevision }
  await assert.rejects(connectAction(db, operator, team, peer, { action: 'balance', id }))
  await assert.rejects(connectAction(db, operator, team, peer, { ...command, dailyLimit: 8 }))
  await assert.rejects(connectAction(db, operator, team, peer, { ...command, id: randomUUID() }))
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await connectAction(db, operator, team, peer, command), {
      id,
      organizationId: team,
      dailyLimit: 2,
    })
  assert.equal((await orders.list(actor, c)).enabled, true)
  const scoped = await overview()
  assert.partialDeepStrictEqual(scoped, {
    state: 'active',
    scope: 'allocation',
    organizationId: team,
    localDailyLimitCents: 2,
    localRemainingCents: 2,
    cloudDailyLimitCents: null,
    cloudBalance: null,
    steps: ['unassign'],
  })
  assert.ok(!JSON.stringify(scoped).includes(org))
  await assert.rejects(
    connectAction(db, foreign, team, peer, { action: 'overview', refreshBalance: true }),
    { code: 'forbidden' },
  )
  // The header reads the balance held by the cloud for the operator's own
  // organization only, once, and tells nobody else about it.
  const header = headerBalanceService(
    db,
    randomBytes(32),
    { payingAccount: () => undefined, linked: () => false },
    { connect: peer, live: true },
  )
  const home = (await dashboard(db, owner)).directory?.organizations.find(
    (row) => row.organizationId === org,
  )
  assert.ok(home)
  const payer = { ...owner, expectedAccess: home.accessRevision }
  const confirmed = ConnectOverview.parse(
    await connectAction(db, payer, org, peer, { action: 'overview', refreshBalance: true }),
  )
  calls.length = 0
  const shown = (await header(payer, org)).balance
  assert.ok(shown.source === 'connect')
  assert.equal(shown.availableCents, confirmed.cloudBalance?.availableCents)
  assert.deepEqual((await header(payer, org)).balance, shown)
  for (const person of [operator, foreign])
    assert.deepEqual((await header(person, team)).balance, { source: 'unknown', reason: 'none' })
  assert.deepEqual(calls, ['balance-status'])
  assert.deepEqual((await orders.list(actor, c)).orders, [])
  const params = { kind: 'metrics', depth: null, fresh: false } as const
  const primary = await orders.quote(site.actor, a, { ...params, targets: await site.add(['Mohn']) })
  assert.equal(primary.availability?.reason, 'limit')
  await assert.rejects(orders.admit(site.actor, a, randomUUID(), confirmation(primary)), {
    code: 'limit_reached',
  })
  const [first, second, third] = await site.add(['Tulpen', 'Rosen', 'Nelken'], actor, c)
  assert.ok(first && second && third)
  const quote = (target: typeof first) => orders.quote(actor, c, { ...params, targets: [target] })
  const offers = await Promise.all([quote(first), quote(second)])
  for (const offer of offers) {
    assert.equal(offer.maximumCents, 2)
    assert.equal(offer.availability?.reason, null)
  }
  await assert.rejects(orders.admit(site.actor, a, randomUUID(), confirmation(offers[0])))
  const attempts = offers.map((offer) => ({ offer, key: randomUUID() }))
  const results = await Promise.allSettled(
    attempts.map(({ key, offer }) => orders.admit(actor, c, key, confirmation(offer))),
  )
  assert.equal(results.filter((row) => row.status === 'fulfilled').length, 1)
  const winning = attempts[results.findIndex((row) => row.status === 'fulfilled')]
  assert.ok(winning)
  const order = await orders.admit(actor, c, winning.key, confirmation(winning.offer))
  assert.equal(order.id, winning.offer.id)
  assert.partialDeepStrictEqual(await overview(), { localRemainingCents: 0, blockedBy: 'daily_limit' })
  assert.equal((await quote(third)).availability?.reason, 'limit')
  const job = KeywordDelivery.parse({ id: order.id, workspaceId: c, organizationId: team, v: 1 })
  const worker = await site.worker()
  const source = { rates, connect: peer }
  calls.length = 0
  assert.equal(await processKeywordOrder(worker, { ...job, organizationId: org }, source), null)
  assert.equal(await processKeywordOrder(worker, job, source), 'acceptance_unknown')
  assert.deepEqual(
    await connectAction(db, operator, team, peer, { action: 'unassign', id, confirmed: true }),
    { id, organizationId: team, dailyLimit: null },
  )
  assert.partialDeepStrictEqual(await overview(), {
    state: 'blocked',
    blockedBy: 'allocation',
    localRemainingCents: null,
    steps: [],
  })
  await assert.rejects(connectAction(db, operator, team, peer, command))
  assert.equal((await orders.list(actor, c)).enabled, false)
  await sql.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [order.id])
  assert.equal(await processKeywordOrder(worker, job, source), 'blocked')
  assert.equal(await processKeywordOrder(worker, job, source), null)
  assert.deepEqual(calls, ['metrics', 'status'])
  assert.deepEqual(
    (
      await sql.query(
        'SELECT grant_id,charged,delivered FROM billing.connect_receipt WHERE order_id=$1',
        [order.id],
      )
    ).rows,
    [{ grant_id: id, charged: 2, delivered: 1 }],
  )
  assert.equal(
    (await sql.query('SELECT FROM data.keyword_reading WHERE order_id=$1', [order.id])).rowCount,
    0,
  )
  assert.equal((await orders.list(site.actor, a)).enabled, true)
  assert.ok((await orders.list(site.actor, a)).orders.every((item) => item.id !== order.id))
}
