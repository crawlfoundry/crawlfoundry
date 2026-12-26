import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  KeywordDelivery,
  KeywordOrders,
  type KeywordQuote,
} from '@crawlfoundry/contracts/keyword-orders'
import { keywordOrderService } from '@crawlfoundry/core'
import { Detail } from '@crawlfoundry/contracts/keywords'
import { processKeywordOrder, resumeKeywordOrders } from '@crawlfoundry/core/worker'
import { keywordWorker } from '@crawlfoundry/worker/run'
import { maintain } from '@crawlfoundry/database/operator'
import { keywordWork as work } from '@crawlfoundry/database'
import { exampleRates, orderFixture, confirmation } from '../keyword-orders.ts'
import { clock, metrics, posted, rankings } from '../keyword-supplier.ts'
import { ok } from '../features.ts'
import { expectProblem } from '../client.ts'

function message({ id, workspaceId, organizationId }: KeywordQuote) {
  return KeywordDelivery.parse({ id, workspaceId, organizationId, v: 1 })
}

await test('one receipt for two devices, a missing term, scoped retrieval and a single partial charge', async () => {
  await using t = await orderFixture(exampleRates({ metricsBase: '0.02', metricsEach: '0.01' }))
  const { site, db, add, offer, order, rates, user } = t
  const targets = [...(await add(['Rosen', 'Tulpen'])), ...(await add(['rosen'], 'desktop'))]
  const q = await offer(targets)
  assert.equal(q.maximumCents, 6)
  const key = randomUUID()
  assert.equal((await order(q, key)).status, 202)
  const worker = await t.worker()
  const job = message(q)
  assert.equal(await work.claim(worker, { ...job, workspaceId: site.fixture.b }, rates), null)
  const calls: string[][] = []
  const source = {
    rates,
    simulate: async (request: Parameters<typeof metrics>[0]) => {
      calls.push(posted(request)[0]?.keywords ?? [])
      // Another connection can lock the order during provider I/O.
      const snapshot = await db.query<{ state: string; sent_at: string; tags: unknown[] }>(
        'SELECT state,generation,sent_at,tags FROM jobs.keyword_order WHERE id=$1 FOR UPDATE NOWAIT',
        [q.id],
      )
      assert.equal(snapshot.rows[0]?.state, 'acceptance_unknown')
      assert.ok(snapshot.rows[0]?.sent_at)
      assert.equal(snapshot.rows[0]?.tags.length, 2)
      return metrics(request, { omit: 1, cost: 0.03 })
    },
  }
  const settled = await Promise.all([
    processKeywordOrder(worker, job, source),
    processKeywordOrder(worker, job, source),
  ])
  assert.deepEqual(settled.filter(Boolean), ['partial'])
  assert.deepEqual(calls, [['Rosen', 'Tulpen']])
  const status = KeywordOrders.parse(await ok(await user.call('keywords/orders'))).orders[0]
  assert.equal(status?.chargedCents, 5)
  assert.equal(status?.delivered, 2)
  assert.equal(status?.state, 'partial')
  assert.ok(status?.finishedAt)
  assert.doesNotMatch(JSON.stringify(status), /raw-secret|Rosen|costUsd|ticket|taskId|accountId/)
  const result = await db.query(
    'SELECT entry,amount FROM billing.keyword_journal WHERE order_id=$1 ORDER BY entry',
    [q.id],
  )
  assert.deepEqual(result.rows, [
    { entry: 'capture', amount: 5 },
    { entry: 'release', amount: 1 },
    { entry: 'reserve', amount: 6 },
  ])
  const wallet = await db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
    site.fixture.org,
  ])
  assert.deepEqual(wallet.rows, [{ balance: 995, reserved: 0 }])
  const accounting = await db.query(
    "SELECT receipt->>'costCents' AS cost,result FROM jobs.keyword_order WHERE id=$1",
    [q.id],
  )
  assert.deepEqual(accounting.rows, [{ cost: '3', result: null }])
  for (const { id } of targets.filter((_, index) => index !== 1)) {
    const record = Detail.parse(await ok(await user.call('keywords/' + id)))
    assert.equal(record.metricsHistory[0]?.value.volume, 40)
    assert.equal(record.entry.metrics?.source, 'provider')
    assert.equal(record.entry.metrics?.costCents, null)
    assert.equal(record.entry.version, 1)
  }
  const current = targets.map((v, i) => ({ ...v, version: i === 1 ? 0 : 1 }))
  const cached = current.filter((_, i) => i !== 1)
  const free = await offer(cached)
  assert.equal(free.maximumCents, 0)
  assert.deepEqual(free.items.map((i) => i.id).sort(), cached.map((i) => i.id).sort())
  assert.ok(free.items.every((i) => i.measuredAt && i.unit === null && !i.pending))
  await expectProblem(await order(free), 409)
  const remaining = await offer(current)
  assert.equal(remaining.maximumCents, 5)
  assert.deepEqual(
    remaining.items.filter((i) => i.unit).map((i) => i.id),
    [targets[1]?.id],
  )
  assert.equal((await order(q, key)).status, 202)
  assert.equal(await processKeywordOrder(worker, job, source), null)
  assert.equal(calls.length, 1)
})

