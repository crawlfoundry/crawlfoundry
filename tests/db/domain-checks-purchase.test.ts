// The purchase of a check through the shared book, with a test balance only.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { runService } from '@crawlfoundry/core'
import { SpendingJobsRequest } from '@crawlfoundry/contracts/spending-report'
import { readSpending, readSpendingJobs, type Principal } from '@crawlfoundry/database'
import { connectShop, first, shop, type Place } from './domain-checks-shop.ts'

await test('stopping waits for the purchase before locking its domain check', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, admin } = await shop(resources)
  const { owner, org } = t.fixture
  const order = await quote()
  await accept(order.id)
  await admin('BEGIN')
  await admin('SELECT id FROM jobs.check_order WHERE id=$1 FOR UPDATE', [order.id])
  const stopping = runService(t.app).organization.cancel(owner, org, order.id)
  try {
    const deadline = Date.now() + 5000
    while (
      !(
        await admin(`SELECT pid FROM pg_stat_activity
      WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))`)
      ).length
    ) {
      assert.ok(Date.now() < deadline, 'stop did not wait for the purchase')
      await admin('SELECT pg_stat_clear_snapshot()')
      await setTimeout(10)
    }
    const locked = await admin(
      'SELECT id FROM data.domain_check WHERE purchase_id=$1 FOR UPDATE NOWAIT',
      [order.id],
    )
    assert.equal(locked.length, 1)
  } finally {
    await admin('ROLLBACK')
    assert.equal((await stopping).stopping, true)
  }
})

await test('one reservation pays many pages and settles the receipts once', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, send, receive, settle, wallet, state, offer, input, admin } =
    await shop(resources)
  const q = await quote()
  assert.deepEqual([q.maximumCents, q.blocked, q.affordable], [25, null, true])
  await assert.rejects(quote(undefined, input(), offer({ maximumCents: 24 })))
  // Another price is another decision.
  assert.equal((await accept(q.id, undefined, 24)).state, 'conflict')
  assert.equal((await accept(q.id, undefined, 25, 2)).state, 'conflict')
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  assert.deepEqual(await accept(q.id), { state: 'ok', number: 1 })
  assert.deepEqual(await accept(q.id), { state: 'ok', number: 1 })
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 25 })
  const sent = await send(q.id, 1)
  assert.equal(sent.state, 'send')
  // No second request while one is open, and never the same one again.
  assert.equal((await send(q.id, 1)).state, 'sent')
  assert.equal((await send(q.id, 2)).state, 'wait')
  assert.equal(await receive(sent.id), true)
  assert.equal(await receive(sent.id), false)
  assert.equal((await send(q.id, 1)).state, 'sent')
  assert.equal((await send(q.id, 1, '0.06', 'anchors')).state, 'access')
  assert.equal(await receive((await send(q.id, 2)).id), true)
  assert.equal((await send(q.id, 3, '0.0601')).state, 'ceiling')
  // 0.12 USD × 0.92 × 1.5 = 16.56 cents, rounded once.
  assert.equal(await settle(q.id), 17)
  assert.equal(await settle(q.id), 17)
  assert.deepEqual(await wallet(), { balance: 983, reserved: 0 })
  assert.equal(await state(1), 'complete')
  assert.equal((await send(q.id, 3)).state, 'closed')
  // More of the same check is a new order behind the last page.
  const more = await quote(
    undefined,
    input({ scope: { modules: [{ module: 'links', rows: 5000 }] } }),
    offer({ extends: 1 }),
  )
  assert.deepEqual(await accept(more.id), { state: 'ok', number: 1 })
  // A stale cancel button still names the first order.
  await runService(t.app).organization.cancel(t.fixture.owner, t.fixture.org, q.id)
  assert.equal(await receive((await send(more.id, 3)).id), true)
  assert.equal(await settle(more.id), 9)
  assert.equal(first(await admin('SELECT max(page) AS n FROM data.domain_check_page')).n, 3)
})

