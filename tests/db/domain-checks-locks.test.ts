// A purchase locks its payer. Meanwhile the same person goes on working elsewhere, but
// no second purchase and no removal gets past it. A settlement takes the same locks in the
// same order. All writes are committed.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { domainChecks, organizations } from '@crawlfoundry/database'
import { Client } from 'pg'
import { connectShop, shop } from './domain-checks-shop.ts'

await test('a purchase stops other purchases and removals, never a row that refers to its payer', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, send, receive, settle, wallet, offer, input, admin, day } =
    await shop(resources)
  const { owner, reader, org } = t.fixture
  const worker = await t.worker()
  resources.defer(() => worker.close())
  const connect = async () => {
    const client = new Client({ connectionString: t.urls.migrate })
    await client.connect()
    resources.defer(() => client.end())
    return client
  }
  // t.admin holds a purchase back, one connection looks and the other one works beside it.
  const [side, office] = [await connect(), await connect()]

  const until = async (blocked: number) => {
    let seen: number | null = null
    for (const end = Date.now() + 10_000; Date.now() < end; await sleep(10)) {
      const waiting = await side.query(
        `SELECT FROM pg_stat_activity WHERE datname=current_database()
           AND cardinality(pg_blocking_pids(pid))>0`,
      )
      seen = waiting.rowCount
      if (seen === blocked) return
    }
    assert.fail(`${blocked} waiting commands expected, ${seen} seen`)
  }
  // The purchase locks person, balance and membership and then stops at its own order.
  const hold = async (order: string) => {
    await admin('BEGIN')
    await admin('SELECT FROM jobs.check_order WHERE id=$1 FOR UPDATE', [order])
    return () => admin('COMMIT')
  }
  const member = (active: boolean) =>
    `UPDATE app.membership SET active=${active},billing=false WHERE organization_id=$1 AND user_id=$2`
  await admin(
    `UPDATE app.membership SET role='admin',scope='all',level='manage' WHERE organization_id=$1 AND user_id=$2`,
    [org, reader.subject],
  )
  await admin("UPDATE billing.budget SET maximum=2147483647 WHERE kind IN ('member','person')")

  await suite.test('the same person stores a row elsewhere', async () => {
    const { id } = await quote()
    const open = await hold(id)
    const bought = accept(id)
    await until(1)
    for (const [row, values] of [
      ['auth."user" WHERE id=$1', [owner.subject]],
      ['billing.wallet WHERE organization_id=$1', [org]],
      ['app.membership WHERE organization_id=$1 AND user_id=$2', [org, owner.subject]],
    ] as const) {
      // What the check of a foreign key takes, and what a deletion takes.
      const found = await side.query(`SELECT FROM ${row} FOR KEY SHARE NOWAIT`, [...values])
      assert.equal(found.rowCount, 1, row)
      await assert.rejects(side.query(`SELECT FROM ${row} FOR UPDATE NOWAIT`, [...values]), {
        code: '55P03',
      })
    }
    await side.query("SET lock_timeout='2s'")
    await side.query('INSERT INTO app.header_balance(user_id,visible) VALUES($1,true)', [owner.subject])
    await side.query('RESET lock_timeout')
    await open()
    assert.equal((await bought).state, 'ok')
    assert.equal(await settle(id, 'failed', 'late'), 0)
  })

  await suite.test('two purchases at once share one balance', async () => {
    // 5 USD × 0.92 × 1.5: 690 of 1000 cents, so only one of them fits.
    const dear = offer({ externalUsd: '5', maximumCents: 690 })
    for (const second of [reader, owner]) {
      const one = await quote(owner, undefined, dear)
      const two = await quote(second, input({ fresh: true }), dear)
      assert.deepEqual([one.affordable, two.affordable], [true, true])
      const open = await hold(one.id)
      const first = accept(one.id, owner, 690)
      await until(1)
      const next = accept(two.id, second, 690)
      await until(2)
      await open()
      assert.deepEqual([(await first).state, (await next).state], ['ok', 'balance'])
      assert.deepEqual(await wallet(), { balance: 1000, reserved: 690 })
      assert.equal(await settle(one.id, 'failed', 'late'), 0)
      assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
    }
  })

  await suite.test('a removal waits for the purchase, and a purchase for the removal', async () => {
    const late = await quote(reader)
    await admin('BEGIN')
    await admin(member(false), [org, reader.subject])
    const refused = assert.rejects(accept(late.id, reader), { code: 'forbidden' })
    await until(1)
    await admin('COMMIT')
    await refused
    assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })

    // Who comes back may not spend until someone allows it (member_spending.sql).
    await admin(member(true), [org, reader.subject])
    const early = await quote(reader)
    assert.deepEqual(await accept(early.id, reader), { state: 'limit' })
    assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
    await admin('SELECT billing.member_limit($1,$2,2147483647)', [org, reader.subject])
    const { id } = await quote(reader)
    const open = await hold(id)
    const bought = accept(id, reader)
    await until(1)
    const removed = office.query(member(false), [org, reader.subject])
    await until(2)
    await open()
    assert.equal((await bought).state, 'ok')
    assert.equal((await removed).rowCount, 1)
    assert.deepEqual(await wallet(), { balance: 1000, reserved: 25 })
    assert.equal(await settle(id, 'failed', 'late'), 0)
  })

  await suite.test('a purchase and a settlement at once both succeed at the first try', async () => {
    // The limit of the whole installation is what every purchase locks first.
    await admin(
      `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
       VALUES($1,'installation','local','cents','daily',1000000)`,
      [randomUUID()],
    )
    let balance = 1000
    for (const again of [false, true])
      for (const settlesFirst of [true, false]) {
        const { id } = await quote()
        assert.equal((await accept(id)).state, 'ok')
        assert.equal(await receive((await send(id, 1)).id), true)
        // Another check, or a second click on the one that is being settled.
        const wanted = again ? id : (await quote(owner, input({ fresh: true }))).id
        let [settlements, purchases] = [0, 0]
        const work = [
          () =>
            worker.process((tx) => {
              settlements++
              return tx.execute(sql`SELECT jobs.settle_check(${id},'partial','late') AS value`)
            }),
          () =>
            t.app.write(owner, (tx) => {
              purchases++
              return tx.execute(
                sql`SELECT jobs.accept_check(${org},${wanted},25,1,${'a'.repeat(64)})->>'state' AS value`,
              )
            }),
        ]
        // Both have to pass the balance. Whoever holds something the other one needs
        // while waiting here would end in a circle.
        await admin('BEGIN')
        await admin('SELECT FROM billing.wallet WHERE organization_id=$1 FOR UPDATE', [org])
        const running: Promise<{ rows: Record<string, unknown>[] }>[] = []
        for (const start of settlesFirst ? work : work.toReversed()) {
          running.push(start())
          await until(running.length)
        }
        await admin('COMMIT')
        const values = (await Promise.all(running)).map((answer) => answer.rows[0]?.value)
        // 0.06 USD × 0.92 × 1.5 = 8.28 cents, rounded up once.
        assert.deepEqual(values, settlesFirst ? [9, 'ok'] : ['ok', 9])
        assert.deepEqual([settlements, purchases], [1, 1])
        balance -= 9
        assert.deepEqual(await wallet(), { balance, reserved: again ? 0 : 25 })
        if (!again) assert.equal(await settle(wanted, 'failed', 'late'), 0)
      }
  })

  await suite.test('a website that changes its customer needs a new price', async () => {
    const { a, customerA, customerB } = t.fixture
    // A website only moves to a customer with a name.
    await admin("UPDATE app.customer SET name='Gartenbau Nord' WHERE id=$1", [customerB])
    const ask = {
      kind: 'prompt',
      domain: 'garten.example',
      site: a,
      market: 'DE|de',
      simulated: true,
      scope: { question: 'Wo?', engines: ['chatgpt'], modules: [{ module: 'promptAnswers' }] },
    } as never
    // 0.004 USD × 0.92 × 1.5 = 0.552 cents, so one cent.
    const price = offer({ externalUsd: '0.004', maximumCents: 1 })
    const payer = async (id: string) =>
      (
        await office.query<{ customer: string; state: string; holds: number }>(
          `SELECT customer_id AS customer,state,(SELECT count(*)::int FROM billing.check_hold h
             WHERE h.order_id=o.id) AS holds FROM jobs.check_order o WHERE id=$1`,
          [id],
        )
      ).rows[0]
    const bought = await quote(owner, ask, price)
    const { number } = await accept(bought.id, owner, 1)
    assert.ok(number)
    const old = await quote(owner, ask, price)
    // The purchase starts while the change is not committed yet, so it has to look again
    // once it holds the balance.
    const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info)
    const moved = Promise.withResolvers<void>()
    const commit = Promise.withResolvers<void>()
    const change = t.app.write({ ...owner, expectedAccess: info.accessRevision }, async (tx) => {
      const result = await organizations.change(
        tx,
        info,
        { action: 'assign', workspaceId: a, customerId: customerB },
        null,
        () => ({}),
        randomUUID(),
      )
      moved.resolve()
      await commit.promise
      return result
    })
    await Promise.race([moved.promise, change])
    const late = accept(old.id, owner, 1)
    await until(1)
    commit.resolve()
    const result = await change
    assert.ok(!('error' in result), JSON.stringify(result))
    assert.deepEqual(await late, { state: 'conflict' })
    assert.deepEqual(await payer(old.id), { customer: customerA, state: 'quoted', holds: 0 })
    // Asking again changes nothing. A bought check still opens for its old customer.
    assert.deepEqual(await accept(old.id, owner, 1), { state: 'conflict' })
    assert.deepEqual(await accept(bought.id, owner, 1), { state: 'ok', number })
    const fresh = await quote(owner, ask, price)
    assert.equal((await accept(fresh.id, owner, 1)).state, 'ok')
    const now = await payer(fresh.id)
    assert.deepEqual([now?.customer, now?.state], [customerB, 'accepted'])
    for (const { id } of [bought, fresh]) {
      const call = await send(id, 1, '0.004', 'promptAnswers')
      const page = { body: { domain: 'garten.example', date: day }, rows: 1, total: 1 }
      assert.equal(await receive(call.id, '0.004', page), true)
      assert.equal(await settle(id), 1)
    }
    assert.deepEqual(await wallet(), { balance: 1000 - 4 * 9 - 2, reserved: 0 })
  })
})

await test('a foreign team cannot take a Connect quote and concurrent clicks share a reservation', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await connectShop(resources)
  const { other, foreignOrg } = t.own.fixture
  const price = await t.quoteCheck()
  const result = await t.own.app.write(other, (tx) =>
    domainChecks.accept(
      tx,
      foreignOrg,
      price.id,
      price.maximumCents,
      price.priceVersion,
      t.hub.checkAccount()?.scope ?? null,
    ),
  )
  assert.equal(result.state, 'conflict')
  const [a, b] = await Promise.all([t.buyCheck(price), t.buyCheck(price)])
  assert.equal(a.number, b.number)
  const { rows } = await t.own.admin.query<{ team: string; maximum: number }>(
    'SELECT organization_id AS team,maximum FROM billing.connect_order WHERE id=$1',
    [price.id],
  )
  assert.deepEqual(rows, [{ team: t.team, maximum: price.maximumCents }])
  assert.equal(t.paths.length, 0)
})
