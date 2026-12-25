// The month of the spending report and the counter of the monthly limit, for the purchases that settle
// through their own reservations: local checks, Google Maps and keyword research.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Client } from 'pg'
import { tomorrow } from '../area-clock.ts'
import { setup } from '../setup.ts'
import { activate, at, day, hosted, hour, morning, selfhost, single } from './area-run-fixture.ts'
import { world } from './keyword-discovery-fixture.ts'
import { mapsGrid } from './maps-run-fixture.ts'
import { beforeMigration } from './before-migration.ts'
import { history, past } from './spending-fixture.ts'

type Month = {
  maximumCents: number
  consumedCents: number
  reservedCents: number
  days: { date: string; cents: number }[]
}
const limit = `SELECT id FROM billing.budget WHERE kind='organization' AND subject=$1 AND unit='cents' AND period='monthly'`
const reader = (db: Client, org: string) => ({
  // What binds: the counter every admission checks.
  counter: async () => {
    const { rows } = await db.query<{ reserved: number; consumed: number }>(
      `SELECT reserved,consumed FROM billing.counter WHERE "window"='monthly' AND budget=(${limit})`,
      [org],
    )
    return rows[0]
  },
  // What the report shows at that time, or nothing. The simulated day is not over yet for the real clock.
  month: async (asOf: number) => {
    const { rows } = await db.query<{ month: Month | null }>(
      'SELECT billing.spending_month($1,$2) AS month',
      [org, asOf],
    )
    const month = rows[0]?.month
    return month && [month.consumedCents, month.reservedCents, month.days.at(-1)?.cents]
  },
  cap: (cents: number) =>
    db.query(`UPDATE billing.budget SET maximum=$2 WHERE id=(${limit})`, [org, cents]),
})

for (const place of ['selfhost', 'cloud'] as const)
  await test(`local checks and Google Maps count against the monthly limit and in its month: ${place}`, async () => {
    await using resources = new AsyncDisposableStack()
    const t = place === 'cloud' ? await hosted(resources) : await selfhost(resources)
    const db = 'cash' in t ? t.cash : t.admin
    if ('agree' in t) await t.agree({ products: ['areaMaps'] })
    const { counter, month, cap } = reader(db, t.org)
    const buy = (config: Parameters<typeof activate>[3]) =>
      activate(t.service, t.owner, t.a, config, { maximumRuns: 1 })
    const now = morning + hour
    await t.setClock(now)

    // Waiting for its result, the check holds its maximum.
    const grid = await buy(single)
    await t.tick()
    assert.deepEqual(await counter(), { reserved: 1, consumed: 0 })
    assert.deepEqual(await month(now + 1), [0, 1, 0])
    t.supplier.ready = true
    await t.tick(2)
    assert.partialDeepStrictEqual(await t.run(grid), [{ state: 'ready', cost: 1 }])
    assert.deepEqual(await counter(), { reserved: 0, consumed: 1 })
    assert.deepEqual(await month(now + 1), [1, 0, 1])

    const maps = await buy(await mapsGrid(t.app, t.owner, t.a))
    await t.tick(3)
    assert.partialDeepStrictEqual(await t.run(maps), [{ state: 'ready', cost: 1 }])
    assert.deepEqual(await counter(), { reserved: 0, consumed: 2 })
    assert.deepEqual(await month(now + 1), [2, 0, 2])

    // The limit is used up, so the next check neither starts nor sends anything.
    await cap(2)
    const sent = t.supplier.posts
    const refused = await buy(single)
    await t.tick(3)
    assert.deepEqual(await t.run(refused), [])
    assert.equal((await t.plan(refused)).reason, 'budget')
    assert.equal(t.supplier.posts, sent)
    assert.deepEqual(await counter(), { reserved: 0, consumed: 2 })
  })

await test('a check with a lost receipt counts in full in the month it ended', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const { counter, month } = reader(t.admin, t.org)
  const date = new Date(tomorrow)
  const turn = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
  const accepted = turn - 12 * hour
  const id = await activate(t.service, t.owner, t.a, single, {
    maximumRuns: 1,
    firstAt: accepted - hour,
  })
  t.supplier.lost = true
  await at(accepted, t.setClock, () => t.tick())
  assert.deepEqual(await counter(), { reserved: 1, consumed: 0 })
  await at(accepted + day + hour, t.setClock, () => t.tick())
  await at(accepted + day + 2 * hour, t.setClock, () => t.tick())
  assert.partialDeepStrictEqual(await t.run(id), [{ state: 'failed', cost: 1, maximum: 1 }])
  assert.deepEqual(await counter(), { reserved: 0, consumed: 1 })
  assert.deepEqual(await month(accepted + day + 3 * hour), [1, 0, 1])
  // Earlier runs kept the price open and counted their maximum.
  await t.admin.query(
    "UPDATE jobs.area_run SET state='unresolved',cost_cents=NULL WHERE schedule_id=$1",
    [id],
  )
  assert.deepEqual(await month(accepted + day + 3 * hour), [1, 0, 1])
})