await test('outages, overcharging and closing never cost more than agreed', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, send, receive, settle, wallet, state, admin, app } = await shop(resources)
  const { owner, org } = t.fixture
  const start = async () => {
    const q = await quote()
    const { number } = await accept(q.id)
    return { id: q.id, number }
  }
  // The supplier charges five times its list price. The customer pays the ceiling.
  const dear = await start()
  await receive((await send(dear.id, 1)).id, '0.30')
  assert.equal((await send(dear.id, 2)).state, 'ceiling')
  assert.equal(await settle(dear.id, 'partial', 'ceiling'), 25)
  // The second answer gets lost. The order waits for its receipt.
  const lost = await start()
  await receive((await send(lost.id, 1)).id)
  const open = (await send(lost.id, 2)).id
  assert.equal(await settle(lost.id, 'partial'), null)
  assert.equal(await receive(open, '0.06', null), true)
  // Only the answer that arrived is billed, the other one is the loss of the operator.
  assert.equal(await settle(lost.id, 'failed', 'late'), 9)
  assert.equal(await state(lost.number), 'partial')
  // No receipt within a day: everything unproven goes back, a late one changes nothing.
  const gone = await start()
  const silent = (await send(gone.id, 1)).id
  await admin('UPDATE jobs.check_call SET sent_at=sent_at-86400001 WHERE id=$1', [silent])
  assert.equal(await settle(gone.id, 'failed', 'late'), 0)
  const before = await wallet()
  assert.equal(await receive(silent), true)
  assert.deepEqual(await wallet(), before)
  assert.deepEqual(before, { balance: 966, reserved: 0 })
  // Stopped by the person, closed by the operator, access withdrawn.
  const stopped = await start()
  assert.equal(await app(owner, sql`SELECT jobs.stop_check(${org},${stopped.number}) AS value`), true)
  assert.equal((await send(stopped.id, 1)).state, 'cancelled')
  assert.equal(await settle(stopped.id, 'cancelled'), 0)
  const closed = await start()
  await receive((await send(closed.id, 1)).id)
  await admin(`INSERT INTO billing.purchase_channel(channel,supplier,epoch,open,changed_at,changed_by)
    SELECT 'cloud','dataforseo',epoch,false,1,'test' FROM app.installation`)
  assert.equal((await send(closed.id, 2)).state, 'blocked')
  assert.equal(await settle(closed.id, 'partial', 'blocked'), 9)
  const late = await quote()
  assert.equal(late.blocked, 'closed')
  assert.deepEqual(await accept(late.id), { state: 'blocked', reason: 'closed' })
  await admin('DELETE FROM billing.purchase_channel')
  const barred = await start()
  await admin("UPDATE app.organization SET disabled_modules=ARRAY['backlinks'] WHERE id=$1", [org])
  assert.equal((await send(barred.id, 1)).state, 'access')
  assert.equal(await settle(barred.id, 'failed', 'access'), 0)
  assert.deepEqual(await wallet(), { balance: 957, reserved: 0 })
})

await test('balance, limits, other organizations and an own supplier account', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, send, receive, settle, wallet, input, offer, admin } = await shop(resources)
  const { owner, reader, other, org, foreignOrg } = t.fixture
  await assert.rejects(quote(reader), { code: 'forbidden' })
  await assert.rejects(quote(other), { code: 'forbidden' })
  const q = await quote()
  // Nobody else accepts it. Under their own organization it is unknown.
  await assert.rejects(accept(q.id, other), { code: 'forbidden' })
  assert.deepEqual(await accept(q.id, other, 25, 1, foreignOrg), { state: 'conflict' })
  // 0.18 × 60 USD: more than the balance.
  const large = await quote(undefined, input(), offer({ externalUsd: '10', maximumCents: 1380 }))
  assert.equal(large.affordable, false)
  assert.deepEqual(await accept(large.id, owner, 1380), { state: 'balance' })
  await admin(
    `UPDATE billing.budget SET maximum=24 WHERE kind='organization' AND subject=$1 AND unit='cents'`,
    [org],
  )
  const limited = first(
    await admin(
      `SELECT count(*)::int AS n FROM billing.budget WHERE kind='organization' AND subject=$1 AND unit='cents'`,
      [org],
    ),
  ).n
  assert.ok(limited > 0)
  assert.deepEqual(await accept(q.id), { state: 'limit' })
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  assert.equal(first(await admin('SELECT count(*)::int AS n FROM data.domain_check')).n, 0)
  // The own account books nothing, but its cost counts against the limits.
  const own = offer({ payer: 'operator', channel: 'selfhost', maximumCents: 0 })
  const tooMuch = await quote(undefined, input(), { ...own, externalUsd: '0.30' })
  assert.deepEqual(await accept(tooMuch.id, owner, 0), { state: 'limit' })
  const mine = await quote(undefined, input(), own)
  assert.equal((await accept(mine.id, owner, 0)).state, 'ok')
  await receive((await send(mine.id, 1)).id)
  assert.equal(await settle(mine.id, 'partial'), 0)
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
  const counter = first(
    await admin(
      `SELECT c.reserved,c.consumed FROM billing.check_hold h JOIN billing.counter c ON c.budget=h.budget AND c."window"=h."window"
    JOIN billing.budget b ON b.id=h.budget WHERE b.kind='organization' AND h.order_id=$1 AND b.period<>'parallel'`,
      [mine.id],
    ),
  )
  assert.deepEqual([counter.reserved, counter.consumed], [0, 6])
  // An expired offer is no offer.
  const old = await quote(undefined, input(), own)
  await admin('UPDATE jobs.check_order SET created_at=1,expires_at=2 WHERE id=$1', [old.id])
  assert.deepEqual(await accept(old.id, owner, 0), { state: 'conflict' })
  assert.deepEqual(await accept(randomUUID()), { state: 'conflict' })
})

