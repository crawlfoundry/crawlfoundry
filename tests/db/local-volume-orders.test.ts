// Buying search volume of one town: preview, admission, one call, money, receipts and reports.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { cancelOrder } from '@crawlfoundry/core'
import { buyLocalVolume, localVolumeOrders, quoteLocalVolume } from '@crawlfoundry/core/local-volume'
import { MarketSupplier } from '@crawlfoundry/core/market-supplier'
import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import { bind, listScopes } from '@crawlfoundry/database'
import { localVolumeProcessor } from '@crawlfoundry/worker/local-volume'
import { setup, type TestSystem } from '../setup.ts'
import {
  account,
  ask,
  consent,
  fresh,
  opened,
  otherRate,
  order,
  pass,
  refusal,
  row,
  run,
  soon,
  supplier,
  town,
  towns,
} from './local-volume-fixture.ts'
import {
  garbled,
  linkedInstallation,
  linkedSale,
  restoredOrder,
  straight,
} from './connect-linked-fixture.ts'
import { listedSpending } from './spending-fixture.ts'
import { dayLimit } from './daily-limit-fixture.ts'

const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected
const held = async (t: TestSystem) =>
  (
    await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM billing.local_volume_hold WHERE NOT settled',
    )
  ).rows[0]!.n

await test('Connect never quotes town volume on the strength of national metrics alone', async () => {
  await using stack = new AsyncDisposableStack()
  const { own, profile, wallet } = await linkedInstallation(stack, ['keywordMetrics', 'organic'], () =>
    Promise.reject(new Error('No supplier request expected')),
  )
  const { owner, a } = own.fixture
  await towns(own)
  const before = await wallet()
  const quote = await quoteLocalVolume(own.app, owner, a, ask([fresh()]), profile)
  assert.deepEqual([quote.closed, quote.ordered, quote.offer], ['sale', 0, null])
  assert.equal((await localVolumeOrders(own.app, owner, a, profile)).closed, 'sale')
  assert.equal(await held(own), 0)
  assert.deepEqual(await wallet(), before)
})

await test('town volume over Connect recovers the answer by order number without another purchase', async () => {
  await using stack = new AsyncDisposableStack()
  const remote = supplier()
  const link = await linkedSale(stack, ['keywordMetrics', 'organic', 'localKeywordMetrics'], remote.send)
  const { own, profile, worker, wire, wallet } = link
  const { a, owner } = own.fixture
  await towns(own)
  const before = await wallet()
  const quote = () => quoteLocalVolume(own.app, owner, a, ask([fresh()]), profile)
  await own.admin.query(`UPDATE billing.connect_local SET status=jsonb_set(status,'{products}',
    (SELECT jsonb_agg(x) FROM jsonb_array_elements(status->'products') x WHERE x->>'product'<>'localKeywordMetrics'))`)
  const old = await quote()
  assert.deepEqual([old.closed, old.offer], ['sale', null])
  await link.refresh()
  const first = await quote()
  assert.equal(first.offer?.maximumCents, 12)
  const id = (await buyLocalVolume(own.app, owner, a, consent(first), profile)).id
  const processor = localVolumeProcessor(worker, new AbortController().signal, { config: profile })
  wire.line = async (action, forward) => {
    const reply = await forward()
    return action === 'send' ? garbled() : reply
  }
  await processor.processOrder(id)
  assert.equal((await row(own, id))?.state, 'unresolved')
  wire.line = straight
  await soon(own)
  await processor.processOrder(id)
  const limit = dayLimit({ app: own.app, db: own.admin, owner, org: own.fixture.org })
  const siteLimit = () => limit.change({ action: 'siteBudget', workspaceId: a, maximumCents: 100 })
  await own.admin.query('BEGIN')
  try {
    await own.admin.query('SELECT id FROM billing.connect_order WHERE id=$1 FOR UPDATE', [id])
    await assert.rejects(limit.set(100), { code: 'conflict' })
    await assert.rejects(siteLimit(), { code: 'conflict' })
  } finally {
    await own.admin.query('ROLLBACK')
  }
  await siteLimit()
  await limit.first({ reserved: 12, consumed: 0 })
  await link.upkeep()
  await limit.ended(12)
  assert.equal(await held(own), 0)
  assert.equal((await row(own, id))?.state, 'complete')
  assert.equal((await link.sale(id)).charged, 12)
  assert.equal(remote.sent.length, 1)
  assert.deepEqual(await wallet(), { balance: before.balance - 12, reserved: 0 })
  const pending = await quote()
  await own.admin.query(
    `UPDATE billing.connect_local SET status=jsonb_set(status,'{sellableCents}','0')`,
  )
  assert.ok((await quote()).offer?.short)
  await assert.rejects(buyLocalVolume(own.app, owner, a, consent(pending), profile))
  await link.revoke()
  assert.equal((await link.refresh()).issue, null)
  assert.equal((await quote()).offer, null)
  assert.equal(remote.sent.length, 1)
  assert.deepEqual(await wallet(), { balance: before.balance - 12, reserved: 0 })
})

