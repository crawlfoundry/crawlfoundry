// Local checks through Connect when a request may never have arrived. Asking is always
// allowed, sending only while the purchase still is.
//
// Without area_resend.sql and the check before each sending, every case that expects no
// request at the supplier fails with one request too many. The others pass either way.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AreaGridConfig } from '@crawlfoundry/contracts/documents'
import { guidedSetup, areaScheduleService } from '@crawlfoundry/core'
import { keywordSource } from '@crawlfoundry/core/dataforseo'
import { processAreaSchedule } from '@crawlfoundry/core/worker'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'
import { clockOf, noon, tomorrow } from '../area-clock.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { value } from './connect-link-fixture.ts'
import { garbled, linkedInstallation, monthlyBill, straight } from './connect-linked-fixture.ts'

// Nine points on two devices: two batches in one order and two measurements.
const pair = AreaGridConfig.parse({
  location: 'Berlin Mitte',
  market: 'DE',
  language: 'de',
  engine: 'google',
  center: { lat: 52.51, lon: 13.4 },
  radiusM: 2000,
  grid: 'ring9',
  keywords: ['garden'],
  devices: ['mobile', 'desktop'],
  depth: 10,
})
const single = AreaGridConfig.parse({ ...pair, devices: ['mobile'] })

// Accepts every search and finishes it at once.
function areaSupplier() {
  const rows = new Map<string, Record<string, unknown>>()
  const state = { posts: 0 }
  const envelope = (tasks: unknown[]) => {
    const cost = Number((tasks.length * 0.0006).toFixed(4))
    return JSON.stringify({ tasks, tasks_count: tasks.length, tasks_error: 0, status_code: 20000, cost })
  }
  const send = (request: ProviderRequest) => {
    if (request.url.endsWith('user_data')) return priceReply(1000)
    if (request.url.endsWith('task_post')) {
      state.posts++
      const payload = JSON.parse(request.body ?? '[]') as Record<string, unknown>[]
      const tasks = payload.map((row) => {
        const id = randomUUID()
        const data = { ...row, api: 'serp', function: 'task_post', se: 'google', se_type: 'organic' }
        rows.set(id, data)
        return { id, status_code: 20100, cost: 0.0006, data, result_count: 0, result: null }
      })
      return envelope(tasks)
    }
    const id = request.url.split('/').at(-1) ?? ''
    const row = rows.get(id)
    assert.ok(row)
    const items = Array.from({ length: 10 }, (_, i) => ({
      type: 'organic',
      rank_group: i + 1,
      page: 1,
      url: 'https://garten.example/' + String(i),
    }))
    const result = {
      type: 'organic',
      keyword: row.keyword,
      language_code: 'de',
      pages_count: 1,
      items,
      items_count: items.length,
      datetime: new Date().toISOString().slice(0, 19).replace('T', ' ') + ' +00:00',
    }
    const data = { ...row, function: 'task_get' }
    return envelope([{ id, status_code: 20000, cost: 0.0006, data, result_count: 1, result: [result] }])
  }
  return { state, send: async (request: ProviderRequest) => Promise.resolve(send(request)) }
}

