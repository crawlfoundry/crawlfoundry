import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { welcomeService } from '@crawlfoundry/core'
import { connectCloudService } from '@crawlfoundry/core/connect-cloud'
import type { ProviderRequest } from '@crawlfoundry/core/providers'
import { connectLinks } from '@crawlfoundry/database'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { relayConfig } from '../../packages/core/src/connect-relay/config.ts'
import { exportKey, identity } from '../../packages/core/src/connect-relay/signature.ts'
import { supplierAccount } from '../../packages/core/src/connect-relay/supplier.ts'
import { products } from '../../packages/core/src/providers/dataforseo-products.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { inCloud, people, sha } from '../db/signup-fixture.ts'
import { envelope, metrics, posted, rankings } from '../keyword-supplier.ts'
import { setup } from '../setup.ts'
import { visibilityChat } from '../visibility-suppliers.ts'
import type { Request } from './old-process.ts'

function market(request: ProviderRequest, kind: 'marketLinks' | 'domainSnapshot') {
  const { path, metadata, baseUsd } = products[kind]
  const [body] = posted(request)
  assert.ok(body)
  const scope =
    kind === 'domainSnapshot'
      ? { se_type: 'google', location_code: 2276, language_code: 'de' }
      : { mode: 'as_is', custom_mode: null }
  const task = {
    id: randomUUID(),
    status_code: 20000,
    cost: Number(baseUsd),
    path: ['v3', ...path.split('/')],
    data: { ...metadata, ...body },
    result_count: 1,
    result: [{ target: body.target, ...scope, items_count: 0, total_count: 0, items: null }],
  }
  return envelope([task])
}

export async function startRelay(stack: AsyncDisposableStack) {
  const base = stack.use(await setup())
  const { operator } = await people(base)
  const cloud = stack.use(await inCloud(base)).system
  const { app, admin, fixture, epoch } = cloud
  const { org, owner, other, foreignOrg } = fixture
  const payer = connectCloudService(app)
  const config = relayConfig({
    cloud: 'https://app.crawlfoundry.com',
    key: exportKey(identity().privateKey),
    nextPublicKey: null,
    priceVersion: 2,
    eurPerUsd: '0.9',
    rateValidUntil: '2099-01-01',
    dataforseo: { login: 'test@example.com', password: 'simulation-only' },
    openrouter: { apiKey: 'simulated-simulated' },
  })
  await admin.query('UPDATE auth."user" SET "emailVerified"=true,"twoFactorEnabled"=true WHERE id=$1', [
    owner.subject,
  ])
  await admin.query("SELECT billing.set_connect_supply_limit(5000,'test')")
  for (const supplier of ['dataforseo', 'openrouter'] as const) {
    const offered =
      supplier === 'dataforseo'
        ? ['keywordMetrics', 'organic', 'domainSnapshot', 'marketLinks', 'visibility']
        : ['visibility']
    await admin.query(
      `INSERT INTO billing.supplier_agreement(epoch,channel,supplier,account_hash,products,uses,
         reference,evidence_hash,starts_at,created_at)
       VALUES($1,'connect',$2,$3,$4::text[],ARRAY['wallet','connect','app','export'],$2,$5,1,1)`,
      [epoch, supplier, config.accounts[supplier], offered, sha(supplier)],
    )
  }
  const search = rankings()
  let posts = 0
  const send = async (request: ProviderRequest) => {
    if (request.url.endsWith('user_data')) return priceReply(1000)
    if (request.method !== 'POST') return search.simulate(request)
    posts++
    if (request.url.endsWith(products.metrics.path))
      return metrics(request, { demo: true, cost: 0.01212 })
    if (request.url.endsWith(products.serp.path)) return search.simulate(request)
    for (const kind of ['marketLinks', 'domainSnapshot'] as const)
      if (request.url.endsWith(products[kind].path)) return market(request, kind)
    assert.ok(request.url.endsWith('chat/completions'))
    const { model } = JSON.parse(request.body!) as { model: string }
    return visibilityChat(model, posts)
  }
  const relay = createRelay({
    config,
    db: app,
    store: connectLinks.relayStore(app),
    supplier: supplierAccount(config, send),
  })
  async function wallet(team = org) {
    const result = await admin.query<{ balance: number; reserved: number; sales: number }>(
      `SELECT coalesce((SELECT balance FROM billing.wallet WHERE organization_id=$1),0)::int AS balance,
       coalesce((SELECT reserved FROM billing.wallet WHERE organization_id=$1),0)::int AS reserved,
       (SELECT count(*) FROM billing.connect_sale s JOIN billing.connect_grant g ON g.id=s.grant_id
          WHERE g.organization_id=$1)::int AS sales`,
      [team],
    )
    return { ...result.rows[0]!, posts }
  }
  async function welcome() {
    const gifts = welcomeService(app, randomBytes(32), () => false)
    await gifts.configure(operator, {
      active: true,
      total: 50000,
      daily: 5000,
      monthly: 50000,
      addressDays: 0,
      freeAudit: true,
    })
    for (let i = 0; i < 2; i++) assert.equal((await gifts.start(owner, org)).state, 'claimed')
    assert.equal((await admin.query("SELECT FROM billing.ledger_event WHERE kind='gift'")).rowCount, 1)
  }

  const payment = (team: string, user: string) =>
    admin.query(
      `SELECT billing.grant_paid($1,gen_random_uuid(),gen_random_uuid(),$2,10000,
         billing.now_ms()-1000,11900,1900,0,2,'tax-19','eur-1')`,
      [team, user],
    )

  async function handle(request: Request) {
    if ('path' in request) {
      const response = await relay.app.request(request.path, {
        method: 'POST',
        body: JSON.stringify(request.body),
      })
      return { status: response.status, body: (await response.json()) as unknown }
    }
    if (request.action === 'origin') {
      assert.deepEqual(await payer.origin(other, org, request.id), { origin: null })
      return payer.origin(owner, org, request.id)
    }
    if (request.action === 'approve' || request.action === 'approveForeign') {
      const decision = { approve: true, label: 'Studio', monthlyLimit: 5000, dailyLimit: null }
      if (request.action === 'approveForeign') {
        await payment(foreignOrg, other.subject)
        return payer.decide(other, foreignOrg, request.id, decision)
      }
      await assert.rejects(payer.decide(other, org, request.id, decision), { code: 'not_found' })
      return payer.decide(owner, org, request.id, decision)
    }
    if (request.action === 'foreignWallet') return wallet(foreignOrg)
    if (request.action === 'revoke') return payer.change(owner, org, request.id, { action: 'end' })
    if (request.action === 'reprice') {
      config.priceVersion++
      config.eurPerUsd = '1.8'
    }
    if (request.action === 'welcome') await welcome()
    if (request.action === 'payment') await payment(org, owner.subject)
    return wallet()
  }
  return { key: config.identity.publicKey, handle }
}
