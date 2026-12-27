// One budget for the websites of several customers. It counts every purchase of the connection,
// stops all of them at once and tells nobody about a customer they may not see.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents, WorkspaceId } from '@crawlfoundry/contracts/access'
import { PreviewedSchedule } from '@crawlfoundry/contracts/agent/automation'
import { presetRights, type SiteSelection } from '@crawlfoundry/contracts/agent/connections'
import { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { agentConnections, connectionBudgets } from '@crawlfoundry/core'
import { organizations } from '@crawlfoundry/database'
import { budgetOf, type Channel, type Program } from '../agent.ts'
import { buying, figures, hosted } from '../purchases.ts'
import { change as closure } from './closure-fixture.ts'
import { handovers } from './handover.ts'
import { connect } from './shared-connection.ts'

async function shop(resources: AsyncDisposableStack) {
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const { org, owner } = t.fixture
  // The admin asks the way the server does.
  await t.admin.query(
    "SELECT set_config('cf.epoch',epoch::text,false),set_config('cf.policy',policy,false) FROM app.installation",
  )
  const start = (selection: SiteSelection = 'allIncludingFuture', channel: Channel = 'api') =>
    connect(t, t.server.origin, selection, { channel })
  let word = 0
  const phrases = (count: number) => Array.from({ length: count }, () => `wort ${String(++word)}`)
  async function offer(key: Program, site: WorkspaceId, count = 1) {
    const keywordIds = await t.add(phrases(count), site)
    return t.data(PurchasePreview, await t.send(key, '/keywords/data/preview', { keywordIds }, site))
  }
  const take = async (key: Program, site: WorkspaceId, previewId: string | null) =>
    t.data(Purchase, await t.send(key, '/purchases', { previewId }, site))
  const buy = async (key: Program, site: WorkspaceId, count = 1) =>
    take(key, site, (await offer(key, site, count)).previewId)
  async function bought(key: Program, site: WorkspaceId) {
    const { state, reason, runs } = await buy(key, site)
    assert.equal(state, 'accepted', reason ?? undefined)
    return { site, run: runs[0] ?? assert.fail() }
  }
  type Order = Awaited<ReturnType<typeof bought>>
  const dispatch = ({ run, site }: Order) => t.deliver(run, figures, site)
  // Nothing was asked for these orders and nothing stays reserved.
  async function stopped(...orders: Order[]) {
    const asked = t.requests.length
    for (const order of orders) assert.notEqual(await dispatch(order), 'completed')
    assert.equal(t.requests.length, asked)
    assert.equal((await t.wallet())?.reserved, 0)
  }
  const change = (key: Program, wish: Parameters<typeof agentConnections.changeConnection>[4]) =>
    agentConnections.changeConnection(t.app, owner, org, key.connection.id, wish)
  // A schedule for the backlinks of a website, paid from the shared budget.
  async function schedule(key: Program, site: WorkspaceId) {
    const call = (name: string, input: object) => t.server.call(key, name, { site, ...input })
    const wish = { kind: 'backlinks', rhythm: { frequency: 'monthly' } }
    const { previewId, purchase } = t.data(PreviewedSchedule, await call('schedules_preview', wish))
    const { state, reason, scheduleId } = t.data(
      Purchase,
      await call('purchases_confirm', { previewId }),
    )
    assert.equal(state, 'accepted', reason ?? undefined)
    return { id: scheduleId ?? assert.fail(), totalCents: purchase?.schedule?.totalCents ?? 0 }
  }
  const scheduleStop = async (id: string) =>
    (
      await t.admin.query<{ stop: string | null }>(
        "SELECT jobs.agent_order_stop('schedule',$1) AS stop",
        [id],
      )
    ).rows[0]?.stop
  async function lower(key: Program, limits: { perPurchaseCents?: number; totalCents?: number }) {
    const { budget } = await t.budget(key)
    await connectionBudgets.lowerBudget(t.app, owner, org, key.connection.id, {
      budgetId: budget?.id ?? assert.fail(),
      ...(limits.perPurchaseCents && { perPurchaseCents: Cents.parse(limits.perPurchaseCents) }),
      ...(limits.totalCents && { totalCents: Cents.parse(limits.totalCents) }),
    })
  }
  return {
    ...{ ...t, start, offer, take, buy, bought, dispatch },
    ...{ stopped, change, schedule, scheduleStop, lower },
  }
}

await test('customers of one connection compete for one budget', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { a, b } = t.fixture
  const key = await t.start()
  await t.agree(key, { perPurchaseCents: 2, perPeriodCents: 3, totalCents: 3 })
  const offers = []
  for (const site of [a, b]) {
    const { state, maximumCents, previewId } = await t.offer(key, site, 2)
    assert.deepEqual([state, maximumCents], ['ready', 2])
    offers.push({ site, previewId })
  }
  const replies = await Promise.all(offers.map(({ site, previewId }) => t.take(key, site, previewId)))
  assert.deepEqual(replies.map(({ state }) => state).sort(), ['accepted', 'waiting_approval'])
  assert.equal(replies.find(({ state }) => state === 'waiting_approval')?.reason, 'per_period')
  const { budget } = await t.budget(key)
  assert.deepEqual([budget?.period.reservedCents, budget?.total.reservedCents], [2, 2])
  assert.equal((await t.wallet())?.reserved, 2)
})

