import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import {
  discoveryRunner,
  importKeywords,
  keywordBatches,
  keywordDataService,
  keywordOrderService,
  policy,
} from '@crawlfoundry/core'
import {
  installationMeter,
  providerHub,
  rankingProbe,
  sealRankingKey,
} from '@crawlfoundry/core/provider-settings'
import { connectLinks, keywordDiscovery } from '@crawlfoundry/database'
import { compareInvoice, Invoice } from '@crawlfoundry/core/invoice'
import {
  exportKey,
  identity,
  purchases,
  relayConfig,
  supplierAccount,
} from '@crawlfoundry/core/connect-relay'
import { recordAgreement, setPurchaseChannel } from '../../packages/database/src/purchase-channel.ts'
import { secret } from '../../tools/postgres.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { connectDeposit, installation } from '../connect-installation.ts'
import { hash } from './connect-link-fixture.ts'
import { code } from './keyword-discovery-fixture.ts'

const access = { account: randomUUID(), apiKey: randomUUID() }
const options = { home: '.', confirm: true }
const row = (keyword: string) => ({ keyword, is_data_found: true, volume: 240 })
const price = { basis: 'row', credits: 10, eurPer1000Units: '1', maximumCents: 1 }
const probe = (
  epoch: string,
  channel: 'cloud' | 'connect',
  key: Buffer,
  check: Parameters<typeof rankingProbe>[3],
  euros = '1',
) =>
  rankingProbe(
    epoch,
    { ...options, channel },
    JSON.stringify({
      ...access,
      ...price,
      eurPer1000Units: euros,
      maximumCents: Number(euros),
      validUntil: Date.now() + 60000,
    }),
    check,
    (apiKey) => sealRankingKey(key, apiKey),
    ({ method }) =>
      Promise.resolve(
        JSON.stringify(
          method === 'GET'
            ? { subscription_info: { status: 'active', units_left: 500 } }
            : [row('berlin')],
        ),
      ),
  )

