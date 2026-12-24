// What a bought check leaves in the bookings, the statement of a customer and the activity.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import {
  ActivityDaysRequest,
  ActivityOverviewRequest,
  type ActivityJob,
} from '@crawlfoundry/contracts/activity'
import {
  monthlyUsage,
  readActivityDays,
  readActivityOverview,
  readFunds,
  type Principal,
} from '@crawlfoundry/database'
import { first, shop } from './domain-checks-shop.ts'

type Shop = Awaited<ReturnType<typeof shop>>

// A question inside a website of a customer, one answer for one cent.
async function question({ t, admin, day, offer, quote, accept, send, receive, settle }: Shop) {
  const { owner, a } = t.fixture
  const { domain } = first(await admin('SELECT domain FROM app.workspace WHERE id=$1', [a]))
  const buy = async (extra: object = {}, simulated = true) => {
    const ask = {
      kind: 'prompt',
      domain,
      site: a,
      market: 'DE|de',
      simulated,
      scope: { question: 'Wo?', engines: ['chatgpt'], modules: [{ module: 'promptAnswers' }] },
    } as never
    const price = offer({ externalUsd: '0.004', maximumCents: 1, ...extra })
    const q = await quote(owner, ask, price)
    const { number } = await accept(q.id, owner, price.maximumCents)
    await receive((await send(q.id, 1, '0.004', 'promptAnswers')).id, '0.004', {
      body: { domain, date: day },
      rows: 1,
      total: 1,
    })
    await settle(q.id)
    return { id: q.id, number }
  }
  return { domain, buy }
}

await test('the bookings explain the balance after a purchase, a partial return and a stop', async () => {
  await using resources = new AsyncDisposableStack()
  const goods = await shop(resources)
  const { t, app, admin, quote, accept, send, receive, settle, wallet } = goods
  const { owner, reader, org } = t.fixture
  const read = (who: Principal = owner) => t.app.read(who, (tx) => readFunds(tx, org))
  // The balance started with 1,000 cents. Every change since then has a booking.
  const agrees = async () => {
    const funds = await read()
    const sum = (entry: string) =>
      funds.bookings.reduce((n, row) => n + (row.entry === entry ? row.amountCents : 0), 0)
    const booked = {
      balance: 1000 - sum('capture'),
      reserved: sum('reserve') - sum('capture') - sum('release'),
    }
    assert.deepEqual(booked, await wallet())
    const keys = funds.bookings.map((row) => row.reference + row.entry)
    assert.equal(new Set(keys).size, keys.length)
    return funds
  }
  const entries = async (id: string) =>
    Object.fromEntries(
      (await agrees()).bookings
        .filter((row) => row.reference === id)
        .map((row) => [row.entry, row.amountCents]),
    )

  const part = await quote()
  await accept(part.id)
  assert.deepEqual(await entries(part.id), { reserve: 25 })
  await receive((await send(part.id, 1)).id)
  assert.equal(await settle(part.id, 'partial', 'late'), 9)
  assert.deepEqual(await entries(part.id), { reserve: 25, capture: 9, release: 16 })

  const stopped = await quote()
  const { number } = await accept(stopped.id)
  await app(owner, sql`SELECT jobs.stop_check(${org},${number}) AS value`)
  assert.equal(await settle(stopped.id, 'cancelled'), 0)
  assert.deepEqual(await entries(stopped.id), { reserve: 25, release: 25 })

  const { domain, buy } = await question(goods)
  const asked = await buy()
  // The other sources of the book, here without a job of their own.
  const others = ['visibility', 'agent', 'discovery', 'area', 'brief']
  const ids = others.map((source) => [randomUUID(), source] as const)
  for (const [id, source] of ids) {
    await admin('SELECT billing.purchase_reserve($1,$2,$3,$4,5,1,$5)', [
      org,
      source,
      id,
      owner.subject,
      Date.now(),
    ])
    await admin('SELECT billing.purchase_settle($1,$2,$3,2,$4)', [org, source, id, Date.now()])
  }
  const all = await agrees()
  const named = (list: typeof all.bookings, id: string) => {
    const rows = list.filter((row) => row.reference === id)
    assert.ok(rows.length)
    return [...new Set(rows.map((row) => `${row.purpose ?? '–'} ${row.domain ?? '–'}`))]
  }
  assert.deepEqual(named(all.bookings, part.id), ['check –'])
  assert.deepEqual(named(all.bookings, asked.id), ['check ' + domain])
  for (const [id, source] of ids) assert.deepEqual(named(all.bookings, id), [source + ' –'])

  // Someone who only settles the accounts sees the amounts, not what was bought.
  await admin("UPDATE app.membership SET billing=true,scope='none' WHERE user_id=$1", [reader.subject])
  const finance = await read(reader)
  assert.deepEqual(finance.wallet, all.wallet)
  assert.equal(finance.bookings.length, all.bookings.length)
  assert.deepEqual(named(finance.bookings, part.id), ['– –'])
  assert.deepEqual(named(finance.bookings, asked.id), ['– –'])
  assert.ok(!JSON.stringify(finance).includes('.example'))
})