await test('a change of the budget reaches the orders of every customer', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { a, b } = t.fixture
  const both = async (key: Program) => [await t.bought(key, a), await t.bought(key, b)]

  await suite.test('a new budget keeps what the old one allowed', async () => {
    const key = await t.start()
    await t.agree(key)
    const orders = await both(key)
    await t.agree(key)
    for (const order of orders) assert.equal(await t.dispatch(order), 'completed')
  })
  for (const action of ['pause', 'end'] as const)
    await suite.test(`${action} stops them before the supplier is asked`, async () => {
      const key = await t.start()
      await t.agree(key)
      const orders = await both(key)
      await t.setBudget(key, action)
      await t.stopped(...orders)
    })
  await suite.test('a new budget that is paused stops them as well', async () => {
    const key = await t.start()
    await t.agree(key)
    const orders = await both(key)
    await t.agree(key)
    await t.setBudget(key, 'pause')
    await t.stopped(...orders)
  })
  await suite.test('a lower amount per purchase stops a dearer order', async () => {
    const key = await t.start('allCurrent')
    await t.agree(key)
    const { previewId, maximumCents } = await t.offer(key, b, 200)
    const { runs } = await t.take(key, b, previewId)
    const cheap = await t.bought(key, a)
    await t.lower(key, { perPurchaseCents: maximumCents - 1 })
    assert.equal(await t.dispatch(cheap), 'completed')
    await t.stopped(...runs.map((run) => ({ site: b, run })))
  })
})

await test('a schedule of one customer leaves less for the others', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { a, b } = t.fixture
  const plans = await t.start('allCurrent', 'mcp')
  await t.agree(plans)
  const { id, totalCents } = await t.schedule(plans, a)
  assert.ok(totalCents > 1)
  const call = (name: string, input: object) => t.server.call(plans, name, { site: b, ...input })
  const offer = async (phrase: string) =>
    t.data(PurchasePreview, await call('keyword_data_preview', { keywordIds: await t.add([phrase], b) }))
  // Accepted while there was room.
  const { previewId } = await offer('tulpen')
  const early = t.data(Purchase, await call('purchases_confirm', { previewId }))
  assert.equal(early.state, 'accepted', early.reason ?? undefined)
  await t.lower(plans, { totalCents })
  // The runs to come are set aside, so nothing new fits. What was allowed goes on.
  const { state, reason } = await offer('nelken')
  assert.deepEqual([state, reason], ['needs_approval', 'total'])
  assert.equal(await t.scheduleStop(id), null)
  assert.equal(await t.deliver(early.runs[0] ?? assert.fail(), figures, b), 'completed')
  await t.setBudget(plans, 'pause')
  assert.equal(await t.scheduleStop(id), 'budget')
})

await test('websites that leave the connection take their open orders along', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { a, b, customerB } = t.fixture
  for (const [name, leave] of Object.entries({
    'a customer is removed': (key: Program) => t.change(key, { removeCustomers: [customerB] }),
    'a website is removed': (key: Program) => t.change(key, { removeSites: [b] }),
  }))
    await suite.test(name, async () => {
      const key = await t.start()
      await t.agree(key)
      const stays = await t.bought(key, a)
      const leaves = await t.bought(key, b)
      await leave(key)
      assert.equal(await t.dispatch(stays), 'completed')
      await t.stopped(leaves)
    })
})