await test('a restored Connect volume order releases its local hold after eight days', async () => {
  await using stack = new AsyncDisposableStack()
  const remote = supplier()
  const link = await linkedSale(stack, ['keywordMetrics', 'organic', 'localKeywordMetrics'], remote.send)
  const { own, profile } = link
  const { owner, a } = own.fixture
  await towns(own)
  const quote = await quoteLocalVolume(own.app, owner, a, ask([fresh()]), profile)
  await buyLocalVolume(own.app, owner, a, consent(quote), profile)
  assert.ok((await link.held()) > 0)
  await restoredOrder(stack, own, 'local_volume')
  assert.equal(await link.held(), 0)
  assert.equal(remote.sent.length, 0)
})

await test('one price for any number of keywords, and every refusal comes before it', async (suite) => {
  await using t = await setup()
  await towns(t)
  const { a, b, owner, reader } = t.fixture
  const config = account(t)
  const quote = (phrases: string[], more = {}) =>
    quoteLocalVolume(t.app, owner, a, ask(phrases, more), config)

  await suite.test('a buyer without finance sees coverage but no organization remainder', async () => {
    const { editor, org } = t.fixture
    const cap = await t.admin.query<{ id: string; maximum: number }>(
      "SELECT id,maximum FROM billing.budget WHERE kind='organization' AND subject=$1 AND unit='cents' AND period='monthly'",
      [org],
    )
    const old = cap.rows[0]!
    const limit = (amount: number) =>
      t.admin.query('UPDATE billing.budget SET maximum=$2 WHERE id=$1', [old.id, amount])
    const price = async () => (await quoteLocalVolume(t.app, editor, a, ask([fresh()]), config)).offer
    const hidden = {
      scope: 'organization',
      period: 'monthly',
      remainingCents: null,
      canRaise: false,
      raise: null,
    }
    try {
      await limit(17)
      const covered = await price()
      assert.equal(covered?.availableCents, 9)
      assert.deepEqual(covered.limit, hidden)
      await limit(7)
      const short = await price()
      assert.equal(short?.availableCents, 0)
      assert.deepEqual(short.limit, hidden)
      await limit(2147483647)
      assert.equal((await price())?.limit, null)
    } finally {
      await limit(old.maximum)
    }
  })

  await suite.test('0.09 USD at 0.95 are nine cents for one and for a thousand', async () => {
    const one = await quote([fresh()])
    const all = await quote(Array.from({ length: 1000 }, (_, i) => 'viele ' + i))
    for (const { offer } of [one, all]) {
      assert.equal(offer?.maximumCents, 9)
      assert.equal(offer.payer, 'operator')
      assert.equal(offer.pricing?.externalUsd, '0.09')
      assert.deepEqual(offer.limit, {
        scope: 'organization',
        period: 'monthly',
        remainingCents: 5000,
        canRaise: true,
        raise: null,
      })
    }
    assert.equal(all.ordered, 1000)
  })
  await suite.test('words the supplier refuses stay out and are named', async () => {
    const mixed = await quote(['zahnarzt', 'a, b', 'x'.repeat(81), 'eins 2 3 4 5 6 7 8 9 10 11'])
    assert.equal(mixed.ordered, 1)
    assert.equal(mixed.refused, 3)
    const none = await quote(['a, b'])
    assert.equal(none.offer, null)
    assert.equal(none.refused, 1)
  })
  await suite.test('an unknown town, a reader, a foreign website and a closed account', async () => {
    await assert.rejects(quote([fresh()], { place: 1 }), code('not_found'))
    await assert.rejects(quote([fresh()], { market: 'AT' }), code('not_found'))
    await assert.rejects(quoteLocalVolume(t.app, reader, a, ask([fresh()]), config))
    // Without an account for it the preview and the list say so, and there is no offer.
    const without = account(t, undefined, false)
    const shut = await quoteLocalVolume(t.app, owner, a, ask([fresh()]), without)
    assert.deepEqual([shut.closed, shut.ordered, shut.offer], ['account', 0, null])
    assert.equal((await localVolumeOrders(t.app, owner, a, without)).closed, 'account')
    assert.equal((await localVolumeOrders(t.app, owner, a, config)).closed, null)
    // The account belongs to another website.
    const foreign = await quoteLocalVolume(t.app, owner, b, ask([fresh()]), config)
    assert.deepEqual([foreign.closed, foreign.offer], ['account', null])
  })
  await suite.test('an expired preview or another rate is never bought', async () => {
    const old = await quote([fresh()])
    await t.admin.query(
      'UPDATE jobs.local_volume_order SET created_at=created_at-600000,expires_at=expires_at-600000 WHERE id=$1',
      [old.offer!.id],
    )
    await assert.rejects(buyLocalVolume(t.app, owner, a, consent(old), config), code('conflict'))
    const other = await quote([fresh()])
    await assert.rejects(
      buyLocalVolume(t.app, owner, a, consent(other), otherRate(config, '0.99')),
      code('conflict'),
    )
    assert.equal(await held(t), 0)
  })
  await suite.test('nobody opens more than thirty previews', async () => {
    await t.admin.query('DELETE FROM jobs.local_volume_order')
    for (let i = 0; i < 30; i++) await quote([fresh()])
    await assert.rejects(quote([fresh()]), code('quotes_open'))
  })
})

