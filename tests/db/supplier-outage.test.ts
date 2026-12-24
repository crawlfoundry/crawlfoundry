// An outage of the supplier pauses every open order at once (order_patience.sql).
// One order asks again, the others follow. Nothing is bought twice.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { dashboard, ordersAttention } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import type { Transport } from '@crawlfoundry/core/providers'
import { resumeKeywordOrders } from '@crawlfoundry/core/worker'
import { priceReply } from '../dataforseo-rates.ts'
import { metrics } from '../keyword-supplier.ts'
import { setup, type TestSystem } from '../setup.ts'
import { marketSupplier } from './market-channel-fixture.ts'
import {
  limited,
  order,
  orderKeyword,
  outage,
  retry,
  rows,
  run,
  supplier,
} from './market-dispatch-fixture.ts'

// The supplier took the request, failed itself and charged nothing.
const unbilled = JSON.stringify({
  status_code: 20000,
  cost: 0,
  tasks_count: 1,
  tasks_error: 1,
  tasks: [{ id: randomUUID(), status_code: 50000, cost: 0, result_count: 0, result: null }],
})

async function open(t: TestSystem) {
  const base = marketSupplier(t, t.fixture.a)
  assert.ok(base.dataforseo)
  const dataforseo = { ...base.dataforseo, keywords: true }
  const config = { ...base, dataforseo, dailyBudgetCents: 5000 }
  let reply = outage
  let checks = 0
  const { send, bought } = supplier(() => {
    checks++
    return reply
  })
  let failing = false
  let refused = 0
  const transport: Transport = async (request) => {
    if (failing && request.method === 'POST') {
      refused++
      return unbilled
    }
    if (!request.url.includes('keyword_overview')) return send(request)
    bought.push('keyword')
    return metrics(request, { cost: 0.01212 })
  }
  const source = keywordSource(config, transport)
  assert.ok(source)
  const worker = await t.worker()
  const market = run(worker, config, transport)
  return {
    config,
    worker,
    bought,
    checks: () => checks,
    answer: (value: string) => (reply = value),
    fail: (value: boolean) => (failing = value),
    refused: () => refused,
    async work() {
      await market.tick()
      await resumeKeywordOrders(worker, source)
    },
    async states() {
      const keywords = await t.admin.query<{ state: string; failure: string | null; sent: boolean }>(
        `SELECT state,failure,sent_at IS NOT NULL AS sent FROM jobs.keyword_order
         WHERE accepted_at IS NOT NULL`,
      )
      return [...(await rows(t)), ...keywords.rows].map((r) =>
        [r.state, r.failure, r.sent ? 'sent' : 'unsent'].filter(Boolean).join(' '),
      )
    },
    async hint() {
      const { view } = await dashboard(t.app, t.fixture.owner)
      assert.ok(view)
      return ordersAttention(t.app, t.fixture.owner, { view }, config)
    },
    async mails() {
      const { rows: sent } = await t.admin.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM app.mail_outbox WHERE idempotency LIKE 'operator:%'",
      )
      return sent[0]?.n
    },
  }
}

