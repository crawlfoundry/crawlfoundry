// A self-hosted installation connects with a Cloud, chooses its source, sets its
// limits and disconnects. Two real databases, one relay in memory, no network.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { connectLinks, openDatabase } from '@crawlfoundry/database'
import { policy } from '@crawlfoundry/core'
import { connectCloudService } from '@crawlfoundry/core/connect-cloud'
import { connectService, linkUpkeep } from '@crawlfoundry/core/connect-installation'
import { providerKey } from '@crawlfoundry/core/provider-settings'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { setup } from '../setup.ts'
import { connectCloud, value } from './connect-link-fixture.ts'

const secret = identity()
const cloudOrigin = 'https://app.crawlfoundry.com'
const config = relayConfig({
  cloud: cloudOrigin,
  key: exportKey(secret.privateKey),
  nextPublicKey: null,
  priceVersion: 2,
  eurPerUsd: '0.9',
  rateValidUntil: '2099-01-01',
  dataforseo: { login: 'test@example.com', password: 'not-real' },
  openrouter: null,
})

await test('Connect: an installation and its payer', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const own = stack.use(await setup())
  const { org, owner, other, foreignOrg } = cloud.fixture
  const cloudDb = await openDatabase({
    url: cloud.urls.app,
    role: 'app',
    epoch: cloud.epoch,
    policy,
    serviceMode: 'cloud',
  })
  stack.defer(() => cloudDb.close())
  await cloud.admin.query(
    `SELECT billing.grant_paid($1,gen_random_uuid(),gen_random_uuid(),$2,10000,billing.now_ms()-1000,11900,1900,0,2,'tax-19','eur-1')`,
    [org, owner.subject],
  )
  await cloud.admin.query('SELECT billing.set_connect_supply_limit(5000,$1)', ['test'])
  await own.admin.query('UPDATE app.installation SET operator_id=$1', [own.fixture.owner.subject])
  const worker = await own.worker()
  stack.defer(() => worker.close())

  const relay = createRelay({
    config,
    db: cloudDb,
    store: connectLinks.relayStore(cloudDb),
    supplier: supplierAccount(config, () => Promise.resolve(priceReply(1000))),
    patience: 400,
  })
  let offline = false
  const access = {
    keys: [secret.publicKey],
    cloud: cloudOrigin,
    post: async (path: string, body: unknown) => {
      if (offline) return { status: 502, body: null }
      const reply = await relay.app.request(path, { method: 'POST', body: JSON.stringify(body) })
      return { status: reply.status, body: (await reply.json()) as unknown }
    },
  }
  const connectionKey = randomBytes(32)
  const origin = 'https://seo.example'
  const changed = () => Promise.resolve()
  const operator = own.fixture.owner
  const install = (ticket?: string) =>
    connectService(own.app, connectionKey, origin, changed, { access, ticket })
  const upkeep = linkUpkeep(worker, providerKey(connectionKey), access)
  const payer = connectCloudService(cloudDb)
  const service = install()
  const approve = { approve: true, label: 'Studio', monthlyLimit: 5000, dailyLimit: null }
  const asked = (url: string | undefined) => {
    assert.ok(url?.startsWith(cloudOrigin + '/connect/'))
    return url!.slice(-36)
  }

  let link = ''
  await suite.test('only the operator connects and only an owner pays', async () => {
    await assert.rejects(service.view(own.fixture.other), { code: 'forbidden' })
    await assert.rejects(service.act(own.fixture.other, { action: 'start' }), { code: 'forbidden' })
    const first = await service.view(operator)
    assert.deepEqual(
      [first.available, first.link, first.attempt, first.sources.data.source],
      [true, null, null, 'own_key'],
    )
    const started = await service.act(operator, { action: 'start' })
    assert.equal(started.issue, null)
    const id = asked(started.view.attempt?.url)
    assert.equal((await service.act(operator, { action: 'collect' })).view.link, null)
    const request = await payer.request(owner, id)
    assert.deepEqual([request.origin, request.state], [origin, 'open'])
    await assert.rejects(payer.decide(other, org, id, approve))
    assert.equal((await payer.decide(owner, org, id, approve)).state, 'approved')
    const { issue, view } = await service.act(operator, { action: 'collect' })
    assert.equal(issue, null)
    assert.ok(view.link && !view.attempt)
    link = view.link.id
    assert.deepEqual(
      [
        view.link.state,
        view.link.monthlyLimit,
        view.link.availableCents,
        view.link.stopped,
        view.reachable,
      ],
      ['active', 5000, 10000, null, true],
    )
    assert.equal(view.sources.data.source, 'connect', 'without an own account it takes over at once')
  })

  await suite.test('limits: raised by the payer, lowered here', async () => {
    const limit = async (cents: number | null) => service.act(operator, { action: 'limit', link, cents })
    assert.equal((await limit(6000)).issue, 'invalid')
    assert.equal((await limit(3000)).view.link?.monthlyLimit, 3000)
    const view = await service.view(operator)
    const team = view.organizations.find((o) => o.id === own.fixture.org)
    assert.ok(team)
    const share = (cents: number, revision: number) =>
      service.act(operator, { action: 'share', link, organizationId: team.id, cents, revision })
    assert.equal((await share(3001, team.revision)).issue, 'invalid')
    const shared = await share(500, team.revision)
    assert.equal(shared.issue, null)
    assert.equal(shared.view.organizations.find((o) => o.id === team.id)?.limit, 500)
    assert.equal((await share(600, team.revision)).issue, 'conflict')
    assert.equal(
      (
        await payer.change(owner, org, link, {
          action: 'limits',
          label: 'Studio Server',
          monthlyLimit: 2000,
          dailyLimit: null,
        })
      ).state,
      'changed',
    )
    const known = (await service.act(operator, { action: 'refresh' })).view.link
    assert.deepEqual([known?.monthlyLimit, known?.payerLimit], [2000, 2000])
    assert.equal((await limit(null)).view.link?.monthlyLimit, 2000)
  })

  await suite.test('a used up limit is named as the reason', async () => {
    const stopped = async () => (await service.view(operator)).link?.stopped
    assert.equal(await stopped(), null)
    await own.admin.query(
      `INSERT INTO billing.connect_order(id,grant_id,organization_id,source,product,maximum,charged,state,accepted_at,settled_at)
       VALUES(gen_random_uuid(),$1,$2,'market','organic',2000,2000,'complete',billing.now_ms(),billing.now_ms())`,
      [link, own.fixture.org],
    )
    assert.equal(await stopped(), 'month')
    await own.admin.query('UPDATE billing.connect_grant SET daily_limit=500 WHERE id=$1', [link])
    await own.admin.query('UPDATE billing.connect_order SET maximum=500,charged=500')
    assert.equal(await stopped(), 'day')
    await own.admin.query('UPDATE billing.connect_grant SET daily_limit=NULL WHERE id=$1', [link])
    await own.admin.query('DELETE FROM billing.connect_order')
  })

  await suite.test('nothing is offered beyond what Crawl Foundry can sell', async () => {
    const left = async () => {
      await own.admin.query(`SELECT set_config('cf.epoch',$1,false),set_config('cf.policy',$2,false)`, [
        own.epoch,
        policy,
      ])
      return value<number>(own.admin, 'billing.connect_left($1,billing.now_ms())::int', [
        own.fixture.org,
      ])
    }
    const refresh = async () => (await service.act(operator, { action: 'refresh' })).view.link?.stopped
    const limit = (cents: number) =>
      cloud.admin.query('SELECT billing.set_connect_supply_limit($1,$2)', [cents, 'test'])
    assert.equal(await left(), 500, 'the share of this organization')
    await cloud.admin.query('DELETE FROM billing.connect_supply_limit')
    assert.equal(await refresh(), 'sales', 'no recorded amount')
    assert.equal(await left(), 0)
    await limit(100)
    assert.equal(await refresh(), null)
    assert.equal(await left(), 140, 'at the sales price')

    // Another buyer was faster: declined before anything was reserved there.
    const id = randomUUID()
    const now = Date.now()
    await own.admin.query(
      `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
         access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,failure,price,price_version,
         created_at,expires_at,accepted_at,settled_at,charged)
       VALUES($1,$2,$3,$4,$5,$6,'x','x','x',$7,$8,$9,'marketLinks','failed','declined',90,1,$10,$11,$10,$10,0)`,
      [
        id,
        own.fixture.a,
        own.fixture.org,
        own.fixture.customerA,
        own.epoch,
        operator.subject,
        randomBytes(32).toString('hex'),
        randomBytes(32).toString('hex'),
        JSON.stringify({ selection: { kind: 'marketLinks', domain: 'garten.example' } }),
        now,
        now + 600000,
      ],
    )
    await own.admin.query(
      `INSERT INTO billing.connect_order(id,grant_id,organization_id,source,product,maximum,state,accepted_at)
       VALUES($1,$2,$3,'market','marketLinks',90,'open',billing.now_ms())`,
      [id, link, own.fixture.org],
    )
    assert.equal(await left(), 50, 'confirmed since the last contact')
    await upkeep()
    const { rows } = await own.admin.query(
      'SELECT state,charged FROM billing.connect_order WHERE id=$1',
      [id],
    )
    assert.deepEqual(rows, [{ state: 'failed', charged: 0 }], 'closed and free')
    assert.equal(await left(), 140)
    await own.admin.query('DELETE FROM billing.connect_order')
    await own.admin.query('DELETE FROM jobs.market_order WHERE id=$1', [id])

    await limit(5000)
    assert.equal(await refresh(), null)
    assert.equal(await left(), 500)
  })

  await suite.test('the payer sees its own installations only', async () => {
    const { items, stopped } = await payer.list(owner, org)
    assert.equal(stopped, null)
    assert.deepEqual(
      items.map((item) => [item.id, item.label, item.origin, item.state, item.monthlyLimit]),
      [[link, 'Studio Server', origin, 'active', 2000]],
    )
    // An organization without funds is told so, never why another one stands still.
    const empty = await payer.list(other, foreignOrg)
    assert.deepEqual([empty.items, empty.stopped], [[], 'balance'])
    await assert.rejects(payer.list(other, org))
    // The top-up page leads back to the confirmed address, and only for this organization.
    assert.deepEqual(await payer.origin(owner, org, link), { origin })
    assert.deepEqual(await payer.origin(owner, org, randomUUID()), { origin: null })
    assert.deepEqual(await payer.origin(other, org, link), { origin: null })
    assert.deepEqual(await payer.origin(other, foreignOrg, link), { origin: null })
    await assert.rejects(payer.change(other, org, link, { action: 'end' }))
    const foreign = await payer.change(other, foreignOrg, link, { action: 'end' }).then(
      ({ state }) => state,
      () => 'refused',
    )
    assert.notEqual(foreign, 'changed')
  })

  await suite.test('a pause and an outage reach the installation', async () => {
    assert.equal((await payer.change(owner, org, link, { action: 'pause' })).state, 'changed')
    assert.equal((await service.act(operator, { action: 'refresh' })).view.link?.state, 'paused')
    assert.equal((await payer.change(owner, org, link, { action: 'resume' })).state, 'changed')
    await upkeep()
    assert.equal((await service.view(operator)).link?.state, 'active')
    offline = true
    await upkeep()
    const silent = await service.act(operator, { action: 'refresh' })
    assert.equal(silent.view.link?.state, 'active', 'the stored state stays')
    offline = false
  })

  await suite.test('the worker renews the key', async () => {
    const before = await value<string>(own.admin, 'key_hash FROM billing.connect_secret')
    await upkeep(Date.now() + 31 * 86_400_000)
    assert.notEqual(await value<string>(own.admin, 'key_hash FROM billing.connect_secret'), before)
    assert.equal((await service.act(operator, { action: 'refresh' })).view.link?.state, 'active')
  })

  await suite.test('the source changes without a new installation', async () => {
    const source = (to: string, revision: number) =>
      service.act(operator, { action: 'source', area: 'data', source: to, revision })
    const { revision } = (await service.view(operator)).sources.data
    const back = await source('own_key', revision)
    assert.deepEqual([back.issue, back.view.sources.data.source], [null, 'own_key'])
    assert.equal((await source('connect', revision)).issue, 'conflict')
    const again = await source('connect', back.view.sources.data.revision)
    assert.deepEqual([again.issue, again.view.sources.data.source], [null, 'connect'])
  })

  await suite.test('disconnected during an outage, reported later, then renewed', async () => {
    offline = true
    const ended = await service.act(operator, { action: 'end', link })
    assert.equal(ended.view.link?.state, 'ended', 'here it ends at once')
    assert.equal((await payer.list(owner, org)).items.length, 1)
    offline = false
    await upkeep()
    assert.deepEqual((await payer.list(owner, org)).items, [])
    const started = await service.act(operator, { action: 'start' })
    const id = asked(started.view.attempt?.url)
    const request = await payer.request(owner, id)
    assert.equal(request.renews, org)
    assert.equal((await payer.request(other, id)).renews, null, 'strangers never learn the payer')
    assert.equal((await payer.decide(owner, org, id, approve)).state, 'approved')
    const { view } = await service.act(operator, { action: 'collect' })
    assert.deepEqual([view.link?.id, view.link?.state], [link, 'active'], 'the same link lives on')
    assert.equal((await service.act(operator, { action: 'end', link })).view.link?.state, 'ended')
    assert.deepEqual((await payer.list(owner, org)).items, [])
  })
})