await test('one confirmation buys once, stores the values and settles', async (suite) => {
  await using t = await setup()
  await towns(t)
  await using open = await opened(t)
  const { worker } = open
  const { a, b, owner } = t.fixture
  const config = account(t)

  await suite.test('two confirmations at once make one order and one call', async () => {
    const quote = await quoteLocalVolume(t.app, owner, a, ask(['zahnarzt', 'garten']), config)
    const buy = () => buyLocalVolume(t.app, owner, a, consent(quote), config)
    const [first, second] = await Promise.all([buy(), buy()])
    assert.equal(first.id, second.id)
    const { sent, send } = supplier()
    const shop = run(worker, config, send)
    await Promise.all([shop.processOrder(first.id), shop.processOrder(first.id)])
    await shop.tick()
    assert.equal(sent.length, 1)
    const done = await row(t, first.id)
    assert.deepEqual([done?.state, done?.charged, done?.delivered], ['complete', 9, 2])
    assert.equal(await held(t), 0)
    const { rows } = await t.admin.query('SELECT workspace_id FROM data.local_volume')
    assert.deepEqual(
      rows.map((r: { workspace_id: string }) => r.workspace_id),
      [a, a],
    )
  })
  await suite.test('stored values are free, buying again is a choice', async () => {
    const known = await quoteLocalVolume(t.app, owner, a, ask(['zahnarzt', 'garten']), config)
    assert.deepEqual([known.stored, known.ordered, known.offer], [2, 0, null])
    const again = await quoteLocalVolume(
      t.app,
      owner,
      a,
      ask(['zahnarzt', 'garten'], { refresh: true }),
      config,
    )
    assert.equal(again.ordered, 2)
  })
  await suite.test('keywords of an open order are left out and named', async () => {
    const word = fresh()
    const open = await order(t, config, [word])
    const next = await quoteLocalVolume(t.app, owner, a, ask([word, fresh()]), config)
    assert.deepEqual([next.ordered, next.waiting, next.waitingPhrases], [1, 1, [word]])
    // One order per place: the preview says so before anybody confirms it.
    assert.equal(next.offer?.busy, true)
    await assert.rejects(buyLocalVolume(t.app, owner, a, consent(next), config), code('conflict'))
    // Another town runs on its own.
    const elsewhere = await quoteLocalVolume(t.app, owner, a, ask([word], { place: town + 1 }), config)
    assert.equal(elsewhere.ordered, 1)
    assert.deepEqual([elsewhere.offer?.busy, elsewhere.offer?.short], [false, null])
    const stopped = await cancelOrder(t.app, owner, a, 'localVolume', open)
    assert.equal(stopped.chargedCents, 0)
    assert.equal((await row(t, open))?.state, 'cancelled')
    assert.equal(await held(t), 0)
    const { sent, send } = supplier()
    await run(worker, config, send).processOrder(open)
    assert.equal(sent.length, 0)
  })
  await suite.test('the list belongs to its website', async () => {
    const mine = await localVolumeOrders(t.app, owner, a)
    assert.equal(mine.orders.length, 2)
    assert.equal(mine.orders.at(-1)?.actualUsd, '0.09')
    assert.deepEqual((await localVolumeOrders(t.app, owner, b)).orders, [])
  })
  await suite.test('nobody writes orders directly', async () => {
    const { rows } = await t.admin.query<{ role: string }>(
      `SELECT r.role FROM unnest(ARRAY['cf_app','cf_worker']) r(role),
         unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p(right_name)
       WHERE has_table_privilege(r.role,'jobs.local_volume_order',p.right_name)`,
    )
    assert.deepEqual(rows, [])
  })
})

