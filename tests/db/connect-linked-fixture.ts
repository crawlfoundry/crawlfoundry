// An installation that is connected to a Cloud. Two real databases, a relay on
// loopback, a simulated supplier, no purchases.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { policy } from '@crawlfoundry/core'
import { connectCloudService } from '@crawlfoundry/core/connect-cloud'
import { connectService, linkUpkeep } from '@crawlfoundry/core/connect-installation'
import { providerHub, providerKey } from '@crawlfoundry/core/provider-settings'
import type { Transport } from '@crawlfoundry/core/providers'
import type { MonthlyUsage } from '@crawlfoundry/contracts/billing-report'
import { connectLinks, monthlyUsage, openDatabase } from '@crawlfoundry/database'
import { relayPost } from '../../packages/core/src/connect-relay/endpoint.ts'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import {
  limitConnect,
  revokeAgreement,
  setPurchaseChannel,
  type SupplierAgreement,
} from '../../packages/database/src/purchase-channel.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { setup, type TestSystem } from '../setup.ts'
import { connectCloud, role, value } from './connect-link-fixture.ts'

export async function restoredOrder(stack: AsyncDisposableStack, own: TestSystem, source: string) {
  const { admin, urls } = own
  const id = await value<string>(
    admin,
    "id FROM billing.connect_order WHERE source=$1 AND state='open'",
    [source],
  )
  const read = () =>
    value(admin, 'jsonb_build_array(state,charged,sale_id) FROM billing.connect_order WHERE id=$1', [id])
  const epoch = randomUUID()
  await admin.query('UPDATE app.installation SET epoch=$1', [epoch])
  const worker = await role(stack, urls.worker, epoch)
  const sweep = () => worker(null, 'jobs.close_company_briefs()')
  await sweep()
  assert.deepEqual(await read(), ['open', null, null])
  await admin.query(
    'UPDATE billing.connect_order SET accepted_at=billing.now_ms()-8*86400000 WHERE id=$1',
    [id],
  )
  await sweep()
  await sweep()
  assert.deepEqual(await read(), ['unresolved', 0, null])
}

// The key of Crawl Foundry. A test may sign a statement of its own with it.
export const secret = identity()
export const relaySettings = {
  cloud: 'https://app.crawlfoundry.com',
  key: exportKey(secret.privateKey),
  nextPublicKey: null,
  priceVersion: 2,
  eurPerUsd: '0.9',
  rateValidUntil: '2099-01-01',
  dataforseo: { login: 'test@example.com', password: 'not-real' },
  openrouter: null,
}
// What happens to a request on its way. `forward` lets the relay answer it.
type Line = (action: string, forward: () => Promise<Response>) => Promise<Response>
export const straight: Line = (_, forward) => forward()
// A reply nobody can read. The installation learns nothing and does not repeat at once.
export const garbled = () => Promise.resolve(Response.json({}))

// The bill of this month and the next for the first client of an installation: a test may run on
// the day after today. orders counts what Connect charged, several suppliers of one run once.
export async function monthlyBill({
  app,
  admin,
  fixture,
}: Pick<TestSystem, 'app' | 'admin' | 'fixture'>) {
  const { org, owner, customerA: customerId } = fixture
  await admin.query("UPDATE app.customer SET name=coalesce(name,'Kunde') WHERE id=$1", [customerId])
  const today = new Date()
  const months = [0, 1].map((n) =>
    new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + n, 1)).toISOString().slice(0, 7),
  )
  const lines: MonthlyUsage['lines'] = []
  for (const month of months)
    lines.push(
      ...(await app.read(owner, (tx) => monthlyUsage(tx, org, { customerId, month, markupBps: 0 })))
        .lines,
    )
  const cents = Math.round(lines.reduce((sum, { costEur }) => sum + Number(costEur) * 100, 0))
  const orders = await value<number>(
    admin,
    `count(DISTINCT coalesce(v.batch_id,o.id))::int FROM billing.connect_order o
     LEFT JOIN billing.connect_visibility v ON v.order_id=o.id WHERE o.charged>0`,
  )
  return { lines, cents, orders }
}

// A simulated payment with a receipt, so the relay enforces the agreement from the first catalogue.
export async function linkedSale(
  stack: AsyncDisposableStack,
  products: SupplierAgreement['products'],
  send: Transport,
) {
  const { cash, epoch, agree, fixture, app } = await agreedCloud(stack)
  const config = relayConfig({
    ...relaySettings,
    dataforseo: { ...relaySettings.dataforseo, login: 'relay@example.org' },
  })
  const id = await agree({
    channel: 'connect',
    accountHash: config.accounts.dataforseo,
    products,
    uses: ['wallet', 'connect', 'app', 'export'],
  })
  await limitConnect(cash, 5000, 'test')
  await setPurchaseChannel(cash, { channel: 'connect', supplier: 'dataforseo', open: true, by: 'test' })
  const linked = await pairInstallation(stack, { admin: cash, fixture }, app, config, send)
  return {
    ...linked,
    cloud: { admin: cash },
    revoke: async () => assert.ok(await revokeAgreement(cash, epoch, id)),
  }
}

