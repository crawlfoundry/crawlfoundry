import { maintain, requireKeywordIdle } from '@crawlfoundry/database/operator'
import { Dashboard } from '@crawlfoundry/contracts/audit'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { MarketOffers, MarketSelection } from '@crawlfoundry/contracts/market-library'
import { MarketQuote, MarketOrder } from '@crawlfoundry/contracts/market-orders'
import { policy } from '@crawlfoundry/core'
import { simulatedMarket } from '@crawlfoundry/core/market-supplier'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { openDatabase } from '@crawlfoundry/database'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { login, expectProblem } from '../client.ts'

const selection = MarketSelection.parse({
  domain: 'shop.example',
  kind: 'domainSnapshot',
  from: '2025-11-01',
  to: '2025-11-30',
  page: 1,
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
})
const quotePath = 'documents/quote-market',
  buy = 'documents/buy-market'
const consent = ({ id, priceVersion, maximumCents }: MarketQuote) => ({
  id,
  priceVersion,
  maximumCents,
  confirmed: true,
})
await test('market consent, reservations, recovery and settlement are scoped and idempotent', async () => {
  await using site = await local({ worker: false, marketPurchases: { manual: true } })
  const config = site.marketSupplier
  assert.ok(config)
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  const wallet = async () =>
    (
      await db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
        site.fixture.org,
      ])
    ).rows[0] as unknown
  const { call } = await featureClient(site, 'owner')
  const request = { selection, refresh: false }
  const offer = async (s = selection, refresh = false) =>
    MarketQuote.parse(await ok(await call(quotePath, { selection: s, refresh })))
  const order = async (q: MarketQuote) => MarketOrder.parse(await ok(await call(buy, consent(q))))
  const status = async () =>
    MarketOffers.parse(await ok(await call('documents/market-offers', selection)))
  const reader = await featureClient(site, 'reader')
  await expectProblem(await reader.call(quotePath, request), 403)
  assert.equal((await status()).purchase?.simulated, true)
  const q = await offer()
  assert.equal(q.availableCents, 1000)
  assert.equal(q.maximumCents, 17)
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  await expectProblem(await call(buy, { ...consent(q), confirmed: false }), 400)
  await expectProblem(await call(buy, { ...consent(q), maximumCents: 1 }), 409)
  await expectProblem(await call(buy, consent(q), site.fixture.b), 409)
  const expired = await offer()
  await db.query('UPDATE jobs.market_order SET created_at=1,expires_at=2 WHERE id=$1', [expired.id])
  await expectProblem(await call(buy, consent(expired)), 409)
  const duplicate = await offer({ ...selection, page: 2 })
  const [one, two] = await Promise.all([order(q), order(q)])
  assert.deepEqual(one, two)
  assert.equal(one.state, 'queued')
  await expectProblem(await call(buy, consent(duplicate)), 409)
  await assert.rejects(requireKeywordIdle(db), /market orders/)
  assert.partialDeepStrictEqual(await maintain(site.urls.migrate, site.epoch, { action: 'status' }), {
    marketPending: 1,
  })
  const pending = await offer(selection, true)
  assert.equal(pending.pending, true)
  assert.equal(pending.maximumCents, 0)
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 17 })
  assert.equal((await db.query("SELECT FROM pgboss.job WHERE name='market-data-v1'")).rowCount, 1)
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  resources.defer(() => worker.close())
  const stop = new AbortController()
  resources.defer(() => stop.abort())
  const calls: string[] = []
  let mode: 'complete' | 'failed' | 'pending' = 'complete'
  const send = simulatedMarket(config, () => mode)
  const processor = () =>
    marketProcessor(worker, stop.signal, {
      config,
      send: async (req) => {
        calls.push(req.method ?? 'GET')
        const reply = await send(req)
        if (calls.length === 1) throw new Error('Supplier accepted but reply lost')
        return reply.replace('"chargedCents":17', '"chargedCents":12')
      },
    })
  await processor().tick()
  assert.equal((await status()).order?.state, 'checking')
  const { tick } = processor()
  const retry = async () => {
    await db.query("UPDATE jobs.market_order SET next_check_at=0 WHERE state='checking'")
    await tick()
  }
  await retry()
  const done = await order(q)
  assert.equal(done.state, 'complete')
  assert.ok(done.documentId)
  assert.deepEqual(calls, ['POST', 'GET'])
  assert.equal(done.chargedCents, 12)
  assert.deepEqual(await wallet(), { balance: 988, reserved: 0 })
  await requireKeywordIdle(db)
  const cached = await offer()
  assert.equal(cached.documentId, done.documentId)
  assert.equal(cached.maximumCents, 0)
  // A refresh on the same day returns that day's copy. The stored copy is from yesterday here.
  assert.equal((await offer(selection, true)).maximumCents, 0)
  await db.query(
    "UPDATE data.domain_observation SET observed_day=to_char(observed_day::date-1,'YYYY-MM-DD') WHERE workspace_id=$1",
    [site.fixture.a],
  )
  const refresh = await offer(selection, true)
  assert.equal(refresh.maximumCents, 17)
  assert.equal(refresh.availableCents, 988)
  mode = 'failed'
  await order(refresh)
  await tick()
  assert.equal((await order(refresh)).state, 'failed')
  assert.deepEqual(await wallet(), { balance: 988, reserved: 0 })
  mode = 'complete'
  const repeat = await offer(selection, true)
  await order(repeat)
  await tick()
  assert.equal((await order(repeat)).documentId, done.documentId)
  assert.equal(
    (
      await db.query('SELECT FROM data.document WHERE workspace_id=$1 AND id=$2', [
        site.fixture.a,
        done.documentId,
      ])
    ).rowCount,
    1,
  )
  const links = await offer({ ...selection, kind: 'marketLinks' })
  assert.equal(links.maximumCents, 9)
  mode = 'pending'
  await order(links)
  await tick()
  await db.query('UPDATE jobs.market_order SET sent_at=sent_at-86400001 WHERE id=$1', [links.id])
  await retry()
  assert.equal((await order(links)).state, 'unresolved')
  assert.equal((await offer({ ...selection, kind: 'marketLinks' }, true)).pending, true)
  assert.deepEqual(await wallet(), { balance: 976, reserved: 0 })
  assert.partialDeepStrictEqual(await maintain(site.urls.migrate, site.epoch, { action: 'status' }), {
    marketAlerts: [{ reference: links.id, maximumCents: 9, chargedCents: 0 }],
  })
})