await test('an order is never sent twice, whatever the supplier answers', async (suite) => {
  await using t = await setup()
  await towns(t)
  await using open = await opened(t)
  const { worker } = open
  const config = account(t)

  await suite.test('a certain refusal is free and tried again three times at most', async () => {
    const id = await order(t, config, [fresh()])
    const { sent, send } = supplier(() => Promise.resolve(refusal(40202)))
    const shop = run(worker, config, send)
    const from = Date.now()
    await soon(t)
    await shop.processOrder(id)
    // The receipt search looks two minutes back and must never meet an earlier try.
    const { rows } = await t.admin.query<{ next: string }>(
      'SELECT next_check_at::text AS next FROM jobs.local_volume_order WHERE id=$1',
      [id],
    )
    assert.ok(Number(rows[0]?.next) >= from + 180000)
    for (let i = 0; i < 4; i++) {
      await soon(t)
      await shop.processOrder(id)
    }
    assert.equal(sent.length, 3)
    const end = await row(t, id)
    assert.deepEqual([end?.state, end?.failure, end?.charged], ['failed', 'busy', 0])
    assert.equal(await held(t), 0)
  })
  await suite.test('a lost answer waits for its receipt', async () => {
    const { owner, org } = t.fixture
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    const board = operatorBoardService(t.app)
    const id = await order(t, config, [fresh()], { place: town + 1 })
    const phases: string[][] = []
    const { sent, send } = supplier(async () => {
      const recent = await board.runs(owner, { state: 'running', since: 0, cursor: null })
      const team = await board.organization(owner, org)
      for (const list of [recent.items, team.runs]) {
        phases.push(list.filter((item) => item.id === id).map((item) => item.state))
      }
      throw new Error('gone')
    })
    const shop = run(worker, config, send)
    for (let i = 0; i < 3; i++) {
      await soon(t)
      await shop.processOrder(id)
    }
    assert.equal(sent.length, 1)
    assert.deepEqual(phases, [['running'], ['running']])
    assert.equal((await row(t, id))?.state, 'unresolved')
    // After a day the reservation ends. The own account counts the maximum until a receipt arrives.
    await pass(t, id, 86400000 + 1000)
    await shop.tick()
    const end = await row(t, id)
    assert.deepEqual([end?.state, end?.settled, end?.charged], ['unresolved', true, null])
    assert.equal(await held(t), 0)
    assert.equal(sent.length, 1)
  })
  await suite.test('an unreadable answer is kept, and read for free after an update', async () => {
    const word = fresh()
    const id = await order(t, config, [word], { place: town + 2 })
    const { sent, send } = supplier(async (request, played) => {
      const answer = JSON.parse(await played(request)) as { tasks: [{ result: { keyword: unknown }[] }] }
      answer.tasks[0].result[0]!.keyword = 7
      return JSON.stringify(answer)
    })
    await run(worker, config, send).processOrder(id)
    assert.deepEqual(
      [(await row(t, id))?.state, (await row(t, id))?.charged, (await row(t, id))?.kept],
      ['lost', 9, true],
    )
    await t.admin.query(
      `UPDATE jobs.local_volume_order SET answer=replace(answer,'"keyword":7',$2) WHERE id=$1`,
      [id, '"keyword":' + JSON.stringify(word)],
    )
    // Reading needs no account.
    await localVolumeProcessor(worker, new AbortController().signal, undefined).reread()
    const end = await row(t, id)
    assert.deepEqual([end?.state, end?.charged, end?.kept, end?.delivered], ['complete', 9, false, 1])
    assert.equal(sent.length, 1)
  })
  await suite.test('an answer after the last moment to send is still stored', async () => {
    const word = fresh()
    const id = await order(t, config, [word], { place: town + 7 })
    // Ten seconds are left, the answer comes after them.
    await pass(t, id, 1800000 - 10000)
    const { sent, send } = supplier(async (request, played) => {
      const { rows } = await t.admin.query<{ left: number }>(
        `UPDATE jobs.local_volume_order SET send_by=sent_at-1 WHERE id=$1
         RETURNING (lease_until-sent_at)::int AS left`,
        [id],
      )
      assert.equal(rows[0]?.left, 90000)
      return played(request)
    })
    await run(worker, config, send).processOrder(id)
    const end = await row(t, id)
    assert.deepEqual([end?.state, end?.delivered, sent.length], ['complete', 1, 1])
  })
  await suite.test('an unusable row counts as undelivered, the others are stored', async () => {
    const words = [fresh(), fresh(), 'reifen wechsel', 'reifenwechsel']
    const id = await order(t, config, words, { place: town + 8 })
    const { send } = supplier(async (request, played) => {
      const answer = JSON.parse(await played(request)) as { tasks: [{ result: object[] }] }
      Object.assign(answer.tasks[0].result[0]!, { search_volume: 'many' })
      Object.assign(answer.tasks[0].result[1]!, { location_code: null, search_volume: null })
      Object.assign(answer.tasks[0].result[2]!, { search_volume: 90 })
      // Google leaves out the other spelling of the third.
      answer.tasks[0].result.splice(3)
      return JSON.stringify(answer)
    })
    await run(worker, config, send).processOrder(id)
    const end = await row(t, id)
    assert.deepEqual([end?.state, end?.delivered, end?.undelivered], ['complete', 3, 1])
    const { orders } = await localVolumeOrders(t.app, t.fixture.owner, t.fixture.a, config)
    const mine = orders.find((entry) => entry.id === id)
    assert.deepEqual([mine?.withoutValue, mine?.onlySimilar, mine?.undelivered], [1, 1, 1])
    const { rows } = await t.admin.query<{ key: string }>(
      'SELECT key FROM data.local_volume WHERE order_id=$1',
      [id],
    )
    assert.deepEqual(rows.map((r) => r.key).sort(), words.slice(1).sort())
  })
  await suite.test('without an account nothing leaves, but time still ends an order', async () => {
    const id = await order(t, config, [fresh()], { place: town + 3 })
    const idle = localVolumeProcessor(worker, new AbortController().signal, undefined)
    await idle.processOrder(id)
    assert.equal((await row(t, id))?.state, 'queued')
    await pass(t, id, 1800000 + 1000)
    await idle.tick()
    const end = await row(t, id)
    assert.deepEqual([end?.state, end?.failure, end?.charged], ['failed', 'expired', 0])
    assert.equal(await held(t), 0)
  })
  await suite.test('whoever lost access buys nothing more', async () => {
    const id = await order(t, config, [fresh()], { place: town + 4 })
    const member = (active: boolean) =>
      t.admin.query('UPDATE app.membership SET active=$3 WHERE user_id=$1 AND organization_id=$2', [
        t.fixture.owner.subject,
        t.fixture.org,
        active,
      ])
    await member(false)
    const { sent, send } = supplier()
    await run(worker, config, send).processOrder(id)
    await member(true)
    assert.equal(sent.length, 0)
    assert.equal((await row(t, id))?.failure, 'revoked')
  })
  await suite.test('an account of another customer cannot take the order', async () => {
    const id = await order(t, config, [fresh()], { place: town + 5 })
    const { sent, send } = supplier()
    await run(worker, account(t, { ...config, grantId: randomUUID() }), send).processOrder(id)
    assert.equal(sent.length, 0)
  })
})

