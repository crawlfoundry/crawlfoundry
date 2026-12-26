import { priceReply } from '../dataforseo-rates.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { MarketOffers, MarketSelection } from '@crawlfoundry/contracts/market-library'
import { MarketQuote, MarketOrder } from '@crawlfoundry/contracts/market-orders'
import { policy } from '@crawlfoundry/core'
import { productionSupplier } from '@crawlfoundry/core/market-supplier-secret'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { openDatabase } from '@crawlfoundry/database'
import { maintain } from '@crawlfoundry/database/operator'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'

const scope = { se_type: 'google', location_code: 2276, language_code: 'de' }
const domain = 'shop.example'
const row = {
  se_type: 'google',
  keyword_data: { ...scope, keyword: 'Sportschuhe' },
  ranked_serp_element: {
    se_type: 'google',
    is_lost: false,
    serp_item: {
      se_type: 'google',
      type: 'organic',
      rank_group: 4,
      domain,
      url: 'https://shop.example/shop?key=private',
    },
  },
}
const link = {
  type: 'backlink',
  domain_from: 'ref.example',
  domain_to: domain,
  url_from: 'https://ref.example/a',
  url_to: 'https://shop.example/',
  is_lost: false,
}
const consent = (q: MarketQuote) => ({
  id: q.id,
  priceVersion: q.priceVersion,
  maximumCents: q.maximumCents,
  externalUsd: q.pricing?.externalUsd,
  confirmed: true,
})