await test('a website that moves to another customer keeps the budget', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { b, org, owner, customerA } = t.fixture
  await t.admin.query("UPDATE app.customer SET name='Garten Nord' WHERE id=$1", [customerA])
  const move = async () => {
    const info = (await t.app.read(owner, (tx) => organizations.info(tx, org))) ?? assert.fail()
    const change = { action: 'assign', workspaceId: b, customerId: customerA } as const
    return t.app.write({ ...owner, expectedAccess: info.accessRevision }, (tx) =>
      organizations.change(tx, info, change, null, () => ({}), randomUUID()),
    )
  }
  const key = await t.start('allCurrent', 'mcp')
  const api = await t.start('allCurrent')
  for (const program of [key, api]) await t.agree(program)
  const { id } = await t.schedule(key, b)
  const order = await t.bought(api, b)
  // Money that is held keeps the website where it is.
  assert.deepEqual(await move(), { error: 'conflict' })
  assert.equal(await t.dispatch(order), 'completed')
  assert.equal(await t.scheduleStop(id), null)
  assert.ok(!('error' in (await move())))
  // The schedule was allowed for the old customer. New purchases go on in the same budget.
  assert.equal(await t.scheduleStop(id), 'connection')
  const spent = (await t.budget(api)).budget?.total.chargedCents ?? assert.fail()
  assert.ok(spent > 0)
  assert.equal(await t.dispatch(await t.bought(api, b)), 'completed')
  assert.equal((await t.budget(api)).budget?.total.chargedCents, spent * 2)
})

await test('a budget covers only the websites named at confirmation', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { a, b, org, owner } = t.fixture
  const create = async (domain: string) => {
    const id = WorkspaceId.parse(randomUUID())
    const customer = randomUUID()
    await t.admin.query('INSERT INTO app.customer(id,organization_id) VALUES($1,$2)', [customer, org])
    await t.admin.query(
      'INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,$4)',
      [id, org, customer, domain],
    )
    return id
  }
  const covered = async ({ connection }: Program) => {
    const { rows } = await t.admin.query<{ id: WorkspaceId }>(
      `SELECT s.workspace_id AS id FROM app.grant_site s JOIN app.access_grant g ON g.id=s.grant_id
       WHERE g.parent_id=$1`,
      [connection.id],
    )
    return rows.map(({ id }) => id)
  }
  const key = await t.start()
  await t.agree(key)
  const added = await create('neu.example')
  const ask = await t.buy(key, added)
  assert.deepEqual([ask.state, ask.reason], ['waiting_approval', 'not_included'])
  const coverage = async () =>
    (await agentConnections.listConnections(t.app, owner, org)).connections.find(
      (entry) => entry.id === key.connection.id,
    )?.budgetCoversAll
  assert.equal(await coverage(), false)
  assert.equal((await t.change(key, { removeSites: [added] })).budgetCoversAll, true)
  assert.equal((await t.change(key, { restoreSites: [added] })).budgetCoversAll, false)
  await t.change(key, { removeSites: [a] })
  await t.change(key, { restoreSites: [a] })
  assert.equal(await t.dispatch(await t.bought(key, a)), 'completed')
  await t.agree(key)
  assert.equal(await coverage(), true)
  assert.equal(await t.dispatch(await t.bought(key, added)), 'completed')

  // Also with a budget from a time without any website.
  const empty = await t.start()
  await t.change(empty, { removeSites: await covered(empty) })
  await t.agree(empty)
  assert.equal((await t.budget(empty)).budget?.state, 'active')
  const later = await t.buy(empty, await create('spaeter.example'))
  assert.deepEqual([later.state, later.reason], ['waiting_approval', 'not_included'])
  for (const site of [a, b])
    assert.equal((await t.send(empty, '/purchases', { previewId: randomUUID() }, site)).status, 404)
})

await test('a website that left the organization needs a new confirmation', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { a, b, org, owner, other, foreignOrg } = t.fixture
  const key = await t.start()
  await t.agree(key)
  const sites = async () => (await t.budget(key)).budget?.sites.map((site) => site.id)
  assert.deepEqual(new Set(await sites()), new Set([a, b]))
  await handovers(t).move([owner, org], [other, foreignOrg], b)
  assert.deepEqual(await sites(), [a])
  await closure(t, owner, org, { action: 'restore', kind: 'site', target: b })
  await t.change(key, { restoreSites: [b] })
  // The connection reaches it again, the budget was given to the website of before.
  const ask = await t.buy(key, b)
  assert.deepEqual([ask.state, ask.reason], ['waiting_approval', 'not_included'])
  assert.deepEqual(await sites(), [a])
  assert.equal(await t.dispatch(await t.bought(key, a)), 'completed')
  // Nobody adds a website to a confirmed budget.
  for (const sites of ['array_append(sites,$2::uuid)', 'ARRAY[$2::uuid]'])
    await assert.rejects(
      t.admin.query(`UPDATE app.grant_mandate SET sites=${sites} WHERE grant_id=$1`, [
        key.connection.id,
        b,
      ]),
      { code: '42501' },
    )
  await t.agree(key)
  assert.equal(await t.dispatch(await t.bought(key, b)), 'completed')
})