await test('direct invoice honours repricing, late budget limits and revocation without wallet debits', async () => {
  await using site = await local({ worker: false, marketPurchases: { manual: true } })
  const config = site.marketSupplier
  assert.ok(config)
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  const { org } = site.fixture
  const { call, data } = await featureClient(site, 'owner')
  const request = { selection, refresh: false }
  const offer = async (s = selection) =>
    MarketQuote.parse(await ok(await call(quotePath, { ...request, selection: s })))
  const changed = await offer()
  // Fixture-only change of payer. The transport below never contacts the network.
  const send = simulatedMarket(config)
  config.simulated = false
  config.dailyBudgetCents = 22
  await expectProblem(await call(buy, consent(changed)), 409)
  const q = await offer()
  assert.equal(q.availableCents, 22)
  assert.equal(q.simulated, false)
  const other = await offer({ ...selection, kind: 'marketLinks' })
  await ok(await call(buy, consent(q)))
  await expectProblem(await call(buy, consent(other)), 429)
  const o = data.directory?.organizations.find((row) => row.organizationId === org)
  assert.ok(o)
  const cookie = await login(site, 'owner')
  const dashboard = Dashboard.parse(
    await ok(await fetch(site.origin + '/api/v1/dashboard', { headers: { cookie } })),
  )
  const limit = (maximumCents: number) =>
    fetch(site.origin + '/api/v1/organizations/' + org + '/change', {
      method: 'POST',
      headers: {
        cookie,
        origin: site.origin,
        'Content-Type': 'application/json',
        'X-Crawl-Session': dashboard.identity.session,
        'X-Crawl-Access': o.accessRevision,
      },
      body: JSON.stringify({ revision: o.revision, change: { action: 'dailyLimit', maximumCents } }),
    })
  await expectProblem(await limit(16), 429)
  await ok(await limit(18))
  const budget = async () =>
    (
      await db.query<{ reserved: number; consumed: number }>(
        "SELECT reserved,consumed FROM billing.counter c JOIN billing.budget b ON c.budget=b.id WHERE b.unit='cents' AND b.period='daily' AND b.subject=$1",
        [org],
      )
    ).rows
  assert.deepEqual(await budget(), [{ reserved: 17, consumed: 0 }])
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  resources.defer(() => worker.close())
  const stop = new AbortController()
  resources.defer(() => stop.abort())
  let sent = 0
  const { tick } = marketProcessor(worker, stop.signal, {
    config,
    send: async (req) => {
      sent++
      const raw = await send(req)
      return raw.replace('"chargedCents":17', '"chargedCents":8')
    },
  })
  await tick()
  assert.equal(sent, 1)
  assert.deepEqual(await budget(), [{ reserved: 0, consumed: 8 }])
  const links = await offer({ ...selection, kind: 'marketLinks' })
  assert.equal(links.availableCents, 10)
  await ok(await call(buy, consent(links)))
  await db.query('UPDATE app.membership SET active=false WHERE organization_id=$1 AND user_id=$2', [
    org,
    site.fixture.owner.subject,
  ])
  await tick()
  assert.equal(sent, 1)
  assert.deepEqual(await budget(), [{ reserved: 0, consumed: 8 }])
  assert.equal((await db.query("SELECT FROM billing.ledger_event WHERE source='market'")).rowCount, 0)
})