export async function linkedInstallation(
  stack: AsyncDisposableStack,
  products: string[],
  send: Transport,
  uses = ['wallet', 'connect', 'app', 'export'],
  // The access of Crawl Foundry to the second supplier.
  seranking?: { account: string; apiKey: string },
) {
  const config = relayConfig({ ...relaySettings, seranking })
  const cloud = stack.use(await connectCloud())
  const { org, owner } = cloud.fixture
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
  // Crawl Foundry replaces its agreement with the supplier. null ends it.
  const agree = async (next: string[] | null, endsAt: number | null = null) => {
    await cloud.admin.query(
      "UPDATE billing.supplier_agreement SET revoked_at=billing.now_ms() WHERE channel='connect' AND revoked_at IS NULL",
    )
    if (next)
      await cloud.admin.query(
        `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,ends_at,created_at)
         VALUES($1,'connect','dataforseo',$2,$3::text[],$4::text[],'test',$5,1,$6,billing.now_ms())`,
        [cloud.epoch, config.accounts.dataforseo, products, next, 'e'.repeat(64), endsAt],
      )
  }
  await agree(uses)
  return { cloud, agree, ...(await pairInstallation(stack, cloud, cloudDb, config, send)) }
}

// Also used with a normally funded Cloud where the operator controls the sale.
export async function pairInstallation(
  stack: AsyncDisposableStack,
  cloud: Pick<TestSystem, 'admin' | 'fixture'>,
  cloudDb: TestSystem['app'],
  config: ReturnType<typeof relayConfig>,
  send: Transport,
) {
  const { org, owner } = cloud.fixture
  const own = stack.use(await setup())
  const relay = createRelay({
    config,
    db: cloudDb,
    store: connectLinks.relayStore(cloudDb),
    supplier: supplierAccount(config, send),
    patience: 400,
  })

  const wire = { line: straight }
  const server = serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request: Request) => {
      const action = /"action":"(\w+)"/.exec(await request.clone().text())?.[1] ?? ''
      return wire.line(action, async () => relay.app.fetch(request))
    },
  })
  await once(server, 'listening')
  stack.defer(() => new Promise<void>((done) => server.close(() => done())))
  const address = 'http://127.0.0.1:' + String((server.address() as AddressInfo).port)
  const before = { relay: process.env.CF_CONNECT_RELAY, keys: process.env.CF_CONNECT_RELAY_KEYS }
  process.env.CF_CONNECT_RELAY = address
  process.env.CF_CONNECT_RELAY_KEYS = config.identity.publicKey
  stack.defer(() => {
    if (before.relay === undefined) delete process.env.CF_CONNECT_RELAY
    else process.env.CF_CONNECT_RELAY = before.relay
    if (before.keys === undefined) delete process.env.CF_CONNECT_RELAY_KEYS
    else process.env.CF_CONNECT_RELAY_KEYS = before.keys
  })

  // The installation connects and gives its organization a share.
  const { a, org: team, owner: operator } = own.fixture
  await own.admin.query('UPDATE app.installation SET operator_id=$1', [operator.subject])
  const worker = await own.worker()
  stack.defer(() => worker.close())
  const connectionKey = randomBytes(32)
  const access = { keys: [config.identity.publicKey], cloud: config.cloud, post: relayPost(address) }
  const hub = providerHub(own.app, connectionKey)
  const service = connectService(
    own.app,
    connectionKey,
    'https://seo.example',
    async () => void (await hub.refresh()),
    { access, ticket: undefined },
  )
  const started = await service.act(operator, { action: 'start' })
  const id = started.view.attempt?.url.slice(-36)
  assert.ok(id)
  await connectCloudService(cloudDb).decide(owner, org, id, {
    approve: true,
    label: 'Studio',
    monthlyLimit: 5000,
    dailyLimit: null,
  })
  const { view } = await service.act(operator, { action: 'collect' })
  assert.ok(view.link)
  const link = view.link.id
  const share = view.organizations.find((o) => o.id === team)
  assert.ok(share)
  const shared = await service.act(operator, {
    action: 'share',
    link: view.link.id,
    organizationId: team,
    cents: 4000,
    revision: share.revision,
  })
  assert.equal(shared.issue, null)
  await hub.refresh()
  const scope = await hub.scopeOf(a)
  const profile = scope && hub.supplier(scope)
  assert.ok(profile)

  const sale = async (runId: string) =>
    (
      await cloud.admin.query<{ id: string; state: string; charged: number | null }>(
        'SELECT id,state,charged::int FROM billing.connect_sale WHERE operation_id=$1',
        [runId],
      )
    ).rows[0]!
  const wallet = async () =>
    (
      await cloud.admin.query<{ balance: number; reserved: number }>(
        'SELECT balance::int,reserved::int FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows[0]!
  const held = () => value<number>(own.admin, 'coalesce(sum(reserved),0)::int FROM billing.counter')
  // The operator ends the connection. What is bought from now on needs another account.
  const end = async () => {
    const { issue } = await service.act(operator, { action: 'end', link })
    assert.equal(issue, null)
    await hub.refresh()
    const now = await hub.scopeOf(a)
    return now && hub.supplier(now)
  }
  // The operator asks for the current state on the page of the connection.
  const refresh = () => service.act(operator, { action: 'refresh' })
  return {
    ...{ refresh, link, connectionKey, cloudDb, hub, service },
    own,
    team,
    worker,
    profile,
    wire,
    upkeep: linkUpkeep(worker, providerKey(connectionKey), access),
    sale,
    wallet,
    held,
    end,
  }
}
