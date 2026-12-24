// An installation that is connected to a Cloud. Two real databases, a relay on
// loopback, a simulated supplier, no purchases.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { policy } from '@crawlfoundry/core'
import { connectCloudService } from '@crawlfoundry/core/connect-cloud'
import { connectService, linkUpkeep } from '@crawlfoundry/core/connect-installation'
import { providerHub, providerKey } from '@crawlfoundry/core/provider-settings'
import type { Transport } from '@crawlfoundry/core/providers'
import { connectLinks, openDatabase } from '@crawlfoundry/database'
import { relayPost } from '../../packages/core/src/connect-relay/endpoint.ts'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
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
// What happens to a request on its way. `forward` lets the relay answer it.
type Line = (action: string, forward: () => Promise<Response>) => Promise<Response>
export const straight: Line = (_, forward) => forward()
// A reply nobody can read. The installation learns nothing and does not repeat at once.
export const garbled = () => Promise.resolve(Response.json({}))

export async function linkedInstallation(
  stack: AsyncDisposableStack,
  products: string[],
  send: Transport,
) {
  const cloud = stack.use(await connectCloud())
  const own = stack.use(await setup())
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
  await cloud.admin.query(
    `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,reference,evidence_hash,starts_at,created_at)
     VALUES($1,'connect','dataforseo',$2,$4::text[],ARRAY['wallet','connect','app','export'],'test',$3,1,1)`,
    [cloud.epoch, config.accounts.dataforseo, 'e'.repeat(64), products],
  )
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
  process.env.CF_CONNECT_RELAY_KEYS = secret.publicKey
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
  const access = { keys: [secret.publicKey], cloud: cloudOrigin, post: relayPost(address) }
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
  return {
    own,
    cloud,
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