async function linked(stack: AsyncDisposableStack) {
  const supplier = areaSupplier()
  const link = await linkedInstallation(stack, ['keywordMetrics', 'organic', 'area'], supplier.send)
  const { own, cloud, team, worker, profile, wire, upkeep, sale, wallet, held } = link
  const { a, owner: operator } = own.fixture
  const sources = await guidedSetup(own.app, link.hub, link.service).sources(operator)
  assert.equal(sources.available, true)
  assert.equal(sources.connected, true)
  assert.deepEqual(sources.offers, {
    seo: true,
    answers: false,
    texts: false,
    agents: false,
    mail: false,
  })
  assert.deepEqual(sources.offersModels, [])
  assert.equal(sources.uses.seo, 'connect')
  assert.equal(sources.uses.answers, 'missing')
  assert.equal(sources.uses.texts, 'missing')
  assert.equal(sources.uses.mail, 'missing')
  assert.equal(await value<boolean>(own.admin, 'billing.connect_texts_released()'), true)
  assert.equal(await value<boolean>(own.admin, 'billing.connect_agents_released()'), true)
  assert.equal(sources.uses.agents, 'missing')
  const source = keywordSource(profile)
  assert.ok(source)

  const areas = areaScheduleService(own.app, () => source.rates)
  const setClock = await clockOf(own.admin)
  async function start(selection: AreaGridConfig) {
    const request = {
      config: selection,
      cadence: 'daily' as const,
      maximumRuns: 2,
      capPerRunCents: null,
      capTotalCents: null,
    }
    const firstAt = tomorrow + 9 * 3600000
    const { item } = await areas.change(operator, a, { action: 'save', firstAt, ...request })
    assert.ok(item)
    const quote = await areas.preview(operator, a, { ...request, firstAt })
    assert.ok(quote.offerId)
    const active = await areas.change(operator, a, {
      action: 'activate',
      id: item.id,
      version: item.version,
      offerId: quote.offerId,
      confirmed: true,
      maximumRuns: 2,
      priceVersion: quote.priceVersion!,
      maximumCents: quote.maximumCents!,
      totalCents: quote.totalCents!,
      externalUsd: quote.externalUsd,
      totalExternalUsd: quote.totalExternalUsd,
      firstAt,
    })
    assert.equal(active.item?.state, 'active')
    return item.id
  }
  async function pause(schedule: string) {
    const item = (await areas.list(operator, a, 1)).items.find((row) => row.id === schedule)
    assert.ok(item)
    await areas.change(operator, a, { action: 'pause', id: item.id, version: item.version })
  }
  // One pass per tick. A waiting run is due again at once, as after its pause.
  async function tick(count = 1) {
    for (let i = 0; i < count; i++) {
      await own.admin.query("UPDATE jobs.area_run SET next_check=0 WHERE state='running'")
      await processAreaSchedule(worker, () => Promise.resolve(source), new AbortController().signal)
    }
  }
  const run = async (schedule: string) =>
    (
      await own.admin.query<{
        id: string
        state: string
        cost: number | null
        documents: number
        usd: string
      }>(
        `SELECT id,state,cost_cents AS cost,cardinality(documents) AS documents,trim_scale(usd)::text AS usd
         FROM jobs.area_run WHERE schedule_id=$1`,
        [schedule],
      )
    ).rows[0]!
  // Stands in for a part the relay finished badly before.
  const part = async (runId: string, state: 'failed' | 'lost', usd: string | null) =>
    cloud.admin.query(
      `INSERT INTO billing.connect_part(sale_id,n,request_hash,path,tags,maximum_usd,state,cost_usd,sent_at,closed_at)
       VALUES($1,1,$2,'serp/google/organic/task_post',ARRAY[]::text[],0.0054,$3,$4,1,1)`,
      [(await sale(runId)).id, 'a'.repeat(64), state, usd],
    )
  // The run is recorded as sent, but Crawl Foundry never hears of its batch: the worker
  // reads an unusable reply while it asks, so nothing leaves.
  async function interrupted(selection: AreaGridConfig, passes = 0) {
    const schedule = await start(selection)
    await tick(passes)
    const posts = supplier.state.posts
    wire.line = (action, forward) => (action === 'fetch' ? garbled() : forward())
    await tick()
    wire.line = straight
    assert.equal(supplier.state.posts, posts, 'nothing left yet')
    const open = await run(schedule)
    assert.equal(open.state, 'running')
    assert.equal(
      await value<number>(
        own.admin,
        'count(*)::int FROM jobs.area_batch WHERE run_id=$1 AND tickets IS NULL',
        [open.id],
      ),
      1,
      'the batch counts as sent',
    )
    return { schedule, id: open.id }
  }
  return {
    own,
    team,
    supplier: supplier.state,
    wire,
    upkeep,
    setClock,
    interrupted,
    start,
    pause,
    tick,
    run,
    sale,
    part,
    wallet,
    held,
  }
}

await test('ending a link keeps pairing available without advertising old or unapproved products', async () => {
  await using stack = new AsyncDisposableStack()
  const products = ['keywordMetrics', 'organic', 'area']
  const link = await linkedInstallation(stack, products, areaSupplier().send)
  await link.end()
  const setup = guidedSetup(link.own.app, link.hub, link.service)
  const sources = await setup.sources(link.own.fixture.owner)
  assert.equal(sources.connected, false)
  assert.equal(sources.available, true)
  assert.equal(sources.offers.answers, false)
  assert.equal(sources.offers.seo, false)
  assert.equal(sources.offers.texts, false)
  assert.equal(sources.offers.agents, false)
  assert.equal(sources.uses.texts, 'missing')
  assert.equal(sources.uses.agents, 'missing')
  assert.deepEqual(sources.offersSuppliers, [])
  assert.equal(sources.uses.seo, 'missing')
  assert.equal(sources.uses.answers, 'missing')
})

