import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Detail, Library, MutationResult } from '@crawlfoundry/contracts/keywords'
import { KeywordOrder, type KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { keyword, keywordBatches, keywordOrderService, keywordRefresh } from '@crawlfoundry/core'
import { processKeywordOrder } from '@crawlfoundry/core/worker'
import type { Transport } from '@crawlfoundry/core/providers'
import { ok } from '../features.ts'
import { expectProblem } from '../client.ts'
import { orderFixture } from '../keyword-orders.ts'
import { clock, metrics, posted, rankings } from '../keyword-supplier.ts'

function message({ id, workspaceId, organizationId }: KeywordQuote) {
  return { v: 1 as const, id, workspaceId, organizationId }
}

await test('a complete metric is readable on a later device in the same private scope only', async () => {
  await using t = await orderFixture()
  const { add, offer, order, rates, site, user } = t
  const mobile = await add(['Sonnenblumen'])
  const q = await offer(mobile)
  assert.equal((await order(q)).status, 202)
  const worker = await t.worker()
  const at = clock(-45 * 86_400_000)
  const simulate: Transport = (request) => Promise.resolve(metrics(request, { at }))
  assert.equal(await processKeywordOrder(worker, message(q), { rates, simulate }), 'completed')
  const desktop = await add(['SONNENBLUMEN'], 'desktop')
  const reuse = await offer(desktop)
  assert.equal(reuse.maximumCents, 0)
  assert.equal(reuse.items[0]?.unit, null)
  const [target] = desktop
  assert.ok(target)
  const detail = Detail.parse(await ok(await user.call('keywords/' + target.id)))
  assert.equal(detail.entry.metrics?.value.volume, 40)
  assert.equal(detail.metricsHistory[0]?.observedAt, reuse.items[0]?.measuredAt)
  assert.equal(reuse.items[0]?.measuredAt, Date.parse(at))
  assert.ok(reuse.items[0]?.fetchedAt && reuse.items[0].fetchedAt >= q.createdAt)
  assert.equal(detail.entry.version, 0)
  await expectProblem(await order(reuse), 409)
  assert.ok((await offer(desktop, { fresh: true })).maximumCents > 0)
  assert.ok((await offer(desktop, { kind: 'serp', depth: 10 })).maximumCents > 0)
  const { owner, a, b } = site.fixture
  const orders = keywordOrderService(site.db, rates)
  const batches = keywordBatches(orders)
  const refresh = await keywordRefresh(orders, batches).preview(owner, a, {
    filter: { text: 'sonnenblumen' },
  })
  assert.deepEqual([refresh.total, refresh.due, refresh.batch], [2, 0, null])
  const batch = await batches.quote(owner, a, {
    kind: 'metrics',
    depth: null,
    fresh: false,
    selection: { kind: 'ids', ids: [target.id] },
  })
  assert.deepEqual([batch.reused, batch.maximumCents, batch.quotes], [1, 0, []])
  const search = { page: 1, order: 'volume', desc: true, device: 'desktop' }
  const result = Library.parse(await ok(await user.call('keywords/search', search)))
  assert.equal(result.withMetrics, 1)
  assert.equal(result.items[0]?.metrics?.value.volume, 40)
  const request = {
    kind: 'metrics',
    depth: null,
    fresh: false,
    targets: desktop,
  } as const
  for (const policy of [
    { ...rates, channel: 'connect' as const },
    { ...rates, accountId: randomUUID() },
  ]) {
    const switched = keywordOrderService(site.db, policy)
    const other = await switched.quote(owner, a, request)
    assert.equal(other.items[0]?.measuredAt, null)
    assert.ok(other.maximumCents > 0)
    assert.equal((await keyword(switched.db, owner, a, target.id)).entry.metrics, null)
  }
  const expired = keywordOrderService(site.db, { ...rates, validUntil: Date.now() - 1 })
  await assert.rejects(expired.quote(owner, a, request), { code: 'not_configured' })
  assert.equal((await keyword(expired.db, owner, a, target.id)).entry.metrics?.value.volume, 40)
  const disabled = keywordOrderService(site.db)
  assert.equal((await keyword(disabled.db, owner, a, target.id)).entry.metrics, null)
  assert.equal((await disabled.list(owner, a)).orders[0]?.id, q.id)
  const { ids } = MutationResult.parse(
    await ok(
      await user.call(
        'keywords/import',
        {
          market: 'DE',
          language: 'de',
          device: 'desktop',
          engine: 'google',
          location: null,
          source: 'manual',
          list: null,
          maximumCents: 0,
          tracked: false,
          entries: [{ phrase: 'Sonnenblumen', topic: null }],
        },
        b,
      ),
    ),
  )
  const [id] = ids
  assert.ok(id)
  const same = keywordOrderService(site.db, rates)
  assert.equal((await keyword(same.db, owner, b, id)).entry.metrics, null)
  assert.ok((await same.quote(owner, b, { ...request, targets: [{ id, version: 0 }] })).maximumCents > 0)
  assert.equal((await keyword(same.db, owner, a, target.id)).entry.metrics?.value.volume, 40)
  const [manual] = await add(['Terrassenpflanzen'])
  const [pair] = await add(['Terrassenpflanzen'], 'desktop')
  assert.ok(manual && pair)
  await ok(
    await user.call('keywords/readings', {
      id: manual.id,
      reading: {
        kind: 'metrics',
        source: 'manual',
        costCents: 0,
        observedAt: Date.now() - 60000,
        value: { ...detail.entry.metrics?.value, volume: 95 },
      },
    }),
  )
  assert.equal((await keyword(disabled.db, owner, a, manual.id)).entry.metrics?.value.volume, 95)
  assert.equal((await keyword(same.db, owner, a, pair.id)).entry.metrics, null)
  assert.ok((await offer([pair])).maximumCents > 0)
})

await test('ongoing purchases wait outside a mixed quote and cannot block the remaining dispatch', async () => {
  await using t = await orderFixture()
  const { add, offer, order, rates, db } = t
  const first = await add(['Rosen'])
  const second = await add(['Tulpen'])
  const q = await offer(first)
  const stale = await offer([...first, ...second])
  assert.equal((await order(q)).status, 202)
  await expectProblem(await order(stale), 409)
  const otherDevice = await add(['rosen'], 'desktop')
  const waiting = await offer(otherDevice, { fresh: true })
  assert.equal(waiting.items[0]?.pending, true)
  assert.equal(waiting.maximumCents, 0)
  await expectProblem(await order(waiting), 409)
  const mixed = await offer([...first, ...second])
  assert.deepEqual(mixed.items[0], { ...first[0], unit: null, pending: true, measuredAt: null })
  assert.equal(mixed.maximumCents, (await offer(second)).maximumCents)
  const worker = await t.worker()
  const calls: string[][] = []
  const simulate: Transport = (request) => {
    calls.push(posted(request)[0]?.keywords ?? [])
    return Promise.resolve(metrics(request))
  }
  assert.equal(await processKeywordOrder(worker, message(q), { rates, simulate }), 'completed')
  const response = await order(mixed)
  assert.equal(response.status, 202)
  const admitted = KeywordOrder.parse(await response.json())
  assert.equal(admitted.requested, 1)
  assert.equal(admitted.cached, 0)
  assert.equal(await processKeywordOrder(worker, message(mixed), { rates, simulate }), 'completed')
  assert.deepEqual(calls, [['Rosen'], ['Tulpen']])
  assert.equal((await db.query("SELECT FROM billing.keyword_journal WHERE entry='reserve'")).rowCount, 2)
})

await test('search results are private to the device and profile and only cover their measured depth', async () => {
  await using t = await orderFixture()
  const { add, offer, order, rates, db, site } = t
  const mobile = await add(['Rosen'])
  const desktop = await add(['rosen'], 'desktop')
  const [term] = mobile
  assert.ok(term)
  const options = { kind: 'serp', depth: 10 } as const
  const q = await offer(mobile, options)
  assert.equal((await order(q)).status, 202)
  const worker = await t.worker()
  const source = { rates, ...rankings() }
  assert.equal(await processKeywordOrder(worker, message(q), source), 'waiting')
  assert.equal((await offer(mobile, options)).items[0]?.pending, true)
  await db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [q.id])
  assert.equal(await processKeywordOrder(worker, message(q), source), 'completed')
  const current = [{ ...term, version: 1 }]
  assert.equal((await offer(current, options)).maximumCents, 0)
  assert.ok((await offer(current, { ...options, depth: 100 })).maximumCents > 0)
  assert.ok((await offer(desktop, options)).maximumCents > 0)
  assert.ok((await offer(current, { ...options, kind: 'tracking', fresh: true })).maximumCents > 0)
  const { a, owner } = site.fixture
  const active = keywordOrderService(site.db, rates)
  const hidden = keywordOrderService(site.db, { ...rates, channel: 'connect' })
  const paid = await keyword(active.db, owner, a, term.id)
  assert.equal(paid.entry.position?.organic, 3)
  const result = await keyword(hidden.db, owner, a, term.id)
  assert.equal(result.results, null)
  assert.equal(result.entry.position, null)
  assert.deepEqual(result.history, [])
  // An import can have the same timestamp as a paid search. Keep both
  // originals available without mixing their search results in the library.
  assert.ok(paid.results)
  await ok(
    await t.user.call('keywords/readings', {
      id: term.id,
      reading: {
        ...paid.results,
        source: 'manual',
        costCents: 0,
        value: {
          depth: 1,
          results: [{ absolute: 1, organic: 1, url: 'https://manual.example/', title: null }],
        },
      },
    }),
  )
  const query = { page: 1, order: 'volume', desc: true, device: 'mobile', tracked: true }
  const library = Library.parse(await ok(await t.user.call('keywords/search', query)))
  assert.equal(library.items[0]?.position?.source, 'provider')
  assert.equal(library.items[0]?.organicResults?.length, 10)
  assert.equal((await keyword(hidden.db, owner, a, term.id)).results?.value.depth, 1)
  assert.deepEqual(source.calls, ['POST', 'GET'])
})

