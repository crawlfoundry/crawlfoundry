import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client } from 'pg'
import { Index, Removed, Stored } from '@crawlfoundry/contracts/documents'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { MarketOrder, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { policy } from '@crawlfoundry/core'
import { simulatedMarket } from '@crawlfoundry/core/market-supplier'
import { openDatabase } from '@crawlfoundry/database'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'

const selection = MarketSelection.parse({
  domain: 'shop.example',
  kind: 'domainSnapshot',
  from: '2025-11-01',
  to: '2025-11-30',
  page: 1,
  market: { engine: 'google', market: 'DE', language: 'de', device: 'desktop', location: null },
})
const quotePath = 'documents/quote-market',
  buy = 'documents/buy-market',
  remove = 'documents/remove'
const consent = ({ id, priceVersion, maximumCents }: MarketQuote) => ({
  id,
  priceVersion,
  maximumCents,
  confirmed: true,
})

await test('deleting a purchased domain snapshot keeps the receipt, ends free reuse and never restores it', async () => {
  await using site = await local({ worker: false, marketPurchases: { manual: true } })
  const config = site.marketSupplier
  assert.ok(config)
  await using resources = new AsyncDisposableStack()
  const db = new Client({ connectionString: site.urls.migrate })
  await db.connect()
  resources.defer(() => db.end())
  const { a, b, org } = site.fixture
  const wallet = async () =>
    (await db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [org]))
      .rows[0] as unknown
  const owner = await featureClient(site, 'owner')
  const editor = await featureClient(site, 'editor')
  const reader = await featureClient(site, 'reader')
  const other = await featureClient(site, 'other')
  // A refresh on the same day returns that day's copy. This moves the stored copies to yesterday.
  const yesterday = () =>
    db.query(
      "UPDATE data.domain_observation SET observed_day=to_char(observed_day::date-1,'YYYY-MM-DD') WHERE workspace_id=$1",
      [a],
    )
  const offer = async (refresh = false) =>
    MarketQuote.parse(await ok(await owner.call(quotePath, { selection, refresh })))
  const order = async (q: MarketQuote) => MarketOrder.parse(await ok(await owner.call(buy, consent(q))))
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  resources.defer(() => worker.close())
  const stop = new AbortController()
  resources.defer(() => stop.abort())
  const { tick } = marketProcessor(worker, stop.signal, { config, send: simulatedMarket(config) })

  const q = await offer()
  await order(q)
  await tick()
  const done = await order(q)
  assert.equal(done.state, 'complete')
  assert.ok(done.documentId)
  const charged = done.chargedCents
  assert.ok(charged && charged > 0)
  const paid = await wallet()
  const path = 'documents/domainSnapshot/' + done.documentId
  const stored = Stored.parse(await ok(await owner.call(path)))
  assert.equal(stored.snapshot?.delivery, 'purchase')
  const reused = await offer()
  assert.deepEqual([reused.documentId, reused.maximumCents], [done.documentId, 0])
  const browse = { kind: 'domainSnapshot', domain: selection.domain, market: selection.market, page: 1 }
  const listed = async () => Index.parse(await ok(await owner.call('documents/browse', browse))).total
  assert.equal(await listed(), 1)

  const erase = { kind: 'domainSnapshot', id: stored.id, version: stored.version, confirmed: true }
  // Members without management rights, another organization and another workspace cannot delete.
  await expectProblem(await editor.call(remove, erase), 403)
  await expectProblem(await reader.call(remove, erase), 403)
  await expectProblem(await other.call(remove, erase), 404)
  const foreign = await owner.call(remove, erase, b)
  assert.ok([400, 403, 404].includes(foreign.status), String(foreign.status))
  await foreign.body?.cancel()
  await expectProblem(await owner.call(remove, { ...erase, version: stored.version + 1 }), 409)
  assert.equal(Stored.parse(await ok(await owner.call(path))).id, stored.id)

  const removed = Removed.parse(await ok(await owner.call(remove, erase)))
  assert.deepEqual([removed.workspaceId, removed.id], [a, stored.id])
  assert.deepEqual(Removed.parse(await ok(await owner.call(remove, erase))), removed)
  await expectProblem(await owner.call(path), 404)
  assert.equal(await listed(), 0)

  // The receipt, its charge and the wallet stay unchanged. Only the result link disappears.
  const receipt = await order(q)
  assert.deepEqual(
    [receipt.state, receipt.documentId, receipt.chargedCents],
    ['complete', null, charged],
  )
  assert.deepEqual(
    (await db.query('SELECT state,charged FROM jobs.market_order WHERE id=$1', [q.id])).rows,
    [{ state: 'complete', charged }],
  )
  assert.deepEqual(await wallet(), paid)

  // Free reuse ends. A new request needs its own quote and consent.
  const fresh = await offer()
  assert.equal(fresh.documentId, null)
  assert.equal(fresh.pending, false)
  assert.equal(fresh.maximumCents, q.maximumCents)
  assert.deepEqual(await wallet(), paid)

  // A new confirmed purchase with identical data becomes a new publication under its own ID.
  // The erased ID, its link and the earlier receipt stay gone. Each order is charged exactly once.
  const captures = async () =>
    (
      await db.query(
        `SELECT source_id AS id,sum(cents)::int AS cents FROM billing.ledger_event
         WHERE organization_id=$1 AND source='market' AND kind='capture'
         GROUP BY source_id ORDER BY min(at),source_id`,
        [org],
      )
    ).rows as unknown
  const held = async () =>
    (await db.query('SELECT reserved FROM billing.wallet WHERE organization_id=$1', [org]))
      .rows as unknown
  const reserved = await held()
  const copies = async (id: string) =>
    (await db.query('SELECT FROM data.document WHERE workspace_id=$1 AND id=$2', [a, id])).rowCount
  assert.deepEqual(await captures(), [{ id: q.id, cents: charged }])
  await order(fresh)
  await tick()
  const repeat = await order(fresh)
  assert.deepEqual([repeat.state, repeat.chargedCents], ['complete', fresh.maximumCents])
  assert.ok(repeat.documentId && repeat.documentId !== stored.id)
  await tick()
  assert.deepEqual(await order(fresh), repeat)
  const renewed = 'documents/domainSnapshot/' + repeat.documentId
  const second = Stored.parse(await ok(await owner.call(renewed)))
  assert.equal(second.snapshot?.delivery, 'purchase')
  assert.equal(await listed(), 1)
  const again = await offer()
  assert.deepEqual([again.documentId, again.maximumCents], [repeat.documentId, 0])
  await expectProblem(await owner.call(path), 404)
  assert.equal(await copies(stored.id), 0)
  assert.deepEqual(await order(q), receipt)
  assert.deepEqual(await captures(), [
    { id: q.id, cents: charged },
    { id: fresh.id, cents: repeat.chargedCents },
  ])
  assert.deepEqual(await held(), reserved)

  // A refresh confirmed before the next deletion never brings that publication back on late delivery.
  assert.equal((await offer(true)).maximumCents, 0)
  await yesterday()
  const late = await offer(true)
  assert.equal(late.maximumCents, q.maximumCents)
  await order(late)
  const eraseSecond = { kind: 'domainSnapshot', id: second.id, version: second.version, confirmed: true }
  Removed.parse(await ok(await owner.call(remove, eraseSecond)))
  await tick()
  const blocked = await order(late)
  assert.deepEqual([blocked.state, blocked.documentId], ['failed', null])
  await expectProblem(await owner.call(renewed), 404)
  assert.equal(await copies(second.id), 0)
  assert.equal(await listed(), 0)
  assert.equal((await order(fresh)).documentId, null)
  assert.deepEqual(await held(), reserved)

  // A second deliberate purchase after another deletion gets yet another ID.
  const third = await offer()
  assert.deepEqual([third.documentId, third.pending], [null, false])
  await order(third)
  await tick()
  const thirdDone = await order(third)
  assert.equal(thirdDone.state, 'complete')
  assert.ok(thirdDone.documentId && ![stored.id, second.id].includes(thirdDone.documentId))
  assert.equal(await listed(), 1)

  // Without a deletion, a paid refresh with identical data keeps reusing the existing publication.
  await yesterday()
  const refresh = await offer(true)
  await order(refresh)
  await tick()
  const kept = await order(refresh)
  assert.deepEqual([kept.state, kept.documentId], ['complete', thirdDone.documentId])
  assert.equal(await listed(), 1)
  assert.deepEqual(await captures(), [
    { id: q.id, cents: charged },
    { id: fresh.id, cents: charged },
    { id: third.id, cents: charged },
    { id: refresh.id, cents: charged },
  ])
  assert.deepEqual(await held(), reserved)
  assert.equal(await copies(stored.id), 0)
  assert.equal(await copies(second.id), 0)
})