await test('a local check through Connect whose request may not have arrived', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await linked(stack)

  await suite.test('it goes out once while the purchase is still allowed', async () => {
    const before = t.supplier.posts
    const { schedule } = await t.interrupted(single)
    await t.tick(2)
    assert.equal(t.supplier.posts, before + 1)
    const done = await t.run(schedule)
    assert.deepEqual([done.state, done.documents, done.usd], ['ready', 1, '0.0054'])
    await t.upkeep()
    assert.equal((await t.sale(done.id)).state, 'completed')
  })

  const modules = (disabled: string[]) =>
    t.own.admin.query('UPDATE app.organization SET disabled_modules=$2 WHERE id=$1', [t.team, disabled])
  const cases = [
    ['a pause', (id: string) => t.pause(id), 'paused', () => Promise.resolve()],
    ['a module switched off', () => modules(['keywords']), 'active', () => modules([])],
    ['the next day', () => t.setClock(tomorrow + 86400000 + 300000), 'active', () => t.setClock(noon)],
  ] as const
  for (const [name, stop, plan, undo] of cases)
    await suite.test(`after ${name} nothing is sent and the run ends for free`, async () => {
      const [posts, wallet, held] = [t.supplier.posts, await t.wallet(), await t.held()]
      const { schedule, id } = await t.interrupted(single)
      assert.ok((await t.wallet()).reserved > wallet.reserved)
      await stop(schedule)
      // Undone at once, so that a failure here does not stop the cases below.
      await t.tick().finally(undo)
      assert.equal(t.supplier.posts, posts, 'nothing is bought anymore')
      const { state, cost, documents, usd } = await t.run(schedule)
      assert.deepEqual([state, cost, documents, usd], ['failed', 0, 1, '0'])
      const sale = await t.sale(id)
      assert.deepEqual([sale.state, sale.charged], ['failed', 0])
      assert.deepEqual(await t.wallet(), wallet, 'the reserved money is free again')
      assert.equal(await t.held(), held)
      assert.equal(
        await value(t.own.admin, 'state FROM jobs.area_schedule WHERE id=$1', [schedule]),
        plan,
      )
      await t.upkeep()
      assert.deepEqual(
        await value(
          t.own.admin,
          'jsonb_build_array(state,charged) FROM billing.connect_order WHERE id=$1',
          [id],
        ),
        ['failed', 0],
      )
    })

  await suite.test('a pause between asking and sending still stops the request', async () => {
    const posts = t.supplier.posts
    const { schedule } = await t.interrupted(single)
    let paused = false
    t.wire.line = async (action, forward) => {
      const reply = await forward()
      if (action === 'fetch' && !paused) {
        paused = true
        await t.pause(schedule)
      }
      return reply
    }
    await t.tick()
    t.wire.line = straight
    assert.ok(paused)
    assert.equal(t.supplier.posts, posts)
    assert.equal((await t.run(schedule)).state, 'failed')
  })

  await suite.test('a pause during a broken connection stops the repetition', async () => {
    const posts = t.supplier.posts
    const { schedule } = await t.interrupted(single)
    let tries = 0
    t.wire.line = async (action, forward) => {
      if (action !== 'send' || tries++) return forward()
      await t.pause(schedule)
      return new Response(null, { status: 502 })
    }
    await t.tick()
    t.wire.line = straight
    assert.equal(t.supplier.posts, posts, 'the second try would have bought it')
    assert.equal(tries, 1)
    await t.tick()
    assert.equal(t.supplier.posts, posts)
    assert.deepEqual([(await t.run(schedule)).state, (await t.run(schedule)).cost], ['failed', 0])
  })

  await suite.test('an answer that exists arrives after a pause', async () => {
    const posts = t.supplier.posts
    const schedule = await t.start(single)
    // Carried out, but the worker cannot read the reply.
    t.wire.line = async (action, forward) => {
      const reply = await forward()
      return action === 'send' ? garbled() : reply
    }
    await t.tick()
    t.wire.line = straight
    assert.equal(t.supplier.posts, posts + 1)
    await t.pause(schedule)
    await t.tick(2)
    assert.equal(t.supplier.posts, posts + 1)
    const done = await t.run(schedule)
    assert.deepEqual([done.state, done.documents, done.usd], ['ready', 1, '0.0054'])
  })

  await suite.test('without a connection a paused run stays open instead of free', async () => {
    const posts = t.supplier.posts
    const { schedule, id } = await t.interrupted(single)
    await t.pause(schedule)
    t.wire.line = garbled
    await t.tick()
    t.wire.line = straight
    assert.deepEqual([(await t.run(schedule)).state, (await t.sale(id)).state], ['running', 'sent'])
    await t.tick()
    assert.equal(t.supplier.posts, posts)
    assert.equal((await t.run(schedule)).state, 'failed')
  })

  await suite.test('only a free failure is sent again', async () => {
    const posts = t.supplier.posts
    const charged = await t.interrupted(single)
    await t.part(charged.id, 'failed', '0.0006')
    await t.tick()
    assert.equal(t.supplier.posts, posts, 'the supplier charged Crawl Foundry for it')
    const ended = await t.run(charged.schedule)
    assert.deepEqual([ended.state, ended.cost], ['failed', 0])

    const free = await t.interrupted(single)
    await t.part(free.id, 'failed', '0')
    await t.tick(2)
    assert.equal(t.supplier.posts, posts + 1)
    assert.equal((await t.run(free.schedule)).state, 'ready')
  })

  await suite.test('what earlier batches delivered stays and is charged', async () => {
    const posts = t.supplier.posts
    // The first pass buys the first device, the next one loses the second.
    const { schedule, id } = await t.interrupted(pair, 1)
    assert.equal(t.supplier.posts, posts + 1)
    const { balance } = await t.wallet()
    await t.pause(schedule)
    // The order stays open until the first device is stored.
    await t.tick()
    assert.deepEqual([(await t.run(schedule)).state, (await t.sale(id)).state], ['running', 'sent'])
    await t.tick()
    assert.equal(t.supplier.posts, posts + 1)
    const done = await t.run(schedule)
    assert.deepEqual([done.state, done.documents, done.usd], ['partial', 2, '0.0054'])
    const sale = await t.sale(id)
    assert.equal(sale.state, 'completed')
    assert.equal(sale.charged, done.cost, 'both books show the same amount')
    assert.equal((await t.wallet()).balance, balance - sale.charged!)
  })

  await suite.test('five batches go out one by one before the first is read', async () => {
    const posts = t.supplier.posts
    const keywords = ['one', 'two', 'three', 'four', 'five']
    const schedule = await t.start(AreaGridConfig.parse({ ...single, keywords }))
    for (let sent = 1; sent <= 5; sent++) {
      await t.tick()
      const open = await t.run(schedule)
      assert.deepEqual([t.supplier.posts - posts, open.documents], [sent, 0])
      assert.equal((await t.sale(open.id)).state, 'sent')
    }
    await t.tick(5)
    const done = await t.run(schedule)
    assert.deepEqual([done.state, done.documents, done.usd], ['ready', 5, '0.027'])
    assert.equal(t.supplier.posts, posts + 5)
  })

  await suite.test('each paid run is once in the bill of the month', async () => {
    await t.upkeep()
    const { lines, cents, orders } = await monthlyBill(t.own)
    assert.ok(orders > 3)
    assert.deepEqual(new Set(lines.map((l) => [l.service, l.basis].join())), new Set(['area,platform']))
    assert.deepEqual(
      [lines.reduce((sum, { count }) => sum + count, 0), cents],
      [orders, 10000 - (await t.wallet()).balance],
    )
  })

  // Last, because its run stays open and would take the passes of a later case.
  await suite.test('a lost request is never sent again', async () => {
    const posts = t.supplier.posts
    const { schedule, id } = await t.interrupted(single)
    await t.part(id, 'lost', null)
    await t.tick()
    await t.pause(schedule)
    await t.tick()
    assert.equal(t.supplier.posts, posts, 'it may have been paid')
    assert.deepEqual([(await t.run(schedule)).state, (await t.sale(id)).state], ['running', 'sent'])
  })
})