await test('Cloud requires a paid probe, current agreement and explicit sale, then settles one partial answer', async () => {
  await using stack = new AsyncDisposableStack()
  const cloud = await agreedCloud(stack)
  const { owner, other, a, app, cash, epoch, worker, rates, wallet } = cloud
  const orders = keywordOrderService(app, rates)
  const service = keywordDataService(orders.db, orders, keywordBatches(orders))
  const { ids } = await importKeywords(app, owner, a, {
    market: 'DE',
    language: 'de',
    device: 'mobile',
    engine: 'google',
    location: null,
    source: 'manual',
    list: null,
    maximumCents: 0,
    tracked: false,
    entries: ['garten', 'holz'].map((phrase) => ({ phrase, topic: null })),
  })
  const quote = () =>
    service.quote(owner, a, {
      selection: { kind: 'ids', ids },
      source: 'seranking',
      fresh: true,
      fillGaps: false,
    })
  const channel = 'cloud'
  const supplier = 'seranking'
  const open = () => setPurchaseChannel(cash, { channel, supplier, by: 'operator', open: true })
  const key = randomBytes(32)
  const grant = { supplier, accountHash: hash(access.account) } as const
  await open()
  assert.equal(await code(quote), 'not_configured')
  await cloud.agree({ ...grant, startsAt: Date.now() + 3600000 })
  assert.equal(await code(quote), 'not_configured')
  await assert.rejects(probe(epoch, channel, key, cloud.call), /close sales/)
  await setPurchaseChannel(cash, { channel, supplier, by: 'operator', open: false })
  const checked = await probe(epoch, channel, key, cloud.call)
  await cloud.call(checked)
  const separate = {
    action: 'check-ranking-probe',
    epoch,
    channel: 'connect',
    accountHash: hash(randomUUID()),
    keyHash: hash(randomUUID()),
  } as const
  assert.deepEqual(await cloud.call(separate), { ready: true })
  assert.deepEqual(await cloud.call({ ...separate, accountHash: hash(access.account) }), {
    ready: false,
  })
  assert.deepEqual(await cloud.call({ ...separate, keyHash: hash(access.apiKey) }), { ready: false })
  await assert.rejects(cloud.call({ ...separate, epoch: randomUUID() }))
  await assert.rejects(probe(epoch, 'connect', key, cloud.call), /close sales/)
  // The other channel's account remains taken across a restore.
  await cash.query("UPDATE billing.ranking_probe SET epoch=$1 WHERE channel='cloud'", [randomUUID()])
  assert.deepEqual(await cloud.call({ ...separate, keyHash: hash(access.apiKey) }), { ready: false })
  await cash.query("UPDATE billing.ranking_probe SET epoch=$1 WHERE channel='cloud'", [epoch])
  await cash.query('UPDATE app.installation SET paused=true')
  assert.deepEqual(await cloud.call(separate), { ready: false })
  await cash.query('UPDATE app.installation SET paused=false')
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  await open()
  await assert.rejects(cloud.call(checked), /Supplier probe unavailable/)
  assert.equal(await code(quote), 'not_configured')
  const end = Date.now() + 1500
  await cloud.agree({ ...grant, endsAt: end })
  assert.ok((await quote()).second)
  await delay(Math.max(0, end - Date.now() + 10))
  assert.equal(await code(quote), 'not_configured')
  await cloud.agree(grant)
  const before = await quote()
  assert.equal(before.second?.channel, 'cloud')
  assert.equal(before.maximumCents, 3)
  assert.ok(!JSON.stringify(before).includes(access.apiKey))
  const buy = (q: typeof before, idem = randomUUID(), actor = owner) =>
    service.confirm(actor, a, idem, {
      first: null,
      confirmed: true,
      maximumCents: q.maximumCents,
      second: { id: q.second!.id, priceVersion: q.second!.priceVersion, maximumCents: q.maximumCents },
    })
  await setPurchaseChannel(cash, { channel, supplier, by: 'operator', open: false })
  await cloud.call(await probe(epoch, channel, key, cloud.call, '2'))
  assert.equal(await code(quote), 'not_configured')
  await open()
  assert.equal(await code(() => buy(before)), 'conflict')
  const current = await quote()
  assert.equal(current.maximumCents, 6)
  assert.notEqual(await code(() => buy(current, randomUUID(), other)), 'ok')
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  const idem = randomUUID()
  const { second } = await buy(current, idem)
  assert.ok(second)
  assert.equal((await buy(current, idem)).second, second)
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 6 })
  const hub = providerHub(worker, { providerKey: key })
  await hub.refresh()
  let calls = 0
  const runner = discoveryRunner(worker, {
    profile: hub.profile,
    supplier: hub.supplier,
    autocomplete: () => undefined,
    meter: installationMeter(worker),
    send: {
      seranking: (request) => {
        calls++
        if (request.method !== 'POST' || calls > 1) return Promise.reject(new Error('No reply'))
        return Promise.resolve(JSON.stringify([row('garten')]))
      },
    },
  })
  await runner.step(second)
  await runner.step(second)
  assert.equal(calls, 1)
  assert.deepEqual(await wallet(), { balance: 997, reserved: 0 })
  assert.deepEqual(
    (
      await cash.query(
        `SELECT t.state,t.charged_cents,s.receipt->'credits' AS credits FROM data.discovery_task t
     JOIN data.discovery_send s ON s.task_id=t.id WHERE t.id=$1`,
        [second],
      )
    ).rows,
    [{ state: 'partial', charged_cents: 3, credits: 10 }],
  )
  const lost = await buy(await quote())
  assert.ok(lost.second)
  await runner.step(lost.second)
  await runner.step(lost.second)
  assert.equal(calls, 2)
  assert.deepEqual(
    (await cash.query('SELECT state,held_cents FROM data.discovery_task WHERE id=$1', [lost.second]))
      .rows,
    [{ state: 'unresolved', held_cents: 6 }],
  )
  assert.deepEqual(await wallet(), { balance: 997, reserved: 6 })
  await cash.query('UPDATE data.discovery_task SET held_until=1 WHERE id=$1', [lost.second])
  await worker.process(keywordDiscovery.sweep)
  assert.deepEqual(await wallet(), { balance: 997, reserved: 0 })
  assert.equal(calls, 2)
})