await test('the queue submits rankings once, then a different worker polls receipts without purchasing again', async () => {
  await using t = await orderFixture()
  const { db, add, offer, order, rates, user } = t
  const targets = await add(['Gartenbedarf', 'Lilien'])
  const source = { rates, ...rankings() }
  const q = await offer(targets, { kind: 'tracking', depth: 10, fresh: true })
  const worker = await t.worker()
  const stop = new AbortController()
  await keywordWorker(worker, stop.signal, source)
  assert.equal((await order(q)).status, 202)
  for (let i = 0; i < 80; i++) {
    const pending = await db.query<{ state: string }>(
      'SELECT state FROM jobs.keyword_order WHERE id=$1',
      [q.id],
    )
    if (pending.rows[0]?.state === 'waiting') break
    await delay(100)
  }
  stop.abort()
  assert.deepEqual(source.calls, ['POST'])
  const worker2 = await t.worker()
  assert.equal(await processKeywordOrder(worker2, message(q), source), null)
  const parallel = await offer(targets)
  assert.equal((await order(parallel)).status, 202)
  const metricSource = {
    rates,
    simulate: (request: Parameters<typeof metrics>[0]) => Promise.resolve(metrics(request)),
  }
  assert.equal(await processKeywordOrder(worker2, message(parallel), metricSource), 'completed')
  await db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [q.id])
  assert.equal(await processKeywordOrder(worker2, message(q)), null)
  await resumeKeywordOrders(worker2)
  await resumeKeywordOrders(worker2, { ...source, rates: exampleRates() })
  assert.equal(source.calls.length, 1)
  await resumeKeywordOrders(worker2, {
    ...source,
    rates: { ...rates, channel: 'connect', priceVersion: 2 },
  })
  assert.deepEqual(source.calls, ['POST', 'GET', 'GET'])
  const result = KeywordOrders.parse(await ok(await user.call('keywords/orders'))).orders.find(
    (o) => o.id === q.id,
  )
  assert.equal(result?.state, 'completed')
  assert.equal(result.delivered, 2)
  assert.equal(result.chargedCents, 4)
  assert.equal(result.reducedUrls, true)
  const saved = await db.query(
    "SELECT receipt->>'costCents' AS cost,result FROM jobs.keyword_order WHERE id=$1",
    [q.id],
  )
  assert.deepEqual(saved.rows, [{ cost: '2', result: null }])
  for (const { id } of targets) {
    const detail = Detail.parse(await ok(await user.call('keywords/' + id)))
    assert.equal(detail.entry.position?.organic, 3)
    assert.equal(detail.entry.position?.absolute, 4)
    assert.equal(detail.results?.value.results[2]?.url, 'https://shop.garten.example/shop')
    assert.equal(detail.results?.source, 'provider')
    assert.doesNotMatch(JSON.stringify(detail), /raw-secret|taskId|charge|ticket/)
  }
  const current = targets.map((row) => ({ ...row, version: 2 }))
  assert.equal((await offer(current, { kind: 'serp', depth: 10 })).maximumCents, 0)
  // Both keywords now have a position, so the maximum also covers one possible second measurement each.
  const again = await offer(current, { kind: 'tracking', depth: 10, fresh: true })
  const cents = (...ids: string[]) =>
    again.lines?.filter((line) => ids.includes(line.id)).reduce((sum, line) => sum + line.cents, 0)
  assert.equal(cents('measurement', 'protection'), 4)
  assert.equal(cents('recheck'), 4)
  assert.deepEqual(
    again.lines?.map((line) => [line.id, line.quantity]),
    [
      ['measurement', 2],
      ['protection', 2],
      ['recheck', 2],
    ],
  )
  assert.equal(again.maximumCents, 8)
})