await test('direct market invoice, lost Live data and a late receipt never debit the platform or resend a purchase', async () => {
  await using site = await local({ worker: false, marketPurchases: { manual: true } })
  const config = site.marketSupplier
  assert.ok(config)
  // Replace only this in-memory fixture, with an explicit transport below. No worker runs in local().
  delete config.bearer
  Object.assign(
    config,
    productionSupplier.parse({
      provider: 'dataforseo',
      login: 'test@example.org',
      password: 'only-a-test',
      keepCopy: true,
      grantId: config.grantId,
      customerId: config.customerId,
      workspaceId: config.workspaceId,
      organizationId: config.organizationId,
      validUntil: Date.now() + 3600000,
      priceVersion: 2,
      dailyBudgetCents: 50,
      eurPerUsd: '0.95',
      domainSnapshot: { rows: 100 },
      marketLinks: { rows: 50 },
    }),
  )
  const day = new Date().toISOString().slice(0, 10)
  const target = MarketSelection.parse({
    domain,
    kind: 'domainSnapshot',
    from: day,
    to: day,
    page: 1,
    market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
  })
  const links = { ...target, kind: 'marketLinks' } as const
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  resources.defer(() => worker.close())
  const { call } = await featureClient(site, 'owner')
  const ask = 'documents/quote-market',
    buy = 'documents/buy-market'
  const quote = async (selection = target, refresh = false) =>
    MarketQuote.parse(await ok(await call(ask, { selection, refresh })))
  const confirm = async (q: MarketQuote) => MarketOrder.parse(await ok(await call(buy, consent(q))))
  const offers = async (s: MarketSelection) =>
    MarketOffers.parse(await ok(await call('documents/market-offers', s)))
  assert.equal((await offers(target)).purchase?.direct, true)
  const previous = { ...target, from: '2020-01-01', to: '2020-03-01' }
  assert.equal((await offers(previous)).purchase?.unavailable, 'period')
  for (const selection of [
    previous,
    { ...target, market: { ...target.market, device: 'mobile' } },
    { ...target, market: { ...target.market, location: 'Berlin' } },
  ])
    assert.equal((await call(ask, { selection, refresh: true })).ok, false)
  const q = await quote()
  assert.equal(q.maximumCents, 3)
  assert.deepEqual(q.pricing, {
    baseUsd: '0.012',
    rowUsd: '0.00012',
    externalUsd: '0.024',
    eurPerUsd: '0.95',
  })
  assert.equal(q.availableCents, 50)
  await expectProblem(await call(buy, { ...consent(q), externalUsd: '0.0001' }), 409)
  await expectProblem(await call(buy, { ...consent(q), externalUsd: undefined }), 409)
  await expectProblem(await call(buy, consent(q), site.fixture.b), 409)
  const changed = await quote()
  config.priceVersion++
  await expectProblem(await call(buy, consent(changed)), 409)
  config.priceVersion--
  const [first, again] = await Promise.all([confirm(q), confirm(q)])
  assert.deepEqual(first, again)
  assert.equal(first.externalUsd, '0.024')
  assert.equal(first.actualUsd, null)
  assert.equal((await quote(links)).availableCents, 47)
  assert.equal((await quote(target, true)).pending, true)
  type Payload = { target: string; tag: string; limit: number }
  let mode: 'ok' | 'lost' | 'wrong' = 'ok'
  const purchases: { url: string; task: Payload; authorization: string | undefined }[] = []
  let queries = 0
  let lostAt = Date.now()
  const originalId = randomUUID()
  const processor = () =>
    marketProcessor(worker, new AbortController().signal, {
      config,
      send: async (req) => {
        if (req.url.endsWith('/appendix/user_data')) return Promise.resolve(priceReply())
        const [body] = JSON.parse(req.body ?? '[]') as [Payload]
        const path = new URL(req.url).pathname.slice(1).split('/')
        const api = path[1]
        if (path[2] === 'id_list') {
          queries++
          const metadata = { ...purchases.at(-1)?.task, api, function: 'backlinks' }
          return JSON.stringify({
            status_code: 20000,
            cost: 0,
            tasks_count: 1,
            tasks_error: 0,
            tasks: [
              {
                status_code: 20000,
                cost: 0,
                path,
                result_count: 1,
                result: [
                  {
                    id: originalId,
                    url: 'v3/backlinks/backlinks/live',
                    status: '20000',
                    cost: 0.024036,
                    datetime_posted:
                      new Date(lostAt).toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
                    metadata,
                  },
                ],
              },
            ],
          })
        }
        purchases.push({ url: req.url, task: body, authorization: req.headers?.authorization })
        if (mode === 'lost') throw Error('Invoice created, delivery interrupted')
        const isLinks = api === 'backlinks'
        const cost = isLinks ? 0.024036 : 0.01212
        const result = {
          target: mode === 'wrong' ? 'other.example' : domain,
          total_count: 2,
          items_count: 1,
          ...(isLinks ? { mode: 'as_is', items: [link] } : { ...scope, items: [row] }),
        }
        return JSON.stringify({
          status_code: 20000,
          cost,
          tasks_count: 1,
          tasks_error: 0,
          tasks: [
            {
              id: randomUUID(),
              cost,
              status_code: 20000,
              path,
              data: {
                api,
                ...(isLinks
                  ? { function: 'backlinks' }
                  : { function: 'ranked_keywords', se_type: 'google' }),
                ...body,
              },
              result_count: 1,
              result: [result],
            },
          ],
        })
      },
    })
  await Promise.all([processor().tick(), processor().tick()])
  assert.equal(purchases.length, 1)
  assert.equal(
    purchases[0]?.authorization,
    'Basic ' + Buffer.from('test@example.org:only-a-test').toString('base64'),
  )
  assert.equal(
    purchases[0]?.url,
    'https://api.dataforseo.com/v3/dataforseo_labs/google/ranked_keywords/live',
  )
  assert.partialDeepStrictEqual(purchases[0]?.task, {
    tag: q.id,
    limit: 100,
    target: domain,
    location_code: 2276,
    item_types: ['organic'],
    include_clickstream_data: false,
  })
  const done = await confirm(q)
  assert.equal(done.state, 'complete')
  assert.equal(done.actualUsd, '0.01212')
  assert.equal(done.chargedCents, 2)
  assert.ok(done.documentId)
  assert.equal((await offers(previous)).order?.documentId, null)
  const saved = await quote()
  assert.equal(saved.documentId, done.documentId)
  assert.equal(saved.maximumCents, 0)
  assert.equal(saved.pricing, undefined)
  const document = await db.query<{ body: { delivery: string } }>(
    'SELECT body FROM data.document WHERE id=$1',
    [done.documentId],
  )
  assert.equal(document.rows[0]?.body.delivery, 'purchase')
  assert.doesNotMatch(JSON.stringify(document.rows), /private|password|only-a-test/)
  const fresh = await quote(links)
  assert.equal(fresh.availableCents, 48)
  assert.equal(fresh.pricing?.externalUsd, '0.0258')
  await confirm(fresh)
  const otherMarket = MarketSelection.parse({
    ...links,
    market: { ...links.market, market: 'AT', device: 'mobile' },
  })
  assert.equal((await quote(otherMarket)).pending, true)
  assert.equal((await offers(otherMarket)).order?.id, fresh.id)
  await processor().tick()
  const complete = await confirm(fresh)
  assert.equal(complete.actualUsd, '0.024036')
  assert.ok(complete.documentId)
  assert.ok(!('backlinkRows' in complete))
  const counts = async (id: string) =>
    (
      await db.query<{ counts: unknown }>(
        `SELECT receipt->'backlinkRows' AS counts FROM jobs.market_order WHERE id=$1`,
        [id],
      )
    ).rows[0]?.counts
  assert.deepEqual(await counts(fresh.id), { index: 2, received: 1, valid: 1 })
  assert.equal(await counts(done.id), null)
  await processor().processOrder(fresh.id)
  assert.equal(purchases.length, 2)
  assert.partialDeepStrictEqual(await quote(otherMarket), {
    documentId: complete.documentId,
    maximumCents: 0,
    globalLinks: true,
  })
  assert.equal((await quote({ ...otherMarket, domain: 'another.example' })).documentId, null)
  assert.equal((await quote({ ...target, market: { ...target.market, market: 'AT' } })).documentId, null)
  // A refresh on the same day returns that day's copy. This moves the stored copies to yesterday.
  assert.equal((await quote(otherMarket, true)).documentId, complete.documentId)
  await db.query(
    "UPDATE data.domain_observation SET observed_day=to_char(observed_day::date-1,'YYYY-MM-DD')",
  )
  assert.equal((await quote(otherMarket, true)).pricing?.externalUsd, '0.0258')
  assert.equal(purchases.length, 2)
  assert.equal(purchases[1]?.url, 'https://api.dataforseo.com/v3/backlinks/backlinks/live')
  const corrupt = await quote(target, true)
  mode = 'wrong'
  await confirm(corrupt)
  await processor().tick()
  assert.partialDeepStrictEqual(await confirm(corrupt), {
    state: 'failed',
    documentId: null,
    actualUsd: '0.01212',
    chargedCents: 2,
  })
  const lost = await quote(links, true)
  mode = 'lost'
  await confirm(lost)
  await processor().tick()
  assert.equal((await confirm(lost)).state, 'checking')
  const count = purchases.length
  lostAt = Date.now() - 86401000
  await db.query('UPDATE jobs.market_order SET sent_at=$1,next_check_at=0 WHERE id=$2', [
    lostAt,
    lost.id,
  ])
  await processor().tick()
  assert.equal((await confirm(lost)).state, 'unresolved')
  // Revoking future purchases cannot hide an existing, outstanding invoice.
  const validUntil = config.validUntil
  config.validUntil = Date.now() - 1
  const expired = await offers(otherMarket)
  assert.equal(expired.purchase, undefined)
  assert.partialDeepStrictEqual(expired.order, { id: lost.id, state: 'unresolved', actualUsd: null })
  assert.equal((await offers({ ...otherMarket, domain: 'other.example' })).order, undefined)
  assert.equal((await offers({ ...otherMarket, kind: 'domainSnapshot' })).order, undefined)
  config.validUntil = validUntil
  // It no longer waits. The same data can be bought again, but only with a new consent.
  assert.equal((await quote(links, true)).pending, false)
  assert.partialDeepStrictEqual(await maintain(site.urls.migrate, site.epoch, { action: 'status' }), {
    marketAlerts: [{ reference: lost.id, chargedCents: null }],
  })
  const other = marketProcessor(worker, new AbortController().signal, {
    config: { ...config, grantId: randomUUID() },
    send: async () => {
      queries++
      return Promise.reject(Error())
    },
  })
  await other.reviewOrder(lost.id)
  assert.equal(queries, 0)
  await db.query('UPDATE jobs.market_order SET next_check_at=0 WHERE id=$1', [lost.id])
  await processor().tick()
  await processor().reviewOrder(lost.id)
  assert.equal(queries, 1)
  assert.equal(purchases.length, count)
  assert.partialDeepStrictEqual(await confirm(lost), {
    state: 'failed',
    documentId: null,
    actualUsd: '0.024036',
    chargedCents: 3,
  })
  // A read-only cost lookup has no page. It can never prove a zero-sized delivery.
  assert.equal(await counts(lost.id), null)
  assert.equal((await quote(links, true)).pending, false)
  assert.equal((await quote(links, true)).availableCents, 40)
  assert.deepEqual(
    (
      await db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
        site.fixture.org,
      ])
    ).rows,
    [{ balance: 1000, reserved: 0 }],
  )
  for (const tariff of [
    priceReply(0),
    priceReply().replace('3.6e-5', '3.7e-5'),
    priceReply().replace('0.024', '0.0241'),
  ]) {
    const stale = await quote(links, true)
    await confirm(stale)
    const paths: string[] = []
    await marketProcessor(worker, new AbortController().signal, {
      config,
      send: (req) => {
        paths.push(req.url)
        return Promise.resolve(tariff)
      },
    }).processOrder(stale.id)
    assert.deepEqual(paths, ['https://api.dataforseo.com/v3/appendix/user_data'])
    assert.partialDeepStrictEqual(await confirm(stale), {
      state: 'failed',
      documentId: null,
      chargedCents: 0,
      actualUsd: '0',
    })
    assert.deepEqual(
      (await db.query('SELECT sent_at,receipt FROM jobs.market_order WHERE id=$1', [stale.id])).rows,
      [{ sent_at: null, receipt: null }],
    )
    assert.equal((await quote(links, true)).availableCents, 40)
  }
  // An unreadable account check counts as an outage. The order waits unsent, asks again
  // for free after 5 minutes, 30 minutes and 3 hours and then ends without any cost.
  const waiting = await quote(links, true)
  await confirm(waiting)
  const requests: string[] = []
  const unreadable = marketProcessor(worker, new AbortController().signal, {
    config,
    send: (req) => {
      requests.push(req.method + ' ' + req.url)
      return Promise.resolve('{}')
    },
  })
  const stored = async () =>
    (
      await db.query<Record<string, unknown>>(
        'SELECT state,failure,sent_at,receipt FROM jobs.market_order WHERE id=$1',
        [waiting.id],
      )
    ).rows
  const pauses = async () =>
    (
      await db.query<{ tries: number; ended: boolean }>(
        'SELECT tries,ended_at IS NOT NULL AS ended FROM jobs.supplier_pause',
      )
    ).rows
  const budget = async () => (await quote({ ...links, domain: 'another.example' }, true)).availableCents
  const due = async () => {
    await db.query('UPDATE jobs.supplier_pause SET until=1 WHERE ended_at IS NULL')
    await db.query('UPDATE jobs.market_order SET next_check_at=1 WHERE id=$1', [waiting.id])
  }
  await unreadable.processOrder(waiting.id)
  for (let tries = 0; ; tries++) {
    assert.equal(requests.length, tries + 1)
    assert.deepEqual(await pauses(), [{ tries, ended: tries === 3 }])
    assert.deepEqual(await stored(), [{ state: 'queued', failure: null, sent_at: null, receipt: null }])
    assert.partialDeepStrictEqual(await confirm(waiting), { state: 'queued', chargedCents: null })
    assert.equal(await budget(), 37)
    if (tries === 3) break
    // Nobody asks before the pause is over.
    await unreadable.processOrder(waiting.id)
    assert.equal(requests.length, tries + 1)
    await due()
    await unreadable.processOrder(waiting.id)
  }
  await due()
  await unreadable.processOrder(waiting.id)
  assert.partialDeepStrictEqual(await confirm(waiting), {
    state: 'failed',
    documentId: null,
    chargedCents: 0,
    actualUsd: '0',
  })
  assert.deepEqual(await stored(), [{ state: 'failed', failure: 'busy', sent_at: null, receipt: null }])
  assert.equal(await budget(), 40)
  // Even a working supplier never gets the ended order again.
  mode = 'ok'
  await due()
  await processor().processOrder(waiting.id)
  assert.equal(purchases.length, count)
  assert.deepEqual(requests, Array(4).fill('GET https://api.dataforseo.com/v3/appendix/user_data'))
  const orders = await db.query('SELECT plan,receipt FROM jobs.market_order')
  assert.doesNotMatch(JSON.stringify(orders.rows), /only-a-test|test@example|private|Basic /)
})