await test('a question inside the area of a customer follows the access to that website', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, app, quote, accept, send, receive, settle, offer, admin, day } = await shop(resources)
  const { owner, reader, other, org } = t.fixture
  const seen = await t.app.read(reader, (tx) =>
    tx.execute<Place>(sql`SELECT site,domain FROM app.sites()`),
  )
  const open = seen.rows[0]
  assert.ok(open)
  const hidden: Place = first(
    await admin(
      'SELECT id AS site,domain FROM app.workspace WHERE organization_id=$1 AND NOT id=ANY($2) LIMIT 1',
      [org, seen.rows.map((row) => row.site)],
    ),
  )
  const ask = (place: Place, domain = place.domain) =>
    ({
      kind: 'prompt',
      domain,
      site: place.site,
      market: 'DE|de',
      simulated: true,
      scope: { question: 'Wo?', engines: ['chatgpt'], modules: [{ module: 'promptAnswers' }] },
    }) as never
  // 0.004 USD × 0.92 × 1.5 = 0.552 cents, so one cent.
  const price = offer({ externalUsd: '0.004', maximumCents: 1 })
  const buy = async (place: Place) => {
    const q = await quote(owner, ask(place), price)
    const { number } = await accept(q.id, owner, 1)
    await receive((await send(q.id, 1, '0.004', 'promptAnswers')).id, '0.004', {
      body: { domain: place.domain, date: day },
      rows: 1,
      total: 1,
    })
    assert.equal(await settle(q.id), 1)
    return number
  }
  const [a, b] = [await buy(open), await buy(hidden)]
  const list = (who: Principal, site: string | null) =>
    app(who, sql`SELECT data.list_checks(${org},20,0,${site},'prompt') AS value`)
  const page = (who: Principal, n: number) =>
    app(who, sql`SELECT data.read_check_page(${org},${n},'promptAnswers',1) AS value`)
  assert.deepEqual(
    (await list(owner, open.site)).items.map((x) => x.number),
    [a],
  )
  assert.equal((await list(reader, open.site)).total, 1)
  assert.equal((await list(reader, hidden.site)).total, 0)
  assert.equal(await list(other, open.site), null)
  // The history of the tools stays free of them.
  assert.equal((await list(owner, null)).total, 0)
  assert.equal((await page(reader, a)).rows, 1)
  assert.equal(await page(reader, b), null)
  assert.equal(await page(other, a), null)
  // Reading is not buying, and the website decides the domain.
  await assert.rejects(quote(reader, ask(open), price), { code: 'forbidden' })
  const topic = {
    kind: 'mentions',
    domain: open.domain,
    site: open.site,
    market: 'DE|de',
    simulated: true,
    scope: { topic: 'Rosen', rows: 10, modules: [{ module: 'storedAnswers' }] },
  } as never
  const topicPrice = offer({ externalUsd: '0.11', maximumCents: 16 })
  await assert.rejects(quote(reader, topic, topicPrice), { code: 'forbidden' })
  await assert.rejects(quote(other, topic, topicPrice), { code: 'forbidden' })
  const held = await quote(owner, topic, topicPrice)
  const bought = await accept(held.id, owner, 16)
  const topics = (who: Principal) =>
    app(who, sql`SELECT data.list_checks(${org},20,0,${open.site},'mentions') AS value`)
  assert.deepEqual(
    (await topics(reader)).items.map((item) => item.number),
    [bought.number],
  )
  assert.equal(await topics(other), null)
  const foreign = await quote(owner, ask(open, 'fremd.example'), price)
  await assert.rejects(accept(foreign.id, owner, 1))
  await admin("UPDATE app.organization SET disabled_modules=ARRAY['visibility'] WHERE id=$1", [org])
  assert.equal((await list(reader, open.site)).total, 0)
})