await test('a simulated supplier is paid from the balance and delivers', async () => {
  await using t = await setup()
  await towns(t)
  await using open = await opened(t)
  const { a, owner } = t.fixture
  const { organizationId, workspaceId, customerId, grantId, validUntil } = account(t)
  const config = MarketSupplier.parse({
    ...{ organizationId, workspaceId, customerId, grantId, validUntil },
    keepCopy: true,
    origin: 'https://supplier.example',
    bearer: 'ab'.repeat(32),
    simulated: true,
    priceVersion: 1,
    dailyBudgetCents: 500,
    domainSnapshot: { maximumCents: 17, rows: 100 },
  })
  await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [t.fixture.org])
  const quote = await quoteLocalVolume(t.app, owner, a, ask([fresh()]), config)
  assert.deepEqual([quote.offer?.payer, quote.offer?.pricing], ['wallet', null])
  const { id } = await buyLocalVolume(t.app, owner, a, consent(quote), config)
  const { maximumCents } = quote.offer!
  const spending = async () => (await listedSpending(t.app, owner, t.fixture.org)).get(id)
  assert.deepEqual(await spending(), ['localVolume', a, 'running', null, maximumCents, null])
  await localVolumeProcessor(open.worker, new AbortController().signal, { config }).processOrder(id)
  const done = await row(t, id)
  assert.equal(done?.state, 'complete')
  assert.deepEqual(await spending(), ['localVolume', a, 'delivered', done.charged, null, null])
})