await test('research counts when its reservation is released and stays when it is removed', async () => {
  await using t = await setup()
  let answers = Infinity
  await using w = await world(t, {
    dataforseo: (request, reply) =>
      request.url.endsWith('/id_list') || answers-- <= 0
        ? Promise.reject(new Error('Lost supplier response'))
        : Promise.resolve(reply()),
  })
  const { a, owner, org } = t.fixture
  const { counter, month, cap } = reader(t.admin, org)
  const soon = () => month(Date.now() + 1000)
  const start = async () => {
    const run = await w.discovery.create(owner, a, {
      seeds: ['Kaffeemaschine', 'Espressomaschine', 'Filterkaffee'],
      market: 'DE',
      language: 'de',
      groups: ['base'],
    })
    await w.drain()
    return run
  }
  const buy = async (number: number, seeds: string[]) => {
    const quote = await w.discovery.quote(owner, a, number, {
      ...{ kind: 'related', modes: ['related'], seeds, limit: 10 },
    })
    const { id } = await w.confirm(owner, a, number, quote)
    await w.drain()
    const { rows } = await t.admin.query<{ state: string; charged: number; held: number }>(
      'SELECT state,charged_cents AS charged,held_cents AS held FROM data.discovery_task WHERE id=$1',
      [id],
    )
    assert.ok(rows[0])
    return { id, ...rows[0] }
  }

  const { number } = await start()
  const first = await buy(number, ['Kaffeemaschine'])
  assert.equal(first.state, 'completed')
  assert.ok(first.charged > 0)
  assert.deepEqual(await counter(), { reserved: 0, consumed: first.charged })
  assert.deepEqual(await soon(), [first.charged, 0, first.charged])
  await w.discovery.remove(owner, a, number)
  assert.deepEqual(await counter(), { reserved: 0, consumed: first.charged })
  assert.deepEqual(await soon(), [first.charged, 0, first.charged])

  // One answer came, the other is lost. The whole maximum stays reserved until the receipt is given up.
  const next = await start()
  answers = 1
  const open = await buy(next.number, ['Kaffeemaschine', 'Espressomaschine'])
  assert.equal(open.state, 'unresolved')
  assert.ok(open.charged > 0 && open.held > 0)
  const held = await counter()
  assert.equal(held?.consumed, first.charged)
  assert.ok(held.reserved >= open.charged + open.held)
  assert.deepEqual(await soon(), [first.charged, held.reserved, first.charged])
  // Ordered and finished in an earlier month, released in this one.
  await t.admin.query(
    `UPDATE data.discovery_task SET held_until=1,created_at=created_at-$2::bigint,accepted_at=accepted_at-$2::bigint,
       finished_at=finished_at-$2::bigint WHERE id=$1`,
    [open.id, 40 * day],
  )
  assert.equal((await w.runner.sweep()).released, 1)
  const total = first.charged + open.charged
  assert.deepEqual(await counter(), { reserved: 0, consumed: total })
  assert.deepEqual(await soon(), [total, 0, total])

  // The limit is used up: the price shows, the purchase does not start.
  await cap(total)
  answers = Infinity
  const posts = w.posts()
  const quote = await w.discovery.quote(owner, a, next.number, {
    ...{ kind: 'related', modes: ['related'], seeds: ['Filterkaffee'], limit: 10 },
  })
  await assert.rejects(w.confirm(owner, a, next.number, quote), { code: 'limit_reached' })
  await w.drain()
  assert.equal(w.posts(), posts)
  assert.deepEqual(await counter(), { reserved: 0, consumed: total })
})

await test('the upgrade dates earlier checks and research, so their month shows at once', async () => {
  await using resources = new AsyncDisposableStack()
  const { db, f, epoch, upgrade } = await beforeMigration(resources, 'wallet_spending_month.sql')
  const { org, a, customerA, owner } = f
  await db.query('COMMIT')
  const now = Date.now()
  const { counter, month } = reader(db, org)
  await past(db, async () => {
    const write = history(db, {
      ...{ organization: org, workspace: a, customer: customerA, epoch, actor: owner.subject },
    })
    const run = await write.area({ start: now - 2, end: now - 1, state: 'ready', cents: 3, usd: '0.03' })
    const waiting = await write.area({ start: now - 2, state: 'running' })
    const { id } = await write.discovery({
      start: now - 2,
      end: now - 1,
      state: 'completed',
      cents: 4,
      usd: '0.04',
    })
    await db.query(
      `INSERT INTO billing.counter(budget,"window",consumed) SELECT id,'monthly',7 FROM (${limit}) b`,
      [org],
    )
    await db.query(
      `UPDATE jobs.area_run SET holds=jsonb_build_array(jsonb_build_object('id',(${limit}),'bucket','monthly'))
       WHERE id=ANY($2)`,
      [org, [run, waiting]],
    )
    await db.query(
      `INSERT INTO billing.discovery_hold(task_id,budget,"window",amount,settled) SELECT $2,id,'monthly',9,true FROM (${limit}) b`,
      [org, id],
    )
  })
  assert.equal(await month(now), null)
  await upgrade('all')
  assert.deepEqual(await counter(), { reserved: 0, consumed: 7 })
  assert.deepEqual(await month(now), [7, 0, 7])
  const { rows } = await db.query(
    'SELECT state,settled_at IS NULL AS open FROM jobs.area_run ORDER BY state',
  )
  assert.deepEqual(rows, [
    { state: 'ready', open: false },
    { state: 'running', open: true },
  ])
})