await test('a result that never arrives ends after an hour and no longer holds back the others', async () => {
  await using t = await orderFixture()
  const { db, add, offer, order, rates, user } = t
  const targets = await add(['Dahlien', 'Astern', 'Nelken'])
  const supplier = rankings()
  let stuck = ''
  let mode: 'queued' | 'offline' = 'queued'
  const source = {
    rates,
    simulate: async (request: Parameters<typeof supplier.simulate>[0]) => {
      if (request.method === 'GET' && mode === 'offline') throw new Error('Simulated connection loss')
      const raw = await supplier.simulate(request)
      if (request.method !== 'GET') return raw
      const answer = JSON.parse(raw) as {
        tasks_error: number
        tasks: { id: string; status_code: number; result_count: number; result: unknown }[]
      }
      const task = answer.tasks[0]
      assert.ok(task)
      stuck ||= task.id
      if (task.id !== stuck) return raw
      Object.assign(task, { status_code: 40602, result_count: 0, result: null })
      answer.tasks_error = 1
      return JSON.stringify(answer)
    },
  }
  const q = await offer(targets, { kind: 'tracking', depth: 10, fresh: true })
  assert.equal((await order(q)).status, 202)
  const worker = await t.worker()
  assert.equal(await processKeywordOrder(worker, message(q), source), 'waiting')
  const check = async (age: number) => {
    await db.query('UPDATE jobs.keyword_order SET next_check_at=1,sent_at=$2 WHERE id=$1', [
      q.id,
      Date.now() - age,
    ])
    return processKeywordOrder(worker, message(q), source)
  }
  const current = async () =>
    KeywordOrders.parse(await ok(await user.call('keywords/orders'))).orders.find((o) => o.id === q.id)
  assert.equal((await current())?.measured, 0)
  assert.equal(await check(30 * 60000), 'waiting')
  // Two of three are checked. Their positions wait for the end, the count does not.
  assert.partialDeepStrictEqual(await current(), { state: 'waiting', measured: 2, delivered: 0 })
  // Without an answer nothing proves that the result is missing.
  mode = 'offline'
  assert.equal(await check(61 * 60000), 'waiting')
  mode = 'queued'
  assert.equal(await check(61 * 60000), 'partial')
  const done = await current()
  assert.partialDeepStrictEqual(done, { state: 'partial', delivered: 2, chargedCents: 4 })
  assert.equal(done?.measured, undefined)
  assert.equal(supplier.calls.filter((method) => method === 'POST').length, 1)
})