await test('another try only after a refusal without cost, and no list waits for another', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, app, quote, accept, send, receive, settle, input, offer } = await shop(resources)
  const { owner, other, org } = t.fixture
  const both = input({
    scope: {
      modules: [
        { module: 'links', rows: 1000 },
        { module: 'anchors', rows: 1000 },
      ],
    },
  })
  const q = await quote(undefined, both, offer())
  const { number } = await accept(q.id)
  const links = await send(q.id, 1)
  const anchors = await send(q.id, 1, '0.06', 'anchors')
  assert.deepEqual([links.state, anchors.state], ['send', 'send'])
  // Refused and stated at zero: certainly no second purchase, three tries in all.
  assert.equal(await receive(links.id, '0', null), true)
  const second = await send(q.id, 1)
  assert.equal(second.state, 'send')
  assert.equal(await receive(second.id, '0', null), true)
  assert.equal(await receive((await send(q.id, 1)).id, '0', null), true)
  assert.equal((await send(q.id, 1)).state, 'sent')
  // Refused at a cost: never again.
  assert.equal(await receive(anchors.id, '0.06', null), true)
  assert.equal((await send(q.id, 1, '0.06', 'anchors')).state, 'sent')
  assert.equal(await settle(q.id, 'failed', 'rejected'), 0)
  const costs = (who: Principal) =>
    app(who, sql`SELECT jobs.check_costs(${org},ARRAY[${number}]::integer[]) AS value`)
  assert.deepEqual(await costs(owner), { [number]: { spentCents: 0, maximumCents: 25 } })
  assert.deepEqual(await costs(other), {})
})

await test('answers of AI systems are asked side by side, six at a time', async () => {
  await using resources = new AsyncDisposableStack()
  const { quote, accept, send, input, offer } = await shop(resources)
  const ask = input({
    kind: 'brand',
    market: 'DE|de',
    scope: { brand: 'Fremd', modules: [{ module: 'brandKnown' }] },
  })
  const q = await quote(undefined, ask, offer({ externalUsd: '0.04', maximumCents: 6 }))
  assert.equal((await accept(q.id, undefined, 6)).state, 'ok')
  const states: string[] = []
  for (let step = 1; step <= 7; step++)
    states.push((await send(q.id, step, '0.004', 'brandKnown')).state)
  assert.deepEqual(states, [...Array<string>(6).fill('send'), 'wait'])
})

await test('the terms say who may buy and hide the balance of others', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, app } = await shop(resources)
  const { owner, reader, other, org } = t.fixture
  const terms = (who: Principal, way = 'cloud') =>
    app(who, sql`SELECT jobs.check_terms(${org},'links',${way},${'a'.repeat(64)}) AS value`)
  assert.deepEqual(await terms(owner), { mayBuy: true, availableCents: 1000, blocked: null })
  assert.equal((await terms(reader)).mayBuy, false)
  assert.equal((await terms(owner, 'selfhost')).availableCents, null)
  await assert.rejects(terms(other), { code: 'forbidden' })
})