await test('a pause asks once per try and continues every order after the first answer', async () => {
  await using t = await setup()
  await t.admin.query(
    `INSERT INTO app.mail_setting(host,port,security,sender,version,updated_at)
     VALUES('smtp.test',587,'starttls','betrieb@studio.example',1,$1)`,
    [Date.now()],
  )
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
  const s = await open(t)
  try {
    for (let i = 0; i < 12; i++) await order(t, s.config, 'shop' + i + '.example')
    for (const phrase of ['rosen', 'tulpen']) await orderKeyword(t, s.config, phrase)

    await s.work()
    // One order found the outage with its three quick checks. Nobody else asked.
    assert.equal(s.checks(), 3)
    assert.deepEqual(new Set(await s.states()), new Set(['queued unsent']))
    const hint = await s.hint()
    assert.ok(hint.outage && hint.outage.nextAt > Date.now())
    assert.deepEqual(hint.groups, [])
    assert.equal(await s.mails(), 1)

    // Still down: again exactly one order asks, and nobody is told twice.
    await retry(t)
    await s.work()
    assert.equal(s.checks(), 6)
    assert.deepEqual(new Set(await s.states()), new Set(['queued unsent']))
    assert.equal(await s.mails(), 1)

    // Too fast is an answer. It ends the pause and is no failed attempt.
    s.answer(limited)
    await retry(t)
    await s.work()
    assert.equal((await s.hint()).outage, null)
    assert.deepEqual(new Set(await s.states()), new Set(['queued unsent']))

    s.answer(priceReply())
    for (let i = 0; i < 6; i++) {
      await retry(t)
      await s.work()
    }
    const states = await s.states()
    assert.deepEqual(
      states.filter((state) => state !== 'complete sent' && state !== 'completed sent'),
      [],
    )
    assert.equal(states.length, 14)
    assert.equal(s.bought.length, 14)
  } finally {
    await s.worker.close()
  }
})

await test('an outage that outlasts three tries ends the waiting orders unbought, later ones start over', async () => {
  await using t = await setup()
  const s = await open(t)
  try {
    for (const domain of ['one.example', 'two.example', 'three.example'])
      await order(t, s.config, domain)
    await orderKeyword(t, s.config, 'rosen')
    // The first check finds the outage, three tries follow.
    for (let i = 0; i < 4; i++) {
      assert.deepEqual(new Set(await s.states()), new Set(['queued unsent']))
      await s.work()
      if (i < 3) await retry(t)
    }
    assert.equal(s.checks(), 12)
    await retry(t)
    await s.work()
    assert.equal(s.checks(), 12)
    assert.deepEqual(new Set(await s.states()), new Set(['failed busy unsent', 'blocked busy unsent']))
    assert.deepEqual(s.bought, [])
    const { outage: paused, groups } = await s.hint()
    assert.equal(paused, null)
    assert.partialDeepStrictEqual(groups, [
      { cause: 'supplier', open: 3, charged: { cents: 0, usd: '0' } },
    ])

    s.answer(priceReply())
    await order(t, s.config, 'later.example')
    await s.work()
    assert.deepEqual(s.bought, ['later.example'])
  } finally {
    await s.worker.close()
  }
})

await test('an unbilled failure of the supplier is tried three more times, never bought twice', async () => {
  await using t = await setup()
  const s = await open(t)
  try {
    s.answer(priceReply())
    s.fail(true)
    await order(t, s.config, 'one.example')
    await orderKeyword(t, s.config, 'rosen')
    // The sweep leaves a new order to its own job for half a minute.
    await retry(t)
    await s.work()
    assert.equal(s.refused(), 2)
    // It waits five minutes and is not listed as missing.
    await s.work()
    assert.equal(s.refused(), 2)
    assert.deepEqual(new Set(await s.states()), new Set(['queued unsent']))
    assert.deepEqual((await s.hint()).groups, [])
    s.fail(false)
    await retry(t)
    await s.work()
    assert.deepEqual((await s.states()).sort(), ['complete sent', 'completed sent'])
    assert.equal(s.bought.length, 2)

    s.fail(true)
    await order(t, s.config, 'two.example')
    await orderKeyword(t, s.config, 'tulpen')
    for (let i = 0; i < 6; i++) {
      await s.work()
      await retry(t)
    }
    // The first request and three more for each order.
    assert.equal(s.refused(), 10)
    assert.deepEqual((await s.states()).sort(), [
      'blocked busy unsent',
      'complete sent',
      'completed sent',
      'failed busy unsent',
    ])
    assert.equal(s.bought.length, 2)
    const { rows: held } = await t.admin.query<{ n: number }>(
      'SELECT coalesce(sum(reserved),0)::int AS n FROM billing.counter WHERE "window"=\'monthly\'',
    )
    assert.deepEqual(held, [{ n: 0 }])
  } finally {
    await s.worker.close()
  }
})