await test('an interrupted dispatch is reconciled without a second POST, even with no worker for a day', async () => {
  await using t = await orderFixture()
  const { site, db, add, offer, order, rates, user } = t
  const targets = await add(['Pflanzkübel'])
  const q = await offer(targets)
  const key = randomUUID()
  assert.equal((await order(q, key)).status, 202)
  const worker = await t.worker()
  const job = message(q)
  const requests: string[] = []
  const source = {
    rates,
    simulate: () => {
      requests.push('POST')
      return Promise.reject(new Error('Simulated connection loss'))
    },
  }
  assert.equal(await processKeywordOrder(worker, job, source), 'acceptance_unknown')
  assert.equal((await offer(targets)).items[0]?.pending, true)
  const pending = async () => KeywordOrders.parse(await ok(await user.call('keywords/orders'))).orders[0]
  assert.equal((await pending())?.chargedCents, null)
  assert.equal(await processKeywordOrder(worker, job, source), null)
  const advance = async (elapsed: number) => {
    await db.query('UPDATE jobs.keyword_order SET next_check_at=1,sent_at=$2 WHERE id=$1', [
      q.id,
      Date.now() - elapsed,
    ])
  }
  for (const age of [60000, 300000, 1800000, 3600000]) {
    await advance(age)
    await resumeKeywordOrders(worker, source)
    const next = await pending()
    assert.equal(next?.state, 'acceptance_unknown')
    assert.ok(next.nextCheckAt && next.nextCheckAt > Date.now())
  }
  assert.equal(
    (await db.query<{ alerted: boolean }>('SELECT alerted FROM jobs.keyword_order WHERE id=$1', [q.id]))
      .rows[0]?.alerted,
    true,
  )
  const alert = await maintain(site.urls.migrate, site.epoch, { action: 'status' })
  assert.partialDeepStrictEqual(alert, {
    keywordAlerts: [{ reference: q.id, state: 'acceptance_unknown', tickets: 0, chargedCents: null }],
  })
  assert.doesNotMatch(JSON.stringify(alert), /Pflanzkübel|accountId|taskId|actor|sessionHash/)
  await advance(86400001)
  await resumeKeywordOrders(worker)
  assert.equal((await pending())?.state, 'unresolved')
  assert.equal((await pending())?.chargedCents, 0)
  const wallet = await db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
    site.fixture.org,
  ])
  assert.deepEqual(wallet.rows, [{ balance: 1000, reserved: 0 }])
  assert.equal(
    (await db.query("SELECT FROM billing.keyword_journal WHERE order_id=$1 AND entry='release'", [q.id]))
      .rowCount,
    1,
  )
  assert.equal((await order(q, key)).status, 202)
  const held = await offer(targets)
  // Repeating the old consent and looking for its receipt never send anything again.
  await resumeKeywordOrders(worker, source)
  assert.deepEqual(requests, ['POST'])
  // Only a new quote with its own consent buys the same, and exactly once.
  const again = await offer(targets)
  assert.equal(again.items[0]?.pending, undefined)
  assert.equal(again.maximumCents, q.maximumCents)
  assert.equal((await order(again)).status, 202)
  assert.equal((await offer(targets)).items[0]?.pending, true)
  await expectProblem(await order(held), 409)
  assert.deepEqual(requests, ['POST'])
})

