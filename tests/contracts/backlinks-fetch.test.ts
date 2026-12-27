import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { BacklinkOffer, BacklinkPurchased } from '@crawlfoundry/contracts/agent/market-data'
import { BacklinkPrices } from '@crawlfoundry/contracts/backlinks'
import { LinkMarksChanged } from '@crawlfoundry/contracts/link-insights'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { MarketOrder, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem } from '../client.ts'

const today = new Date().toISOString().slice(0, 10)
const consent = ({ id, priceVersion, maximumCents }: MarketQuote) => ({
  id,
  priceVersion,
  maximumCents,
  confirmed: true,
})

await test('backlink orders, marks and tasks reject missing inputs', async () => {
  await using site = await local({ worker: false })
  const { call } = await featureClient(site, 'owner')
  for (const route of ['preview', 'buy', 'mark', 'tasks/gaps', 'tasks/lost']) {
    const response = await call('backlinks/' + route, {})
    assert.equal(response.status, 400, route)
    await expectProblem(response, 400, 'invalid_request')
  }
})

// One backlink fetch is a dozen small orders. A hanging job of the website, such as a
// ranking check that may stay open for a day, must not hold them back.
await test('a backlink fetch buys every part while another job of the website holds its slot', async () => {
  await using site = await local({ worker: false, marketPurchases: { manual: true } })
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  const { call, data } = await featureClient(site, 'owner')
  const domain = data.sites.find((row) => row.workspaceId === site.fixture.a)?.domain
  assert.ok(domain)
  const selection = (target = domain) =>
    MarketSelection.parse({
      kind: 'marketLinks',
      domain: target,
      market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
      from: today,
      to: today,
      page: 1,
    })
  const quote = async (type: string, target = domain) =>
    MarketQuote.parse(
      await ok(
        await call('documents/quote-market', {
          selection: selection(target),
          refresh: true,
          report: { type },
        }),
      ),
    )
  const slot = async () =>
    (
      await db.query<{ reserved: number }>(
        `SELECT c.reserved FROM billing.counter c JOIN billing.budget b ON b.id=c.budget
         WHERE b.kind='workspace' AND b.subject=$1 AND b.period='parallel'`,
        [site.fixture.a],
      )
    ).rows[0]?.reserved
  // A hanging job of the website holds the only parallel slot.
  await db.query(
    `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
     VALUES(gen_random_uuid(),'workspace',$1,'jobs','parallel',1) ON CONFLICT DO NOTHING`,
    [site.fixture.a],
  )
  await db.query(
    `INSERT INTO billing.counter(budget,"window",reserved)
     SELECT id,'parallel',1 FROM billing.budget WHERE kind='workspace' AND subject=$1 AND period='parallel'
     ON CONFLICT(budget,"window") DO UPDATE SET reserved=1`,
    [site.fixture.a],
  )
  assert.equal(await slot(), 1)

  const parts = ['linkTotals', 'linkChanges', 'linkHistory']
  const quotes = await Promise.all(parts.map((type) => quote(type)))
  for (const q of quotes) assert.ok(q.availableCents >= q.maximumCents, 'a held slot hides no budget')
  for (const q of quotes) {
    const order = MarketOrder.parse(await ok(await call('documents/buy-market', consent(q))))
    assert.equal(order.state, 'queued')
  }
  // Purchases take no slot and no daily job count, and leave the held slot untouched.
  assert.equal(await slot(), 1)
  const holds = await db.query(
    `SELECT FROM billing.market_hold h JOIN billing.budget b ON b.id=h.budget
     WHERE b.unit<>'cents' AND h.order_id=ANY($1::uuid[])`,
    [quotes.map((q) => q.id)],
  )
  assert.equal(holds.rowCount, 0)

  // Too many open offers answer with their own code, never the general job limit.
  await db.query(
    `INSERT INTO jobs.market_order(id,workspace_id,organization_id,customer_id,epoch,actor,session_hash,
       access_stamp,modules_stamp,scope_key,purchase_key,plan,kind,state,price,price_version,created_at,expires_at)
     SELECT gen_random_uuid(),workspace_id,organization_id,customer_id,epoch,actor,session_hash,access_stamp,
       modules_stamp,scope_key,purchase_key,plan,kind,'quoted',price,price_version,created_at,expires_at
     FROM jobs.market_order, generate_series(1,100) n WHERE id=$1`,
    [quotes[0]?.id],
  )
  await expectProblem(
    await call('documents/quote-market', {
      selection: selection('neu.example'),
      refresh: true,
      report: { type: 'linkTotals' },
    }),
    429,
    'quotes_open',
  )

  // A failed part keeps its short reason, costs nothing and shows on the situation.
  const failedId = quotes[2]?.id
  await db.query(
    `UPDATE jobs.market_order SET state='failed',settled_at=created_at,charged=0,failure='unreadable'
     WHERE id=$1`,
    [failedId],
  )
  await expectProblem(
    await call('documents/quote-market', {
      selection: selection('neu.example'),
      refresh: true,
      report: { type: 'linkTotals' },
    }),
    429,
    'quotes_open',
  )
  await db.query(`DELETE FROM jobs.market_order WHERE state='quoted'`)
  const view = (await ok(await call('backlinks/view', { domain, span: 30 }))) as {
    failed: { domain: string; module: string; reason: string | null; at: number }[]
  }
  assert.deepEqual(view.failed, [
    { domain, module: 'linkHistory', reason: 'unreadable', at: view.failed[0]?.at },
  ])
  // The reason is a short code of the list, never free text.
  await assert.rejects(
    db.query(`UPDATE jobs.market_order SET failure='timeout: {"raw": 1}' WHERE id=$1`, [failedId]),
  )
})