await test('a statement holds the checks of its customer and never a free one', async () => {
  await using resources = new AsyncDisposableStack()
  const goods = await shop(resources)
  const { t, admin, quote, accept, send, receive, settle } = goods
  const { owner, org, customerA, customerB } = t.fixture
  await admin("UPDATE app.customer SET name='Kunde' WHERE id IN ($1,$2)", [customerA, customerB])
  const free = await quote()
  await accept(free.id)
  await receive((await send(free.id, 1)).id)
  assert.equal(await settle(free.id, 'partial'), 9)
  const { buy } = await question(goods)
  await buy()
  // Our own account: 0.004 USD × 0.92, kept exactly until the month is summed.
  await buy({ payer: 'operator', channel: 'selfhost', maximumCents: 0, dailyCents: 500 }, false)
  const lines = async (customerId: string) =>
    (
      await t.app.read(owner, (tx) =>
        monthlyUsage(tx, org, {
          customerId,
          month: new Date().toISOString().slice(0, 7),
          markupBps: 0,
        }),
      )
    ).lines.map((line) => [line.service, line.basis, line.count, line.costEur])
  assert.deepEqual(await lines(customerA), [
    ['visibility', 'direct', 1, '0.00368'],
    ['visibility', 'platform', 1, '0.01'],
  ])
  assert.deepEqual(await lines(customerB), [])
  // The usage page counts the same receipt for the own account.
  assert.equal((await t.app.read(owner, (tx) => readFunds(tx, org))).supplier?.billedUsd, '0.004')
})

await test('the activity names person, amount and end of a check, its domain only while it can be opened', async () => {
  await using resources = new AsyncDisposableStack()
  const goods = await shop(resources)
  const { t, app, admin, quote, accept, send, receive, settle } = goods
  const { owner, reader, org, a, b } = t.fixture
  const scope = { zone: 'UTC', period: 14 }
  const listed = async (input: object = {}) => {
    const days = await t.app.read(owner, (tx) =>
      readActivityDays(tx, org, ActivityDaysRequest.parse({ ...scope, ...input })),
    )
    const groups = days.days.flatMap((day) => day.jobs.filter((job) => job.kind === 'domainCheck'))
    return { groups, rows: groups.flatMap((group): ActivityJob[] => group.rows) }
  }
  const only = async (id: string, input?: object) => {
    const row = (await listed(input)).rows.find((job) => job.id === id)
    assert.ok(row?.check)
    return { ...row, check: row.check }
  }
  const q = await quote()
  assert.equal((await listed()).rows.length, 0)
  const { number } = await accept(q.id)
  const open = await only(q.id)
  assert.deepEqual([open.status, open.workspaceId, open.trigger.by], ['running', null, 'person'])
  assert.deepEqual(open.check, {
    kind: 'links',
    number,
    domain: 'fremd.example',
    endedAt: null,
    maximumCents: 25,
    cents: null,
  })
  await receive((await send(q.id, 1)).id)
  await settle(q.id, 'partial', 'late')
  const done = await only(q.id)
  assert.equal(done.status, 'partial')
  assert.equal(done.check.cents, 9)
  assert.ok((done.check.endedAt ?? 0) >= done.at)
  // Only purchases without a website: the group counts none.
  assert.deepEqual(
    (await listed()).groups.map((group) => [group.count, group.sites]),
    [[1, 0]],
  )

  const { domain, buy } = await question(goods)
  const asked = await buy()
  assert.deepEqual((await only(asked.id)).check.domain, domain)
  const ids = async (input: object) => (await listed(input)).rows.map((row) => row.id)
  assert.deepEqual(await ids({ workspaceId: a }), [asked.id])
  assert.deepEqual(await ids({ workspaceId: b }), [])
  assert.deepEqual(await ids({ term: 'fremd' }), [q.id])
  const overview = await t.app.read(owner, (tx) =>
    readActivityOverview(tx, org, ActivityOverviewRequest.parse(scope)),
  )
  assert.equal(overview.kinds.domainCheck, 2)

  // Once the check is deleted, the purchase stays and its subject is gone.
  assert.equal(await app(owner, sql`SELECT data.remove_check(${org},${number}) AS value`), true)
  const removed = await only(q.id)
  assert.deepEqual([removed.check.number, removed.check.domain, removed.check.cents], [null, null, 9])
  assert.deepEqual(await ids({ term: 'fremd' }), [])
  // A disabled area shows nothing, and nobody but administrators reads the page.
  await admin("UPDATE app.organization SET disabled_modules=ARRAY['backlinks'] WHERE id=$1", [org])
  assert.deepEqual(await ids({}), [asked.id])
  await assert.rejects(
    t.app.read(reader, (tx) => readActivityDays(tx, org, ActivityDaysRequest.parse(scope))),
    { code: 'forbidden' },
  )
})
