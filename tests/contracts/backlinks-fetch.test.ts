import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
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