await test('Connect reserves at the relay, binds account and link, and sells each part only once', async () => {
  await using stack = new AsyncDisposableStack()
  const { db, sql, epoch, fixture, call } = await installation(stack, 'connect-cloud', secret())
  const { owner, org } = fixture
  const at = Date.now() - 100
  await sql.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await sql.query("SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)", [
    epoch,
    policy,
  ])
  const deposit = await connectDeposit(sql, {
    org,
    epoch,
    actor: owner.subject,
    accountHash: hash('former'),
    at,
  })
  await deposit.credit(secret())
  await sql.query("SELECT billing.set_connect_supply_limit(100000,'test')")
  const caller = {
    link: randomUUID(),
    installation: randomUUID(),
    epoch: randomUUID(),
    key: hash(randomUUID()),
  }
  await sql.query(
    `INSERT INTO billing.connect_grant(id,side,organization_id,approver,incarnation,epoch,installation,key_hash,
       price_version,issued_at,redeemed_at,term,monthly_limit,label,origin,peer_epoch)
     SELECT $1,'cloud',$2,user_id,incarnation,$3,$4,$5,2,$6,$6,2,10000,'Test','https://link.example',$7
     FROM app.membership WHERE organization_id=$2 AND user_id=$8`,
    [caller.link, org, epoch, caller.installation, caller.key, at, caller.epoch, owner.subject],
  )
  await sql.query('INSERT INTO billing.connect_credential VALUES($1,$2,1,$3,$4)', [
    caller.key,
    caller.link,
    'spki-'.padEnd(44, '.'),
    at,
  ])
  const config = relayConfig({
    cloud: 'https://app.example.org',
    key: exportKey(identity().privateKey),
    nextPublicKey: null,
    priceVersion: 2,
    eurPerUsd: '1',
    rateValidUntil: '2099-01-01',
    dataforseo: { login: 'test@example.org', password: randomUUID() },
    openrouter: null,
    seranking: access,
  })
  let calls = 0
  const store = connectLinks.relayStore(db)
  const relay = purchases({
    db,
    store,
    config,
    supplier: supplierAccount(config, () => {
      calls++
      if (calls > 1) return Promise.reject(new Error('No reply'))
      return Promise.resolve(JSON.stringify([{ ...row('garten'), debug: access.apiKey }]))
    }),
  })
  const channel = 'connect'
  const supplier = 'seranking'
  const open = () => setPurchaseChannel(sql, { channel, supplier, by: 'operator', open: true })
  await recordAgreement(
    sql,
    {
      channel,
      epoch,
      supplier,
      accountHash: hash(access.account),
      products: ['keywordMetrics'],
      uses: ['connect', 'wallet', 'app', 'export'],
      startsAt: at,
      endsAt: null,
      reference: 'test-ranking',
    },
    hash(randomUUID()),
  )
  await open()
  assert.equal(await relay.ranking(), null)
  await setPurchaseChannel(sql, { channel, supplier, by: 'operator', open: false })
  await assert.rejects(probe(epoch, 'cloud', randomBytes(32), call), /close sales/)
  await call(await probe(epoch, channel, randomBytes(32), call))
  assert.equal(await relay.ranking(), null)
  await open()
  assert.equal(await store.ranking(hash(access.account), hash('wrong key')), null)
  const tariff = await relay.ranking()
  assert.ok(tariff)
  const operation = randomUUID()
  const order = {
    action: 'open',
    operation,
    product: 'keywordMetrics',
    supplier,
    usd: '0',
    credits: 20,
    maximumCents: 3,
    priceVersion: tariff.priceVersion,
  } as const
  assert.deepEqual(await relay.open(caller, 'active', order), { state: 'open' })
  assert.deepEqual(await relay.open(caller, 'active', order), { state: 'open' })
  const send = {
    action: 'send',
    operation,
    part: 1,
    path: 'keywords/export',
    body: { source: 'de', keywords: ['garten', 'holz'] },
  } as const
  const reply = await relay.send(caller, 'active', send)
  assert.equal(reply.state, 'answered')
  assert.ok(!JSON.stringify(reply).includes(access.apiKey))
  assert.deepEqual(await relay.send(caller, 'active', send), reply)
  assert.equal(calls, 1)
  const close = { action: 'close', operation } as const
  const settled = await relay.close(caller, close)
  assert.partialDeepStrictEqual(settled, { state: 'completed', chargedCents: 2 })
  assert.deepEqual(await relay.close(caller, close), settled)
  assert.deepEqual(
    (
      await sql.query(
        `SELECT kind,cents FROM billing.ledger_event WHERE source='connect' AND source_id=
     (SELECT id FROM billing.connect_sale WHERE operation_id=$1) ORDER BY kind`,
        [operation],
      )
    ).rows,
    [
      { kind: 'capture', cents: 2 },
      { kind: 'reserve', cents: 3 },
      { kind: 'return', cents: 1 },
    ],
  )

  const lost = randomUUID()
  assert.deepEqual(await relay.open(caller, 'active', { ...order, operation: lost }), { state: 'open' })
  const retry = { ...send, operation: lost }
  assert.equal((await relay.send(caller, 'active', retry)).state, 'pending')
  assert.equal((await relay.send(caller, 'active', retry)).state, 'pending')
  assert.equal((await relay.close(caller, { ...close, operation: lost })).state, 'pending')
  await sql.query(
    'UPDATE billing.connect_part SET review_at=1 WHERE sale_id=(SELECT id FROM billing.connect_sale WHERE operation_id=$1)',
    [lost],
  )
  await relay.sweep(Date.now() + 86400001)
  assert.partialDeepStrictEqual(await relay.close(caller, { ...close, operation: lost }), {
    state: 'unresolved',
    chargedCents: 0,
  })
  assert.equal(calls, 2)

  // One part answered, one lost: the customer pays the first, the supplier may charge us both.
  const mixed = randomUUID()
  assert.deepEqual(await relay.open(caller, 'active', { ...order, operation: mixed }), { state: 'open' })
  const { saleId } = (await store.sale(caller, mixed))!
  for (const n of [1, 2])
    await store.partOpen(caller, {
      ...{ operation: mixed, n, hash: hash(String(n)), path: send.path, tags: [], maximumUsd: '10' },
    })
  const receipt = { id: hash('[]'), usd: '0', base: null, credits: 10 }
  assert.equal(await store.partClose(saleId, 1, 'answered', '10', [receipt], '[]'), true)
  assert.equal(await store.partClose(saleId, 2, 'lost', null, [], null), true)
  assert.equal((await store.partRead(caller, mixed, 1)).state, 'answered')
  assert.partialDeepStrictEqual(await relay.close(caller, { ...close, operation: mixed }), {
    state: 'completed',
    chargedCents: 2,
  })
  const scope = { organization: org, workspace: fixture.a, fromMs: at, untilMs: Date.now() + 3600000 }
  const report = compareInvoice(
    Invoice.parse({ ...scope, grant: caller.link, currency: 'USD', totalUsd: '0', items: [] }),
    await call({ action: 'check-invoice', email: 'owner@demo.example', ...scope, grant: caller.link }),
  )
  const issues = (id: string) =>
    report.findings.filter((f) => f.order === hash(id)).map(({ issue }) => issue)
  assert.deepEqual(issues((await store.sale(caller, operation))!.saleId), [])
  // The lost part stays open, but the amounts of the order are right.
  assert.ok(!issues(saleId).includes('receipt'), issues(saleId).join())
})