await test('fencing survives a crash after durable intent and rejects a late writer or mismatched scope', async () => {
  await using t = await orderFixture()
  const { site, db, add, offer, order, rates } = t
  const q = await offer(await add(['Kräuter']))
  assert.equal((await order(q)).status, 202)
  const worker = await t.worker()
  const job = message(q)
  const claim = await work.claim(worker, job, rates)
  assert.ok(claim)
  const tags = q.items.map(({ id }) => ({ id, tag: 'a'.repeat(64) }))
  assert.equal(
    await work.dispatch(worker, { ...job, workspaceId: site.fixture.b }, claim.generation, rates, tags),
    null,
  )
  assert.equal(
    await work.dispatch(worker, job, claim.generation, { ...rates, priceVersion: 2 }, tags),
    null,
  )
  assert.ok(await work.dispatch(worker, job, claim.generation, rates, tags))
  assert.equal(await work.dispatch(worker, job, claim.generation, rates, tags), null)
  const forged = {
    costUsd: '0.01',
    costCents: 1,
    tickets: tags.map((v) => ({ ...v, tag: 'b'.repeat(64), taskId: randomUUID(), costUsd: '0.01' })),
    statuses: tags.map(({ id }) => ({ id, state: 'complete' })),
  }
  await assert.rejects(
    work.save(worker, job, claim.generation, {
      action: 'ready',
      proof: forged,
      progress: null,
      readings: [],
    }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    work.save(worker, job, claim.generation, {
      action: 'ready',
      proof: { ...forged, tickets: [] },
      progress: null,
      readings: [],
    }),
    { code: 'forbidden' },
  )
  await db.query('UPDATE jobs.keyword_order SET next_check_at=1,lease_until=1 WHERE id=$1', [q.id])
  let sent = 0
  const source = {
    rates,
    simulate: () => {
      sent++
      return Promise.resolve('')
    },
  }
  assert.equal(await processKeywordOrder(worker, job, source), 'acceptance_unknown')
  assert.equal(sent, 0)
  assert.equal(
    await work.save(worker, job, claim.generation, {
      action: 'blocked',
      proof: null,
      progress: null,
      readings: [],
    }),
    null,
  )
  const messageState = await db.query('SELECT generation,state FROM jobs.keyword_order WHERE id=$1', [
    q.id,
  ])
  assert.deepEqual(messageState.rows, [{ generation: 2, state: 'acceptance_unknown' }])
  await assert.rejects(
    site.db.process(() => Promise.resolve(null)),
    { code: 'forbidden' },
  )
})

await test('revocation after dispatch prevents delivery, accounting retains the invoice and releases limits', async () => {
  await using t = await orderFixture()
  const { site, db, add, offer, order, rates } = t
  const { org, owner } = site.fixture
  // Purchases count against money budgets only (purchase_jobs.sql), a job limit never holds them.
  await db.query(
    `INSERT INTO billing.budget VALUES ($1,'organization',$2,'cents','daily',10),
    ($3,'organization',$2,'jobs','parallel',1),($4,'organization',$2,'jobs','lifetime',3)`,
    [randomUUID(), org, randomUUID(), randomUUID()],
  )
  const q = await offer(await add(['Pflanzenschnitt']))
  assert.equal((await order(q)).status, 202)
  const worker = await t.worker()
  const state = await processKeywordOrder(worker, message(q), {
    rates,
    simulate: async (request) => {
      await db.query('UPDATE app.membership SET active=false WHERE organization_id=$1 AND user_id=$2', [
        org,
        owner.subject,
      ])
      return metrics(request)
    },
  })
  assert.equal(state, 'blocked')
  assert.equal(
    (await db.query('SELECT FROM data.keyword_reading WHERE order_id=$1', [q.id])).rowCount,
    0,
  )
  assert.deepEqual(
    (
      await db.query(
        "SELECT charged,receipt->>'costCents' AS cost,result FROM jobs.keyword_order WHERE id=$1",
        [q.id],
      )
    ).rows,
    [{ charged: 0, cost: '2', result: null }],
  )
  const totals = await db.query(
    'SELECT period,consumed,reserved FROM billing.counter c JOIN billing.budget b ON b.id=c.budget WHERE b.subject=$1 ORDER BY period',
    [org],
  )
  assert.deepEqual(totals.rows, [
    { period: 'daily', consumed: 0, reserved: 0 },
    { period: 'lifetime', consumed: 0, reserved: 0 },
    { period: 'monthly', consumed: 0, reserved: 0 },
    { period: 'parallel', consumed: 0, reserved: 0 },
  ])
})

await test('one supplier cap across tariff changes uses dispatch time, while private channels keep separate results', async () => {
  await using t = await orderFixture(exampleRates({ riskLimitCents: 2 }))
  const { site, db, add, offer, order, rates } = t
  const { a, owner } = site.fixture
  const nextRates = {
    ...rates,
    channel: 'connect' as const,
    priceVersion: 2,
  }
  const next = keywordOrderService(site.db, { ...nextRates, accountId: rates.accountId.toUpperCase() })
  const current = await add(['Kartoffelsalat'])
  const q = await offer(current)
  assert.equal((await order(q)).status, 202)
  const pending = await next.quote(owner, a, {
    kind: 'metrics',
    depth: null,
    fresh: false,
    targets: current,
  })
  assert.equal(pending.items[0]?.pending, true)
  assert.equal(pending.items[0]?.measuredAt, null)
  assert.equal(pending.maximumCents, 0)
  await assert.rejects(next.admit(owner, a, randomUUID(), confirmation(pending)), { code: 'conflict' })
  const worker = await t.worker()
  const at = clock(-60000)
  const simulate = (request: Parameters<typeof metrics>[0]) => Promise.resolve(metrics(request, { at }))
  assert.equal(await processKeywordOrder(worker, message(q), { rates, simulate }), 'completed')
  const after = current.map((row) => ({ ...row, version: 1 }))
  assert.equal((await offer(after)).maximumCents, 0)
  const request = { kind: 'metrics', depth: null, fresh: false, targets: after } as const
  const switched = await next.quote(owner, a, request)
  assert.equal(switched.items[0]?.measuredAt, null)
  assert.equal(switched.maximumCents, 3)
  await db.query('UPDATE jobs.keyword_order SET accepted_at=accepted_at-90000000 WHERE id=$1', [q.id])
  const key = randomUUID()
  const buy = () => next.admit(owner, a, key, confirmation(switched))
  await assert.rejects(buy(), { code: 'limit_reached' })
  await db.query('UPDATE jobs.keyword_order SET sent_at=sent_at-90000000 WHERE id=$1', [q.id])
  await assert.rejects(buy(), { code: 'limit_reached' })
  assert.equal((await next.admit(owner, a, randomUUID(), confirmation(switched))).state, 'queued')
  assert.equal(
    await processKeywordOrder(worker, message(switched), { rates: nextRates, simulate }),
    'completed',
  )
  const saved = current.map((row) => ({ ...row, version: 2 }))
  const reused = await next.quote(owner, a, { ...request, targets: saved })
  assert.equal(reused.maximumCents, 0)
  assert.equal((await offer(saved)).maximumCents, 0)
  const kept = await db.query(
    'SELECT count(DISTINCT profile)::int AS profiles, count(DISTINCT observed_at)::int AS dates FROM data.keyword_reading',
  )
  assert.deepEqual(kept.rows, [{ profiles: 2, dates: 1 }])
  const disabled = keywordOrderService(site.db, { ...rates, simulated: false })
  assert.equal((await disabled.list(owner, a)).enabled, false)
  await assert.rejects(disabled.quote(owner, a, request), { code: 'not_configured' })
})

await test('stale approvals and changed tracking targets never reach a supplier', async () => {
  await using t = await orderFixture()
  const { site, db, user, add, offer, order, rates } = t
  const targets = await add(['Schnittlauch'])
  const q = await offer(targets)
  const feature = { level: 'organization', feature: 'keywords', version: 0, enabled: false }
  const action = 'settings/modules'
  await ok(await user.call(action, feature))
  await expectProblem(await order(q), 403)
  await ok(await user.call(action, { ...feature, version: 1, enabled: true }))
  await expectProblem(await order(q), 409)
  const expired = await offer(targets)
  await db.query('UPDATE jobs.keyword_order SET created_at=1,expires_at=2 WHERE id=$1', [expired.id])
  await expectProblem(await order(expired), 409)
  const tracking = await offer(targets, { kind: 'tracking', depth: 10, fresh: true })
  assert.equal((await order(tracking)).status, 202)
  await ok(await user.call('keywords/modify', { targets, change: { type: 'track', enabled: false } }))
  const worker = await t.worker()
  const source = { rates, ...rankings() }
  assert.equal(await processKeywordOrder(worker, message(tracking), source), 'blocked')
  assert.deepEqual(source.calls, [])
  assert.deepEqual(
    (
      await db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
        site.fixture.org,
      ])
    ).rows,
    [{ balance: 1000, reserved: 0 }],
  )
  assert.equal(
    (await db.query('SELECT FROM data.keyword_reading WHERE order_id=$1', [tracking.id])).rowCount,
    0,
  )
})