await test('one maximum authorizes the selected packages exactly once', async () => {
  await using site = await local({ worker: false, marketPurchases: { manual: true } })
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  const { call } = await featureClient(site, 'owner')
  const domain = 'linkpaket.example'
  const prices = BacklinkPrices.parse(await ok(await call('backlinks/prices', { domain })))
  const selected = prices.packages?.filter((p) => p.selected)
  assert.deepEqual(
    selected?.map((p) => p.id),
    ['overview', 'links'],
  )
  const quote = BacklinkOffer.parse(
    await ok(
      await call('backlinks/preview', {
        domain,
        packages: ['overview', 'links', 'overview'],
      }),
    ),
  )
  assert.equal(quote.state, 'ready')
  assert.equal(quote.orders.length, 10)
  assert.equal(
    quote.maximumCents,
    selected?.reduce((sum, p) => sum + (p.maximumCents ?? 0), 0),
  )
  assert.equal(quote.items.filter((item) => item.item === 'link_figures').length, 1)
  assert.ok(quote.items.some((item) => item.item === 'lost_links'))
  assert.equal(quote.items.filter((item) => item.item === 'best_links').length, 1)
  const { orders, maximumCents } = quote
  const confirm = { orders, maximumCents, confirmed: true }
  await expectProblem(
    await call('backlinks/buy', { ...confirm, maximumCents: maximumCents + 1 }),
    400,
    'invalid_request',
  )
  const buy = async () => BacklinkPurchased.parse(await ok(await call('backlinks/buy', confirm)))
  const bought = await buy()
  assert.deepEqual(await buy(), bought)
  const saved = await db.query(
    `SELECT count(*)::integer AS booked, sum(price)::integer AS cents,
       count(*) FILTER (WHERE plan->>'lost'='true')::integer AS lost
     FROM jobs.market_order WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND state='queued'`,
    [site.fixture.a, bought.orders],
  )
  assert.deepEqual(saved.rows, [{ booked: 10, cents: maximumCents, lost: 1 }])
  const again = BacklinkOffer.parse(
    await ok(await call('backlinks/preview', { domain, packages: ['overview'] })),
  )
  assert.equal(again.maximumCents, 0)
  assert.equal(again.state, 'nothing_to_buy')
})

await test('link checks, marks and tasks use the website rights in the app', async () => {
  await using site = await local({ worker: false })
  const { call } = await featureClient(site, 'owner')
  const reader = await featureClient(site, 'reader')
  const mark = { domains: ['magazin.example'], flag: 'important' }
  assert.equal(LinkMarksChanged.parse(await ok(await call('backlinks/mark', mark))).changed, 1)
  await expectProblem(await reader.call('backlinks/mark', mark), 403, 'forbidden')
  await expectProblem(await reader.call('backlinks/verify', {}), 403, 'forbidden')
  await expectProblem(await call('backlinks/verify', { domain: 'ohne-liste.example' }), 404, 'not_found')
  for (const kind of ['lost', 'gaps']) {
    await expectProblem(
      await call('backlinks/tasks/' + kind, {
        domains: ['nicht-gespeichert.example'],
      }),
      400,
      'invalid_request',
    )
  }
})

await test('one referring domain requires a capped preview and explicit consent', async () => {
  await using site = await local({ worker: false, marketPurchases: { manual: true } })
  const { call } = await featureClient(site, 'owner')
  const ask = { domain: 'garten.example', packages: ['links'], referrer: 'magazin.example' }
  await expectProblem(await call('backlinks/preview', { ...ask, rows: 1001 }), 400, 'invalid_request')
  const offer = BacklinkOffer.parse(await ok(await call('backlinks/preview', ask)))
  assert.equal(offer.orders.length, 1)
  assert.equal(offer.items[0]?.item, 'referrer_links')
  assert.equal(offer.maximumCents, offer.items[0]?.cents)
  assert.ok(offer.maximumCents > 0)
  const consent = { orders: offer.orders, maximumCents: offer.maximumCents }
  await expectProblem(await call('backlinks/buy', consent), 400, 'invalid_request')
  const bought = await ok(await call('backlinks/buy', { ...consent, confirmed: true }))
  assert.equal(BacklinkPurchased.parse(bought).orders.length, 1)
})