await test('checks and websites share one limit of the own supplier account', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, send, receive, settle, input, offer, admin } = await shop(resources)
  const { org } = t.fixture
  // 0.18 USD × 0.92 = 16.56 cents, held as 17. The account may spend 20 a day.
  const real = input({ simulated: false })
  const own = (extra = {}) =>
    offer({ payer: 'operator', channel: 'selfhost', maximumCents: 0, dailyCents: 20, ...extra })
  const spent = async () =>
    first(await admin('SELECT billing.installation_direct_spent($1)::int AS n', [Date.now() - 1000])).n
  const left = async (site: string | null) =>
    first(
      await admin(
        `SELECT billing.direct_remaining($1::uuid,$2::uuid,
           (SELECT customer_id FROM app.workspace WHERE id=$1::uuid),20,$3::bigint)::int AS n`,
        [site, org, Date.now()],
      ),
    ).n
  // Without a limit a real purchase of an own account is no offer at all.
  await assert.rejects(quote(undefined, real, own({ dailyCents: null })))
  const one = await quote(undefined, real, own())
  const two = await quote(undefined, input({ simulated: false, fresh: true }), own())
  assert.deepEqual([one.availableCents, one.affordable, two.affordable], [20, true, true])
  assert.equal(await spent(), 0)
  assert.equal((await accept(one.id, undefined, 0)).state, 'ok')
  assert.deepEqual([await spent(), await left(null), await left(t.fixture.a)], [17, 3, 20])
  // The second offer was affordable when it was made. The limit is asked again.
  assert.deepEqual(await accept(two.id, undefined, 0), { state: 'limit' })
  const short = await quote(undefined, real, own())
  assert.deepEqual([short.availableCents, short.affordable], [3, false])
  // One answer stored, one lost: 5.52 cents proven, the lost one counts with its maximum.
  assert.equal(await receive((await send(one.id, 1)).id), true)
  const lost = (await send(one.id, 2)).id
  await admin('UPDATE jobs.check_call SET sent_at=sent_at-86400001 WHERE id=$1', [lost])
  assert.equal(await settle(one.id, 'partial', 'late'), 0)
  assert.deepEqual([await spent(), await left(null)], [12, 8])
  // Its late receipt corrects the sum.
  assert.equal(await receive(lost, '0.01', null), true)
  assert.deepEqual([await spent(), await left(null)], [7, 13])
  // A played supplier costs nothing and is no part of it.
  const played = await quote(undefined, input(), own({ dailyCents: null }))
  assert.deepEqual([played.availableCents, played.affordable], [null, true])
  assert.equal((await accept(played.id, undefined, 0)).state, 'ok')
  assert.equal(await spent(), 7)
})

await test('settled sample checks appear once without a new wallet entry', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, send, receive, settle, input, offer, wallet } = await shop(resources)
  const { owner, org } = t.fixture
  const simulated = await quote(
    undefined,
    input(),
    offer({ payer: 'operator', channel: 'selfhost', maximumCents: 0 }),
  )
  await accept(simulated.id, undefined, 0)
  await receive((await send(simulated.id, 1)).id)
  assert.equal(await settle(simulated.id, 'partial', 'rejected'), 0)
  const before = await wallet()
  const run = await runService(t.app).organization.get(owner, org, simulated.id)
  assert.equal(run.cost.chargedCents, 6)
  const request = SpendingJobsRequest.parse({
    zone: 'UTC',
    asOf: Date.now(),
    sort: 'time',
    descending: false,
    page: 1,
    size: 50,
  })
  for (let read = 0; read < 2; read++) {
    const page = await t.app.read(owner, (tx) => readSpendingJobs(tx, org, request))
    assert.deepEqual(
      page.rows.map((row) => [row.operationId, row.cents, row.usd]),
      [[simulated.id, 6, null]],
    )
  }
  assert.deepEqual(await wallet(), before)
})