await test('a partially populated metric stays visible but cannot satisfy a complete quote', async () => {
  await using t = await orderFixture()
  const { add, offer, order, rates, user } = t
  const terms = await add(['Bäume'])
  const [term] = terms
  assert.ok(term)
  const worker = await t.worker()
  const at = clock(-60000)
  const request = async (version: number, incomplete: boolean) => {
    const q = await offer([{ ...term, version }])
    assert.ok(q.maximumCents > 0)
    assert.equal((await order(q)).status, 202)
    const simulate: Transport = (request) => Promise.resolve(metrics(request, { at, incomplete }))
    return processKeywordOrder(worker, message(q), { rates, simulate })
  }
  assert.equal(await request(0, true), 'partial')
  const read = async () => Detail.parse(await ok(await user.call('keywords/' + term.id)))
  const partial = await read()
  assert.equal(partial.entry.metrics?.value.volume, 40)
  assert.equal(partial.entry.metrics?.value.difficulty, null)
  assert.equal(await request(1, false), 'completed')
  assert.equal((await read()).entry.metrics?.value.difficulty, 22)
  assert.equal((await offer([{ ...term, version: 2 }])).maximumCents, 0)
})

await test('after expiry of a partially received search batch only the lost unit is bought again', async () => {
  await using t = await orderFixture()
  const { add, offer, order, rates, db } = t
  const terms = await add(['Winter', 'Sommer'])
  const [delivered, missing] = terms
  assert.ok(delivered && missing)
  const request = { kind: 'serp', depth: 10 } as const
  const q = await offer(terms, request)
  const worker = await t.worker()
  const mock = rankings()
  let polls = 0
  const simulate: Transport = (req) =>
    req.method === 'GET' && ++polls === 2
      ? Promise.reject(new Error('Status unavailable'))
      : mock.simulate(req)
  const job = message(q)
  assert.equal((await order(q)).status, 202)
  assert.equal(await processKeywordOrder(worker, job, { rates, simulate }), 'waiting')
  await db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [q.id])
  assert.equal(await processKeywordOrder(worker, job, { rates, simulate }), 'waiting')
  await db.query('UPDATE jobs.keyword_order SET sent_at=$2,next_check_at=1 WHERE id=$1', [
    q.id,
    Date.now() - 86400001,
  ])
  assert.equal(await processKeywordOrder(worker, job, { rates, simulate }), 'unresolved')
  const targets = [{ ...delivered, version: 1 }, missing]
  const reusable = await offer(targets, request)
  assert.equal(reusable.items[0]?.unit, null)
  assert.ok(reusable.items[0]?.measuredAt)
  assert.equal(reusable.items[1]?.pending, undefined)
  assert.equal(reusable.items[1]?.unit, missing.id)
  const fresh = await offer(targets, { ...request, fresh: true })
  assert.equal(fresh.items[0]?.unit, delivered.id)
  assert.equal(fresh.items[1]?.unit, missing.id)
  assert.equal((await order(fresh)).status, 202)
  // Now it is on its way again, so nobody orders it a second time.
  assert.equal((await offer([missing], request)).maximumCents, 0)
  assert.equal((await order(reusable)).status, 409)
})

await test('confirmed metrics may finish before an independent queued ranking on the same keyword', async () => {
  await using t = await orderFixture()
  const { add, offer, order, rates, db } = t
  const targets = await add(['Hyazinthen'])
  const values = await offer(targets)
  const rank = await offer(targets, { kind: 'tracking', depth: 10, fresh: true })
  assert.equal((await order(values)).status, 202)
  assert.equal((await order(rank)).status, 202)
  const worker = await t.worker()
  const simulate: Transport = (request) => Promise.resolve(metrics(request))
  assert.equal(await processKeywordOrder(worker, message(values), { rates, simulate }), 'completed')
  const source = { rates, ...rankings() }
  assert.equal(await processKeywordOrder(worker, message(rank), source), 'waiting')
  await db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [rank.id])
  assert.equal(await processKeywordOrder(worker, message(rank), source), 'completed')
  assert.deepEqual(source.calls, ['POST', 'GET'])
  assert.equal((await db.query('SELECT FROM data.keyword_reading')).rowCount, 2)
})