await test('a budget only counts for the websites the owner saw', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { a, b, org, owner, customerA } = t.fixture
  const { payer } = await connectionBudgets.purchasePayer(t.app, owner, org)
  const key = await t.start()
  const confirm = (sites: string[]) =>
    connectionBudgets.confirmBudget(t.app, owner, org, key.connection.id, budgetOf(payer, sites))
  // A website joins between reading the page and the click.
  const added = randomUUID()
  await t.admin.query(
    'INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,$4)',
    [added, org, customerA, 'gerade-neu.example'],
  )
  for (const sites of [[a, b], [a], [], [a, b, added, randomUUID()]])
    await assert.rejects(confirm(sites), { code: 'conflict' })
  assert.equal((await t.budget(key)).budget, null)
  const { budget } = await confirm([added, b, a])
  assert.deepEqual(new Set(budget?.sites.map(({ id }) => id)), new Set([a, b, added]))
  // The same on the page that connects a program. Nothing is connected then.
  const make = (sites: string[]) =>
    agentConnections.createConnection(t.app, owner, org, t.server.origin, {
      ...{ kind: 'api', label: 'Neu', rights: presetRights('buy'), lifetimeDays: null },
      ...{ requestId: randomUUID(), selection: 'allIncludingFuture', budget: budgetOf(payer, sites) },
    })
  await assert.rejects(make([a, b]), { code: 'conflict' })
  const { connections } = await agentConnections.listConnections(t.app, owner, org)
  assert.deepEqual(
    connections.map(({ id }) => id),
    [key.connection.id],
  )
  assert.equal((await make([a, b, added])).connection.budgetCoversAll, true)
})

await test('changing the selection never starts the limits anew', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { a, b, customerB } = t.fixture
  const key = await t.start()
  await t.agree(key, { perPurchaseCents: 2, perPeriodCents: 3, totalCents: 3 })
  assert.equal(await t.dispatch(await t.bought(key, a)), 'completed')
  const spent = (await t.budget(key)).budget?.total.chargedCents ?? assert.fail()
  assert.ok(spent > 1)
  const changes: Parameters<typeof t.change>[1][] = [
    { selection: 'selected', sites: [b] },
    { selection: 'allCurrent' },
    { selection: 'selected', customers: [customerB] },
    { removeCustomers: [customerB] },
    { restoreCustomers: [customerB] },
    { selection: 'allIncludingFuture' },
  ]
  for (const change of changes) {
    await t.change(key, change)
    const { budget } = await t.budget(key)
    assert.equal(budget?.total.chargedCents, spent)
  }
  const ask = await t.buy(key, b, 2)
  assert.deepEqual([ask.state, ask.reason], ['waiting_approval', 'per_period'])
})

await test('questions to people count for the whole connection', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { a, b } = t.fixture
  const key = await t.start()
  for (let i = 0; i < 20; i++) assert.equal((await t.buy(key, i % 2 ? a : b)).state, 'waiting_approval')
  for (const site of [a, b]) {
    const { previewId } = await t.offer(key, site)
    const { status, body } = await t.send(key, '/purchases', { previewId }, site)
    assert.deepEqual([status, body.error], [409, 'limit_reached'])
  }
})

await test('only owners see what a shared budget has left', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await shop(resources)
  const { a, b, owner, editor } = t.fixture
  const key = await t.start()
  await t.agree(key, { perPurchaseCents: 2 })
  await t.bought(key, b)
  const asked = await t.buy(key, a, 200)
  assert.equal(asked.reason, 'per_purchase')
  const number = asked.approval?.number ?? assert.fail()
  const seen = async (person: typeof owner) => {
    const { shown, connection } = await t.people.approval(person, a, number)
    assert.equal(connection.id, key.connection.id)
    return shown.budget?.totalLeftCents
  }
  assert.equal(await seen(editor), undefined)
  assert.equal(await seen(owner), 5998)
})