await test('the spending report counts every check once, in the currency that was paid', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, send, receive, settle, input, offer } = await shop(resources)
  const { owner, org } = t.fixture
  const billed = await quote()
  await accept(billed.id)
  await receive((await send(billed.id, 1)).id)
  await receive((await send(billed.id, 2)).id, '0.06', null)
  // 0.06 USD arrived: 8.28 cents, rounded up. The refused page is no business of the customer.
  assert.equal(await settle(billed.id, 'partial', 'rejected'), 9)
  const own = await quote(
    undefined,
    input({ simulated: false }),
    offer({ payer: 'operator', channel: 'selfhost', maximumCents: 0, dailyCents: 500 }),
  )
  await accept(own.id, undefined, 0)
  await receive((await send(own.id, 1)).id)
  await receive((await send(own.id, 2)).id, '0.02', null)
  assert.equal(await settle(own.id, 'partial', 'rejected'), 0)
  const runs = runService(t.app).organization
  assert.equal((await runs.get(owner, org, billed.id)).cost.chargedCents, 9)
  assert.equal((await runs.get(owner, org, own.id)).cost.chargedCents, 8)
  const open = await quote(
    undefined,
    input({
      kind: 'brand',
      market: 'DE|de',
      scope: { brand: 'Fremd', modules: [{ module: 'brandKnown' }] },
    }),
    offer({ externalUsd: '0.04', maximumCents: 6 }),
  )
  await accept(open.id, undefined, 6)
  const zone = 'Europe/Berlin'
  const report = await t.app.read(owner, (tx) => readSpending(tx, org, { zone }))
  const page = await t.app.read(owner, (tx) =>
    readSpendingJobs(
      tx,
      org,
      SpendingJobsRequest.parse({
        zone,
        asOf: report.asOf,
        sort: 'time',
        descending: false,
        page: 1,
        size: 50,
      }),
    ),
  )
  assert.deepEqual(
    page.rows.map((row) => [
      row.operationId,
      row.tool,
      row.workspaceId,
      row.result,
      row.cents,
      row.heldCents,
      row.usd,
      row.undeliveredUsd,
    ]),
    [
      [billed.id, 'marketLinks', null, 'partial', 9, null, null, null],
      [own.id, 'marketLinks', null, 'partial', null, null, '0.08', '0.02'],
      [open.id, 'visibility', null, 'running', null, 6, null, null],
    ],
  )
  assert.partialDeepStrictEqual(report.totals, { jobs: 3, cents: 9, usd: '0.08', undelivered: 1 })
  assert.deepEqual(
    report.sites.map((site) => [site.site, site.jobs]),
    [['none', 3]],
  )
  // The own account counts with 7.36 cents, rounded up, so the course of the month adds up.
  assert.ok(report.month)
  assert.deepEqual([report.month.consumedCents, report.month.reservedCents], [17, 6])
})

await test('two clicks and two people at once never buy more than once or beyond the limit', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, wallet, offer, input, admin } = await shop(resources)
  const { owner, reader, org } = t.fixture
  const count = async (query: string, values: unknown[] = []) => first(await admin(query, values)).n
  const q = await quote()
  const same = await Promise.all([accept(q.id), accept(q.id), accept(q.id)])
  assert.deepEqual(same, Array(3).fill({ state: 'ok', number: 1 }))
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 25 })
  assert.equal(await count('SELECT count(*)::int AS n FROM data.domain_check'), 1)
  assert.equal(
    await count(
      "SELECT count(*)::int AS n FROM billing.ledger_event WHERE kind='reserve' AND source_id=$1",
      [q.id],
    ),
    1,
  )

  await admin(
    `UPDATE app.membership SET role='admin',scope='all',level='manage' WHERE organization_id=$1 AND user_id=$2`,
    [org, reader.subject],
  )
  await admin("UPDATE billing.budget SET maximum=2147483647 WHERE kind IN ('member','person')")
  // 5 USD × 0.92 × 1.5: 690 of the 975 cents that are left, so only one of them fits.
  const dear = offer({ externalUsd: '5', maximumCents: 690 })
  const race = async (price: ReturnType<typeof offer>, cents: number, ask = input()) => {
    const independent = { ...ask, fresh: true }
    const offers = [
      await quote(owner, independent, price),
      await quote(reader, independent, price),
    ] as const
    // Alone each of them could be bought.
    assert.deepEqual([offers[0].affordable, offers[1].affordable], [true, true])
    const answers = await Promise.all([
      accept(offers[0].id, owner, cents),
      accept(offers[1].id, reader, cents),
    ])
    return answers.map((answer) => answer.state).sort()
  }
  assert.deepEqual(await race(dear, 690), ['balance', 'ok'])
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 715 })
  // The own supplier account may spend 20 a day, each check holds 17.
  const own = offer({ payer: 'operator', channel: 'selfhost', maximumCents: 0, dailyCents: 20 })
  assert.deepEqual(await race(own, 0, input({ simulated: false })), ['limit', 'ok'])
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 715 })
  // What was refused left neither a check nor a hold.
  assert.equal(await count('SELECT count(*)::int AS n FROM data.domain_check'), 3)
  assert.equal(await count('SELECT count(DISTINCT order_id)::int AS n FROM billing.check_hold'), 3)
})