await test('Connect: the code of the install command works once', async () => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const { org, owner, other } = cloud.fixture
  const cloudDb = await openDatabase({
    url: cloud.urls.app,
    role: 'app',
    epoch: cloud.epoch,
    policy,
    serviceMode: 'cloud',
  })
  stack.defer(() => cloudDb.close())
  const relay = createRelay({
    config,
    db: cloudDb,
    store: connectLinks.relayStore(cloudDb),
    supplier: supplierAccount(config, () => Promise.resolve(priceReply(1000))),
    patience: 400,
  })
  const access = {
    keys: [secret.publicKey],
    cloud: cloudOrigin,
    post: async (path: string, body: unknown) => {
      const reply = await relay.app.request(path, { method: 'POST', body: JSON.stringify(body) })
      return { status: reply.status, body: (await reply.json()) as unknown }
    },
  }
  const payer = connectCloudService(cloudDb)
  await assert.rejects(payer.ticket(other, org, { monthlyLimit: 2500 }))
  const { code } = await payer.ticket(owner, org, { monthlyLimit: 2500 })
  assert.match(code, /^[2-9A-HJ-NP-Z]{4}(?:-[2-9A-HJ-NP-Z]{4}){2}$/)
  assert.equal(
    await value<number>(cloud.admin, 'count(*)::int FROM billing.connect_ticket WHERE code_hash=$1', [
      code,
    ]),
    0,
    'only the hash is stored',
  )
  const fresh = async () => {
    const own = stack.use(await setup())
    const operator = own.fixture.owner
    await own.admin.query('UPDATE app.installation SET operator_id=$1', [operator.subject])
    return connectService(
      own.app,
      randomBytes(32),
      'https://' + randomUUID() + '.example',
      () => Promise.resolve(undefined),
      {
        access,
        ticket: code,
      },
    ).view(operator)
  }
  const first = await fresh()
  assert.deepEqual([first.link?.state, first.link?.monthlyLimit], ['active', 2500])
  const second = await fresh()
  assert.deepEqual([second.link, second.attempt], [null, null], 'a used code connects nobody')
  assert.equal((await payer.list(owner, org)).items.length, 1)
})