await test('ten calls a minute, also with refusals and two workers', async () => {
  await using t = await setup()
  await towns(t)
  await using firstOpen = await opened(t)
  const { worker: first } = firstOpen
  await using secondOpen = await opened(t)
  const { worker: second } = secondOpen
  const config = account(t)
  const ids: string[] = []
  for (let i = 0; i < 12; i++) ids.push(await order(t, config, [fresh()], { place: town + i }))
  const { sent, send } = supplier()
  const shops = [run(first, config, send), run(second, config, send)]
  await Promise.all(ids.map((id, i) => shops[i % 2]!.processOrder(id)))
  assert.equal(sent.length, 10)
  const states = await Promise.all(ids.map(async (id) => (await row(t, id))?.state))
  assert.equal(states.filter((state) => state === 'complete').length, 10)
  assert.equal(states.filter((state) => state === 'queued').length, 2)
})

await test('the purchase stands once in spending, orders and activity', async () => {
  await using t = await setup()
  await towns(t)
  await using open = await opened(t)
  const { worker } = open
  const config = account(t)
  const id = await order(t, config, ['zahnarzt'])
  await run(worker, config, supplier().send).processOrder(id)
  const { a, owner } = t.fixture
  const listed = await t.app.read(owner, async (tx) => {
    const [scope] = await listScopes(tx, a)
    assert.ok(scope)
    await bind(tx, scope, 'read')
    return tx.execute(
      sql`SELECT kind,status,detail->>'place' AS place FROM jobs.purchase_entries(${a}::uuid,${id}::uuid,true)`,
    )
  })
  assert.deepEqual(listed.rows, [
    { kind: 'localVolume', status: 'completed', place: 'Teststadt0,Testland,Germany' },
  ])
  const { rows } = await t.admin.query<{ definition: string }>(
    `SELECT pg_get_functiondef('billing.order_needs(text,uuid,uuid)'::regprocedure) AS definition`,
  )
  assert.equal(rows[0]!.definition.split("'local_volume'").length, 2)
  assert.match(rows[0]!.definition, /'brief'/)
})