async function twoBuyers(resources: AsyncDisposableStack) {
  const store = await shop(resources)
  const { t, admin } = store
  const { org, reader } = t.fixture
  await admin(
    "UPDATE app.membership SET role='admin',scope='all',level='manage' WHERE organization_id=$1 AND user_id=$2",
    [org, reader.subject],
  )
  await admin("UPDATE billing.budget SET maximum=2147483647 WHERE kind IN ('member','person')")
  return store
}

await test('two people confirming equivalent offers reserve once even with no customer', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, wallet, settle } = await twoBuyers(resources)
  const { owner, reader } = t.fixture
  const one = await quote(owner)
  const two = await quote(reader)
  const results = await Promise.all([accept(one.id, owner), accept(two.id, reader)])
  assert.deepEqual(results, [
    { state: 'ok', number: 1 },
    { state: 'ok', number: 1 },
  ])
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 25 })
  const orders = await t.admin.query<{ id: string }>(
    "SELECT id FROM jobs.check_order WHERE state='accepted'",
  )
  assert.equal(orders.rows.length, 1)
  await settle(orders.rows[0]!.id, 'failed', 'late')
  assert.deepEqual(await accept(one.id, owner), results[0])
  assert.deepEqual(await accept(two.id, reader), results[1])
  assert.deepEqual(await wallet(), { balance: 1000, reserved: 0 })
})

await test('a check completed since the second offer opens without another reservation', async () => {
  await using resources = new AsyncDisposableStack()
  const { t, quote, accept, send, receive, settle, wallet, input } = await twoBuyers(resources)
  const { reader } = t.fixture
  const first = await quote()
  const second = await quote(reader)
  const fresh = await quote(undefined, input({ fresh: true }))
  assert.deepEqual(await accept(first.id), { state: 'ok', number: 1 })
  for (const step of [1, 2, 3]) assert.equal(await receive((await send(first.id, step)).id), true)
  assert.equal(await settle(first.id), 25)
  assert.deepEqual(await accept(second.id, reader), { state: 'ok', number: 1 })
  assert.deepEqual(await wallet(), { balance: 975, reserved: 0 })
  assert.deepEqual(await accept(fresh.id), { state: 'ok', number: 2 })
  assert.deepEqual(await accept(second.id, reader), { state: 'ok', number: 1 })
  assert.deepEqual(await wallet(), { balance: 975, reserved: 25 })
})

await test('Connect rounds a check once, releases the unused amount and reports only the receipt', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await connectShop(resources)
  const price = await t.quoteCheck()
  // (0.024036 + 0.06) * 126 = 10.588536 cents. Separate pages would cost 12.
  assert.equal(price.maximumCents, 11)
  await assert.rejects(t.buyCheck({ ...price, maximumCents: 10 }), { code: 'conflict' })
  const { number } = await t.buyCheck(price)
  const before = await t.wallet()
  const records = async () =>
    (
      await t.own.admin.query<object>(
        `SELECT c.source,c.maximum,c.charged,billing.check_commitment(j)::int AS own
       FROM jobs.check_order j JOIN billing.connect_order c USING(id) WHERE j.id=$1`,
        [price.id],
      )
    ).rows
  assert.deepEqual(await records(), [{ source: 'check', maximum: 11, charged: null, own: 0 }])
  await t.runCheck()
  assert.equal((await t.entry(number)).state, 'complete')
  assert.equal(t.paths.length, 2)
  assert.equal((await t.wallet()).reserved, before.reserved + 11)
  await t.upkeep()
  await t.upkeep()
  const { charged } = await t.sale(price.id)
  assert.ok(charged && charged < 11)
  assert.deepEqual(await records(), [{ source: 'check', maximum: 11, charged, own: 0 }])
  assert.deepEqual(await t.wallet(), { ...before, balance: before.balance - charged })
  assert.equal((await t.entry(number)).cost?.spentCents, charged)
  const run = await runService(t.own.app).organization.get(t.actor, t.team, price.id)
  assert.equal(run.cost.chargedCents, charged)
  const report = await t.own.app.read(t.actor, (tx) =>
    readSpending(tx, t.team, { zone: 'Europe/Berlin' }),
  )
  assert.partialDeepStrictEqual(report.totals, { jobs: 1, cents: charged, usd: '0' })
})