await test('a recovered receipt uses the original opaque tag and never sends the search again', async () => {
  await using t = await orderFixture()
  const { db, add, offer, order, rates } = t
  const q = await offer(await add(['Blumenerde']))
  assert.equal((await order(q)).status, 202)
  const worker = await t.worker()
  const job = message(q)
  let posts = 0,
    lookups = 0,
    raw = '',
    tag = ''
  const source = {
    rates,
    simulate: (request: Parameters<typeof metrics>[0]) => {
      posts++
      raw = metrics(request)
      tag = posted(request)[0]?.tag ?? ''
      return Promise.reject(new Error('lost receipt'))
    },
    lookup: (requested: readonly string[]) => {
      lookups++
      assert.deepEqual(requested, [tag])
      return Promise.resolve(lookups === 1 ? raw.replaceAll(tag, 'c'.repeat(64)) : raw)
    },
  }
  assert.equal(await processKeywordOrder(worker, job, source), 'acceptance_unknown')
  for (const expected of ['acceptance_unknown', 'completed']) {
    await db.query('UPDATE jobs.keyword_order SET next_check_at=1 WHERE id=$1', [q.id])
    assert.equal(await processKeywordOrder(worker, job, source), expected)
  }
  assert.deepEqual({ posts, lookups }, { posts: 1, lookups: 2 })
  assert.equal(
    (await db.query('SELECT FROM data.keyword_reading WHERE order_id=$1', [q.id])).rowCount,
    1,
  )
})

