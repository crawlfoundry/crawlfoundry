import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { buyMarket, quoteMarket } from '@crawlfoundry/core'
import type { Transport } from '@crawlfoundry/core/providers'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { revokeAgreement, setPurchaseChannel } from '../../packages/database/src/purchase-channel.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { fingerprint } from '../cloud-metrics.ts'
import { market } from './market-channel-fixture.ts'
import { supplier, today } from './market-dispatch-fixture.ts'

await test('the Cloud sells domain data from gifts and payments under one agreement', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await agreedCloud(resources)
  const {
    app,
    worker,
    owner,
    editor,
    reader,
    a,
    org,
    other,
    foreignOrg,
    epoch,
    cash,
    wallet,
    hosted,
    paid,
  } = cloud
  const quote = (domain: string, rows = 100, actor = owner) => {
    const day = today()
    const selection = MarketSelection.parse({
      domain,
      kind: 'domainSnapshot',
      from: day,
      to: day,
      page: 1,
      market,
    })
    return quoteMarket(app, actor, a, { selection, refresh: false, rows }, hosted)
  }
  const buy = (q: Awaited<ReturnType<typeof quote>>, override: object = {}, actor = owner) =>
    buyMarket(
      app,
      actor,
      a,
      {
        id: q.id,
        confirmed: true,
        maximumCents: q.maximumCents,
        priceVersion: q.priceVersion,
        ...override,
      },
      hosted,
    )
  const { bought, send } = supplier()
  const process = (id: string, transport: Transport = send) =>
    marketProcessor(worker, new AbortController().signal, {
      config: paid(cloud.scope),
      send: transport,
    }).processOrder(id)
  const row = async (id: string) =>
    (
      await cash.query<{ state: string; failure: string | null; price: number; charged: number | null }>(
        'SELECT state,failure,price,charged FROM jobs.market_order WHERE id=$1',
        [id],
      )
    ).rows[0]

  // Nothing is for sale without the switch and the agreement.
  await assert.rejects(quote('closed.example'), { code: 'not_configured' })
  await cloud.sell(true)
  await assert.rejects(quote('closed.example'), { code: 'not_configured' })
  const agreement = await cloud.agree()

  // 0.012 + 100 × 0.00012 = 0.024 USD, with 50 % 3.6 cents, rounded up once.
  await cloud.gift(500)
  assert.deepEqual(await wallet(), { balance: 1500, reserved: 0 })
  const first = await quote('blumen.example')
  assert.equal(first.payer, 'wallet')
  assert.equal(first.maximumCents, 4)
  // The payment of 10 € lifts the daily gift limit of the same person.
  assert.equal(first.availableCents, 1500)
  assert.equal(first.pricing, undefined)
  assert.ok(!JSON.stringify(first).includes('0.024'))
  await assert.rejects(buy(first, { maximumCents: 3 }), { code: 'conflict' })
  const receipt = await buy(first)
  assert.equal(receipt.payer, 'wallet')
  await buy(first)
  assert.deepEqual(await wallet(), { balance: 1500, reserved: 4 })
  await process(first.id)
  await process(first.id)
  assert.deepEqual(bought, ['blumen.example'])
  // The invoice says 0.01212 USD: 1.818 cents, so 2 are charged and 2 return.
  assert.deepEqual(await row(first.id), { state: 'complete', failure: null, price: 4, charged: 2 })
  assert.deepEqual(await wallet(), { balance: 1498, reserved: 0 })
  assert.deepEqual(await cloud.spent(first.id), [{ kind: 'gift', cents: 2 }])
  // The report counts what the customer paid and keeps our purchase to itself.
  const report = await cash.query(
    'SELECT direct,usd,lost FROM billing.spending_orders($1,0,$2) WHERE id=$3',
    [org, Date.now(), first.id],
  )
  assert.deepEqual(report.rows, [{ direct: false, usd: null, lost: '0' }])

  // One order can use up the gift and take the rest from the payment.
  await cash.query('BEGIN')
  await cash.query("SELECT billing.purchase_reserve($1,'audit',$2,$3,1000,2,$4)", [
    org,
    randomUUID(),
    owner.subject,
    Date.now(),
  ])
  const mixed = await cash.query<{ kind: string; cents: number }>(
    `SELECT g.kind,sum(t.cents)::int AS cents FROM billing.ledger_event e
     JOIN billing.ledger_transfer t ON t.event_id=e.id JOIN billing.ledger_event g ON g.id=t.grant_id
     WHERE e.kind='reserve' AND e.cents=1000 GROUP BY g.kind ORDER BY g.kind`,
  )
  assert.deepEqual(mixed.rows, [
    { kind: 'gift', cents: 498 },
    { kind: 'paid', cents: 502 },
  ])
  await cash.query('ROLLBACK')

  // The price is shown even when the balance does not cover it.
  await cash.query('BEGIN')
  await cash.query("SELECT billing.purchase_reserve($1,'audit',$2,$3,1495,2,$4)", [
    org,
    randomUUID(),
    owner.subject,
    Date.now(),
  ])
  await cash.query('COMMIT')
  const short = await quote('arm.example')
  assert.deepEqual([short.maximumCents, short.availableCents], [4, 3])
  await assert.rejects(buy(short), { code: 'limit_reached' })
  assert.equal((await row(short.id))?.state, 'quoted')
  await cash.query(
    `SELECT billing.purchase_settle($1,'audit',source_id,0,$2) FROM billing.ledger_event
     WHERE kind='reserve' AND cents=1495`,
    [org, Date.now()],
  )
  assert.deepEqual(await wallet(), { balance: 1498, reserved: 0 })

  // The edit level buys within its own allowance, never above it. Reading buys nothing.
  await cash.query('SELECT billing.member_limit($1,$2,4)', [org, editor.subject])
  const edited = await quote('bearbeitet.example', 100, editor)
  await buy(edited, {}, editor)
  await process(edited.id)
  assert.deepEqual(await row(edited.id), { state: 'complete', failure: null, price: 4, charged: 2 })
  assert.deepEqual(await wallet(), { balance: 1496, reserved: 0 })
  await assert.rejects(async () => buy(await quote('zuviel.example', 100, editor), {}, editor), {
    code: 'spending_limit',
  })
  await assert.rejects(quote('lesen.example', 100, reader), { code: 'forbidden' })
  assert.deepEqual(await wallet(), { balance: 1496, reserved: 0 })

  // A lost answer keeps the hold, never buys twice and ends after a day.
  const lost = await quote('verloren.example')
  await buy(lost)
  let posts = 0
  const crash: Transport = (req) => {
    if (req.url.endsWith('/appendix/user_data')) return send(req)
    if (req.url.endsWith('/live')) posts++
    return Promise.reject(new Error('Lost supplier response'))
  }
  await process(lost.id, crash)
  await cash.query('UPDATE jobs.market_order SET next_check_at=1,lease_until=NULL WHERE id=$1', [
    lost.id,
  ])
  await process(lost.id, crash)
  assert.equal(posts, 1)
  assert.deepEqual(await wallet(), { balance: 1496, reserved: 4 })
  await cash.query(
    `UPDATE jobs.market_order SET next_check_at=1,lease_until=NULL,sent_at=sent_at-86400000 WHERE id=$1`,
    [lost.id],
  )
  await process(lost.id, crash)
  assert.deepEqual(await row(lost.id), { state: 'unresolved', failure: null, price: 4, charged: 0 })
  assert.deepEqual(await wallet(), { balance: 1496, reserved: 0 })

  // Another organization neither sees nor pays for this website.
  await assert.rejects(quote('fremd.example', 100, other), {
    code: 'not_found',
  })
  assert.deepEqual(await wallet(foreignOrg), { balance: 0, reserved: 0 })

  // Closing stops what was not sent and returns the hold. Values stay readable.
  const waiting = await quote('wartet.example')
  await buy(waiting)
  await cloud.sell(false)
  await process(waiting.id)
  assert.deepEqual(await row(waiting.id), { state: 'failed', failure: 'revoked', price: 4, charged: 0 })
  assert.deepEqual(await wallet(), { balance: 1496, reserved: 0 })
  await assert.rejects(quote('zu.example'), { code: 'not_configured' })
  await cloud.sell(true)
  await quote('offen.example')
  assert.equal(await revokeAgreement(cash, epoch, agreement), true)
  await assert.rejects(quote('widerrufen.example'), { code: 'not_configured' })
  assert.equal(bought.length, 2)

  // The same Cloud serves Connect under its own agreement and supplier account.
  const relay = fingerprint(randomUUID())
  const block = async (channel: string, account: string) =>
    (
      await cash.query<{ reason: string | null }>(
        "SELECT billing.purchase_block($1,'dataforseo','domainSnapshot',$2) AS reason",
        [channel, account],
      )
    ).rows[0]?.reason
  assert.notEqual(await block('connect', relay), null)
  await setPurchaseChannel(cash, {
    channel: 'connect',
    supplier: 'dataforseo',
    open: true,
    by: 'operator',
  })
  await cloud.agree({ channel: 'connect', accountHash: relay, uses: ['wallet', 'connect'] })
  assert.equal(await block('connect', relay), 'agreement')
  await cloud.agree({
    channel: 'connect',
    accountHash: relay,
    uses: ['wallet', 'connect', 'app', 'export'],
  })
  assert.equal(await block('connect', relay), null)
  assert.notEqual(await block('connect', cloud.profile), null)
  assert.notEqual(await block('cloud', cloud.profile), null)
})
