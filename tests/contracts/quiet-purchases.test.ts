import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { quietPurchaseHeader } from '@crawlfoundry/contracts/account'
import { KeywordOrder } from '@crawlfoundry/contracts/keyword-orders'
import { MarketOrder, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { account, type Database } from '@crawlfoundry/database'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { ok } from '../features.ts'
import { confirmation, exampleRates, orderFixture } from '../keyword-orders.ts'

const quiet = (total: string | number) => ({ [quietPurchaseHeader]: String(total) })

await test('a change from another session wins before a direct start and leaves explicit consent and replays intact', async () => {
  const rates = exampleRates({ channel: 'selfhost' })
  await using site = await local({
    worker: false,
    marketPurchases: { manual: true },
    providers: { keywordRates: rates },
  })
  await using t = await orderFixture(rates, site)
  const { a, owner, org } = site.fixture
  const { call } = t.user
  const rate = site.marketSupplier?.marketLinks
  assert.ok(rate)
  rate.maximumCents = 3
  const offer = async (domain: string) =>
    MarketQuote.parse(
      await ok(
        await call('documents/quote-market', {
          selection: {
            domain,
            kind: 'marketLinks',
            from: '2025-11-01',
            to: '2025-11-30',
            page: 1,
            market: {
              engine: 'google',
              market: 'DE',
              language: 'de',
              device: 'desktop',
              location: null,
            },
          },
          refresh: false,
          report: { type: 'linkHistory' },
        }),
      ),
    )
  const buy = ({ id, maximumCents, priceVersion }: MarketQuote, total?: number | string) =>
    call(
      'documents/buy-market',
      { id, maximumCents, priceVersion, confirmed: true },
      a,
      total === undefined ? {} : quiet(total),
    )
  const save = (enabled: boolean, limitCents = 10, db = site.db) =>
    account.update(db, owner, { action: 'purchases', purchases: { quiet: enabled, limitCents } })
  const reserved = async () =>
    (
      await t.db.query<{ reserved: number }>(
        'SELECT reserved FROM billing.wallet WHERE organization_id=$1',
        [org],
      )
    ).rows[0]!.reserved
  const quote = await offer('rosen.example')
  assert.equal(quote.maximumCents, 3)
  for (const bad of ['', '3.0', '3, 3', '-3', '03', 'NaN'])
    await expectProblem(await buy(quote, bad), 400, 'invalid_request')
  await expectProblem(
    await call(
      'keyword-discovery/runs/1/orders',
      { id: randomUUID(), priceVersion: 1, maximumCents: 2, confirmed: true },
      a,
      { 'Idempotency-Key': randomUUID(), ...quiet('2.5') },
    ),
    400,
    'invalid_request',
  )
  await expectProblem(await buy(quote, 2), 409, 'conflict')
  // Hold the first-ever preference change just before commit. The other
  // session must wait and then see the new setting in the workspace transaction.
  const staged = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const paused: Database = {
    ...site.db,
    write: (actor, run) =>
      site.db.write(actor, async (tx, queue) => {
        const state = await run(tx, queue)
        staged.resolve()
        await finish.promise
        return state
      }),
  }
  const writing = save(false, 10, paused)
  await Promise.race([staged.promise, writing])
  const pending = buy(quote, 6)
  const stale = account.update(site.db, owner, {
    action: 'purchases',
    purchases: { quiet: true, limitCents: 50 },
    expected: { quiet: true, limitCents: 10 },
  })
  try {
    let waiting = false
    for (let i = 0; i < 120 && !waiting; i++) {
      waiting = !!(
        await t.db.query(
          "SELECT FROM pg_locks WHERE locktype='advisory' AND mode='ShareLock' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())",
        )
      ).rowCount
      if (!waiting) await wait(20)
    }
    assert.ok(waiting)
  } finally {
    finish.resolve()
    await writing
  }
  await expectProblem(await pending, 409, 'conflict')
  assert.equal(await stale, null)
  assert.equal(await reserved(), 0)
  assert.equal((await t.db.query("SELECT FROM pgboss.job WHERE name='market-data-v1'")).rowCount, 0)
  // A new explicit click can use the same unconsumed offer.
  assert.equal(MarketOrder.parse(await ok(await buy(quote))).state, 'queued')
  assert.equal(await reserved(), 3)
  const second = await offer('tulpen.example')
  await save(true, 100)
  await expectProblem(await buy(second, 10), 409, 'conflict')
  await save(true, 6)
  await expectProblem(await buy(second, 6), 409, 'conflict')
  await save(true, 7)
  const order = MarketOrder.parse(await ok(await buy(second, 6)))
  await save(false)
  assert.deepEqual(MarketOrder.parse(await ok(await buy(second, 6))), order)
  assert.deepEqual(MarketOrder.parse(await ok(await buy(second))), order)
  assert.equal(await reserved(), 6)

  // An operator invoice has a zero wallet price. Its real EUR budget is still
  // the lower bound for each part of the selection.
  const tracking = await t.offer(await t.add(['Hecken']), { kind: 'tracking', depth: 10, fresh: true })
  assert.equal(tracking.maximumCents, 0)
  assert.equal(tracking.externalUsd, rates.serp10)
  const key = randomUUID()
  const place = (total: number | string) =>
    call('keywords/orders', confirmation(tracking), a, { 'Idempotency-Key': key, ...quiet(total) })
  await expectProblem(await place('x'), 400, 'invalid_request')
  await expectProblem(await place(6), 409, 'conflict')
  await save(true, 6)
  await expectProblem(await place(1), 409, 'conflict')
  await expectProblem(await place(6), 409, 'conflict')
  const first = KeywordOrder.parse(await (await place(5)).json())
  assert.equal(first.id, tracking.id)
  await save(false)
  assert.deepEqual(KeywordOrder.parse(await (await place(5)).json()), first)
  assert.deepEqual(KeywordOrder.parse(await (await t.order(tracking, key)).json()), first)
})