await test('a late supplier receipt is retained after release without publishing or re-charging', async () => {
  await using t = await orderFixture()
  const { db, add, offer, order, site, rates } = t
  const q = await offer(await add(['Kürbis']))
  assert.equal((await order(q)).status, 202)
  const worker = await t.worker()
  const job = message(q)
  const claim = await work.claim(worker, job, rates)
  assert.ok(claim)
  const tags = q.items.map(({ id }) => ({ id, tag: 'd'.repeat(64) }))
  assert.ok(await work.dispatch(worker, job, claim.generation, rates, tags))
  const evidence = {
    costUsd: '0.01',
    costCents: 1,
    tickets: tags.map((v) => ({ ...v, taskId: randomUUID(), costUsd: '0.01' })),
    statuses: tags.map(({ id }) => ({ id, state: 'complete' })),
  }
  await db.query('UPDATE jobs.keyword_order SET sent_at=1,lease_until=1,next_check_at=1 WHERE id=$1', [
    q.id,
  ])
  await resumeKeywordOrders(worker)
  for (let i = 0; i < 2; i++)
    assert.equal(
      await work.save(worker, job, claim.generation, {
        action: 'ready',
        proof: evidence,
        progress: null,
        readings: [],
      }),
      null,
    )
  const row = await db.query(
    "SELECT state,charged,receipt->>'costCents' AS cost FROM jobs.keyword_order WHERE id=$1",
    [q.id],
  )
  assert.deepEqual(row.rows, [{ state: 'unresolved', charged: 0, cost: '1' }])
  assert.equal(
    (await db.query('SELECT FROM data.keyword_reading WHERE order_id=$1', [q.id])).rowCount,
    0,
  )
  assert.deepEqual(
    (
      await db.query('SELECT balance,reserved FROM billing.wallet WHERE organization_id=$1', [
        site.fixture.org,
      ])
    ).rows,
    [{ balance: 1000, reserved: 0 }],
  )
})
