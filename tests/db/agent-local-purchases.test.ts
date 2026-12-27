// Programs measure local rankings and find businesses, from a simulated supplier.
// Nothing leaves the computer.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { Purchases } from '@crawlfoundry/contracts/agent/sites'
import type { Program, Reply } from '../agent.ts'
import { purchaseCases } from '../purchase-cases.ts'
import { buying, shareable, type Buying } from '../purchases.ts'
import { rateScope } from '../../packages/core/src/keyword-quote.ts'
import { at, day, hosted, minute, morning, selfhost } from './area-run-fixture.ts'
import { businessSearch, followed } from './maps-run-fixture.ts'
import { past } from './spending-fixture.ts'

const refused = ({ status, body }: Reply) => [status, body.error]
const issues = ({ body }: Reply) =>
  (body.fields as { path: string; issue: string }[] | undefined)?.map(({ path, issue }) => [path, issue])
const paths = {
  local_grid: '/local/measurements/preview',
  local_search: '/local/business-searches/preview',
}

// A Cloud that sells both kinds of local checks to programs.
async function shopOf(resources: AsyncDisposableStack) {
  const cloud = await hosted(resources, {
    uses: ['app', 'wallet', 'report', 'export', 'reuse', 'api', 'mcp'],
    products: ['area', 'areaMaps'],
  })
  const { app, worker, cash: admin, fixture, origin, tariff: cloudCard } = cloud
  cloud.supplier.ready = true
  const t = await buying(resources, {
    ...{ app, worker, admin, fixture, options: { origin, cloudCard } },
    source: () => assert.fail('No keyword order here'),
  })
  const work = (passes = 4) => at(morning, cloud.setClock, () => cloud.tick(passes))
  // Runs start on the simulated day, so only there somebody reads them.
  const later = (step: () => Promise<unknown>) => at(morning + minute, cloud.setClock, step)
  return { ...t, supplier: cloud.supplier, work, later }
}
const spot = (n: number) => ({ lat: 53.55 + n / 100, lon: 9.99 })
// The program itself started a single measurement, no schedule did. The report of expenses follows
// the clock of the computer, so the simulated day first becomes a past one.
async function expense({ server, admin }: Buying, program: Program, id: string) {
  await past(admin, async () => {
    await admin.query('UPDATE jobs.area_run SET slot_at=slot_at-$1,accepted_at=accepted_at-$1', [
      2 * day,
    ])
    await admin.query('UPDATE jobs.area_batch SET sent_at=sent_at-$1', [2 * day])
    await admin.query(`UPDATE billing.ledger_event SET at=at-$1 WHERE source='area'`, [2 * day])
  })
  const { body, text } = await server.call(program, 'team_spending', { view: 'purchases' })
  const { items } = body.data as { items: Record<string, unknown>[] }
  const item = items.find((row) => row.id === id) ?? assert.fail(text)
  assert.partialDeepStrictEqual(item, {
    ...{ tool: 'area', by: { kind: 'connection', name: program.connection.label } },
  })
  return item
}

await test('a program measures a place it names', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await shopOf(resources)
  const { a, owner } = t.fixture
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const place = { location: 'Hamburg', keywords: ['garden', 'roses'], center: spot(0) }
  const ask = (input: object, who = program) =>
    t.server.call(who, 'local_preview', { action: 'grid', ...input })
  const price = async (input: object, who?: Program) => t.data(PurchasePreview, await ask(input, who))
  let run = ''

  await suite.test('the preview names every point and saves nothing', async () => {
    const offer = await price(place)
    assert.partialDeepStrictEqual(offer, {
      ...{ kind: 'local.grid', state: 'ready', payer: 'wallet', currency: 'EUR', supplierUsd: null },
      ...{ reused: { count: 0, oldestAt: null }, running: [], availableCents: 1000 },
      items: [{ item: 'grid_point', quantity: 50, cents: offer.maximumCents }],
    })
    assert.ok(offer.maximumCents > 0)
    const { rowCount } = await t.admin.query('SELECT FROM jobs.area_schedule')
    assert.equal(rowCount, 0)
  })
  await suite.test('a limit takes fewer points first, then fewer keywords', async () => {
    const full = (await price(place)).maximumCents
    const most = async (maxCents: number, input: object = place) => {
      const { fitted, maximumCents, items, state } = await price({ ...input, maxCents })
      assert.ok(state !== 'ready' || maximumCents <= maxCents)
      return [fitted?.count, fitted?.grid, items[0]?.quantity, state]
    }
    assert.deepEqual(await most(full), [2, '5x5', 50, 'ready'])
    assert.deepEqual(await most(full - 1), [2, '3x3', 18, 'ready'])
    const small = (await price({ ...place, grid: '3x3' })).maximumCents
    assert.deepEqual(await most(small - 1), [1, '3x3', 9, 'ready'])
    // A named grid stays.
    assert.deepEqual(await most(full - 1, { ...place, grid: '5x5' }), [1, '5x5', 25, 'ready'])
    // What does not fit at all cannot be confirmed.
    const { fitted, state, previewId } = await price({ ...place, grid: '15x15', maxCents: 1 })
    assert.deepEqual([fitted?.count, state, previewId], [0, 'limit_reached', null])
    const { rowCount } = await t.admin.query('SELECT FROM jobs.area_schedule')
    assert.equal(rowCount, 0)
  })
  await suite.test('a wrong choice names its field', async () => {
    assert.deepEqual(issues(await ask({ center: spot(0), location: 'Hamburg' })), [
      ['keywords', 'required'],
    ])
    const stranger = { gridId: '5b0f7a52-6c1d-4f7e-9a53-0d1c2b3a4f5e' }
    assert.deepEqual(refused(await ask(stranger)), [404, 'not_found'])
    assert.deepEqual(issues(await ask({ ...stranger, center: spot(0) })), [
      ['center', 'unrecognized_keys'],
    ])
  })
  await suite.test('confirmed twice it is measured and paid once', async () => {
    const offer = await price(place)
    const bought = await t.confirm(program, offer.previewId)
    assert.partialDeepStrictEqual(bought, { state: 'accepted', chargedCents: null })
    // Bought is on its way: it is a run before the worker starts it.
    const [waiting = ''] = bought.runs
    const { body } = await t.server.call(program, 'runs_get', { runId: waiting })
    assert.partialDeepStrictEqual(body.data, {
      ...{ state: 'queued', maximumCents: offer.maximumCents, cancellable: true },
      startedBy: program.connection.label,
    })
    assert.deepEqual(await t.confirm(program, offer.previewId), bought)
    // It counts at once, before the run starts and reserves the money.
    assert.equal(bought.budget?.totalLeftCents, 6000 - offer.maximumCents)
    assert.equal(bought.budget.periodLeftCents, 2000 - offer.maximumCents)
    // It is on its way, so nobody can buy it again.
    assert.partialDeepStrictEqual(await price(place), { state: 'nothing_to_buy', previewId: null })
    await t.work()
    const sent = t.supplier.posts
    assert.ok(sent > 0)
    const done = await t.confirm(program, offer.previewId)
    await t.work()
    assert.equal(t.supplier.posts, sent)
    assert.deepEqual(done.runs, [waiting])
    run = waiting
    assert.ok(done.chargedCents !== null && done.chargedCents <= offer.maximumCents)
    assert.deepEqual(await t.wallet(), { balance: 1000 - done.chargedCents, reserved: 0 })
    assert.equal(done.budget?.totalLeftCents, 6000 - done.chargedCents)
  })
  await suite.test('the program reads it, and what is known is free', () =>
    t.later(async () => {
      const latest = await t.server.call(program, 'local_get', {})
      assert.match(latest.text, /Hamburg/)
      const news = await t.server.call(program, 'updates_list', {})
      assert.ok(news.text.includes(run), news.text)
      const more = await price({ ...place, keywords: ['garden', 'roses', 'tulips'] })
      assert.deepEqual([more.reused.count, more.items[0]?.quantity], [2, 25])
      const held = await t.server.call(program, 'project_context', {
        ...{ view: 'purchases', areas: ['local'] },
      })
      const { items } = Purchases.parse(held.body.data)
      assert.partialDeepStrictEqual(items, [
        { area: 'local', kind: 'local_grid', count: 2, current: 2, state: 'current' },
      ])
      const oldest = Date.parse(more.reused.oldestAt ?? '')
      assert.equal(Date.parse(items[0]?.freshUntil ?? ''), oldest + day)
    }),
  )
  await suite.test('only somebody who manages the website allows it', async () => {
    const poor = await t.server.connect('mcp')
    const offer = await price({ ...place, center: spot(9) }, poor)
    const { approval } = await t.confirm(poor, offer.previewId)
    const number = approval?.number ?? assert.fail()
    await assert.rejects(t.people.price(t.fixture.editor, a, number), { code: 'forbidden' })
    assert.equal((await t.people.price(owner, a, number)).preview.maximumCents, offer.maximumCents)
  })
  await suite.test('what waits can be stopped, and what cannot start says why', async () => {
    const totals = async () => (await t.budget(program)).budget
    const sent = t.supplier.posts
    const before = await totals()
    const buy = async (n: number) => {
      const offer = await price({ ...place, center: spot(n) })
      const { runs } = await t.confirm(program, offer.previewId)
      return { offer, run: runs[0] ?? assert.fail() }
    }
    const stopped = await buy(20)
    assert.notDeepEqual(await totals(), before)
    const cancel = () => t.server.call(program, 'runs_cancel', { runId: stopped.run })
    for (const { body } of [await cancel(), await cancel()])
      assert.partialDeepStrictEqual(body.data, { state: 'cancelled', chargedCents: 0 })
    assert.deepEqual(await totals(), before)
    const end = await t.confirm(program, stopped.offer.previewId)
    assert.partialDeepStrictEqual(end, {
      ...{ state: 'incomplete', reason: 'cancelled', chargedCents: 0, afterSeconds: null },
    })

    // The worker finds the balance gone.
    const denied = await buy(21)
    const { rows } = await t.admin.query('SELECT balance FROM billing.wallet WHERE organization_id=$1', [
      t.fixture.org,
    ])
    const empty = 'UPDATE billing.wallet SET balance=$2 WHERE organization_id=$1'
    await t.admin.query(empty, [t.fixture.org, 0])
    await t.work()
    await t.admin.query(empty, [t.fixture.org, (rows[0] as { balance: number }).balance])
    const { body } = await t.server.call(program, 'runs_get', { runId: denied.run })
    assert.partialDeepStrictEqual(body.data, { state: 'failed', reason: 'budget', chargedCents: 0 })
    const failed = await t.confirm(program, denied.offer.previewId)
    assert.deepEqual([failed.state, failed.reason], ['incomplete', 'budget'])
    assert.deepEqual(await totals(), before)
    assert.equal(t.supplier.posts, sent)
  })
  await suite.test('a business is measured on Google Maps', async () => {
    const { id, position } = await followed(t.app, owner, a)
    const asked = { businessId: id, keywords: ['garden'], grid: 'ring9' }
    assert.deepEqual(issues(await ask(asked)), [['center', 'required']])
    const offer = await price({ ...asked, center: position })
    assert.partialDeepStrictEqual(offer, { state: 'ready', items: [{ quantity: 9 }] })
    await t.confirm(program, offer.previewId)
    const before = t.supplier.posts
    await t.work()
    assert.equal(t.supplier.posts, before + 1)
    assert.equal((await t.confirm(program, offer.previewId)).runs.length, 1)
  })
  await suite.test('an answer that got lost is not bought again', async () => {
    t.supplier.lost = true
    const offer = await price({ ...place, keywords: ['garden'], grid: 'ring9', center: spot(5) })
    await t.confirm(program, offer.previewId)
    await t.work(1)
    const sent = t.supplier.posts
    await t.work(3)
    assert.equal(t.supplier.posts, sent)
    // The supplier lists what it accepted.
    Object.assign(t.supplier, { lost: false, receipts: true })
    await t.work()
    assert.equal(t.supplier.posts, sent)
    assert.ok((await t.confirm(program, offer.previewId)).chargedCents)
  })
  await suite.test('the list of expenses names who started it', async () => {
    await expense(t, program, run)
  })
})

await test('a program looks a business up', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await shopOf(resources)
  const town = await businessSearch(t.admin)
  const program = await t.server.connect('api')
  await t.agree(program)
  const wish = { phrase: 'garden', place: town.place.code }
  const price = async (input: object = wish) =>
    t.data(PurchasePreview, await t.ask(program, paths.local_search, 'local_preview', input))
  await suite.test('one search finds listings and saves none', async () => {
    const offer = await price()
    assert.partialDeepStrictEqual(offer, {
      ...{ kind: 'local.search', state: 'ready', payer: 'wallet' },
      items: [{ item: 'business_search', quantity: 1, cents: offer.maximumCents }],
    })
    const bought = await t.confirm(program, offer.previewId)
    assert.deepEqual(await t.confirm(program, offer.previewId), bought)
    assert.equal((await price()).state, 'nothing_to_buy')
    await t.work()
    assert.equal(t.supplier.posts, 1)
    const [run = ''] = (await t.confirm(program, offer.previewId)).runs
    const site = `/api/v1/sites/${t.fixture.a}`
    const list = await t.server.rest(program, 'GET', `${site}/local/business-searches`)
    assert.match(list.text, /garden/)
    const { items } = list.body.data as { items: { id: string }[] }
    const path = `${site}/local/business-searches/${items[0]?.id ?? ''}`
    assert.match((await t.server.rest(program, 'GET', path)).text, /Example 1/)
    assert.ok(run)
    const { rowCount } = await t.admin.query('SELECT FROM data.local_business')
    assert.equal(rowCount, 0)
  })
  await suite.test('an unknown town is named', async () => {
    const reply = await t.ask(program, paths.local_search, 'local_preview', { ...wish, place: 77 })
    assert.deepEqual(refused(reply), [404, 'not_found'])
  })
})

for (const kind of ['grid', 'search'] as const)
  await test(`every case of a local ${kind}`, async (suite) => {
    await using resources = new AsyncDisposableStack()
    const t = await shopOf(resources)
    const { place } = await businessSearch(t.admin)
    let n = 0
    const wishes = {
      grid: () => ({
        ...{ location: 'Hamburg', keywords: ['garden'], center: spot(++n), grid: 'ring9' },
      }),
      search: () => ({ phrase: 'garden ' + String(++n), place: place.code }),
    }
    await purchaseCases(suite, t, {
      ...{ path: paths[`local_${kind}`], tool: 'local_preview', action: kind },
      wish: () => Promise.resolve(wishes[kind]()),
      work: () => t.work(),
      sent: () => t.supplier.posts,
    })
  })

await test('an account of its own shares what it paid for, and nothing it bought before', async () => {
  await using resources = new AsyncDisposableStack()
  const own = await selfhost(resources)
  const { app, worker, admin, fixture, a, source } = own
  // The server has its own copy, so a test can change the price.
  const rates = { ...source.rates }
  own.supplier.ready = true
  await shareable(admin, own.epoch, 'selfhost', rateScope(source.rates), ['area'])
  const t = await buying(resources, {
    ...{ app, worker, admin, fixture },
    options: { providers: { keywordRates: rates } },
    source: () => assert.fail('No keyword order here'),
  })
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const place = { location: 'Hamburg', keywords: ['garden'], center: spot(0), grid: 'ring9' }
  const price = async () =>
    t.data(PurchasePreview, await t.server.call(program, 'local_preview', { action: 'grid', ...place }))
  const first = await price()
  assert.partialDeepStrictEqual(first, { state: 'ready', payer: 'supplier', supplierUsd: '0.0108' })
  // The price changes between the preview and the confirmation.
  rates.priceVersion++
  const late = await t.server.call(program, 'purchases_confirm', { previewId: first.previewId })
  assert.deepEqual(refused(late), [409, 'conflict'])
  Object.assign(rates, source.rates)
  const next = await price()
  await t.confirm(program, next.previewId)
  await at(morning, own.setClock, () => own.tick(4))
  // The measurement was made on the simulated day.
  const ask = async (tool: string, args: object) => {
    let answer: Reply | undefined
    await at(morning + minute, own.setClock, async () => {
      answer = await t.server.call(program, tool, args)
    })
    return answer ?? assert.fail()
  }
  const read = () => ask('local_get', {})
  assert.match((await read()).text, /Hamburg/)
  assert.equal((await read()).status, 200)
  // Its run names the invoice of the supplier. The program started it, not a schedule.
  type Rows = { items: { id: string }[] }
  const [run] = ((await ask('runs_get', { view: 'list', kinds: ['area'] })).body.data as Rows).items
  const { body: detail } = await ask('runs_get', { view: 'one', runId: run?.id })
  assert.partialDeepStrictEqual(detail.data, {
    origin: 'manual',
    supplierUsd: { maximum: '0.0108', actual: '0.0054' },
  })
  // A run from before the account was stored with it.
  await admin.query('UPDATE jobs.area_run SET account_hash=NULL WHERE workspace_id=$1', [a])
  assert.match((await read()).text, /not_shared/)
  assert.equal((await expense(t, program, run!.id)).providerUsd, 0.0054)
})
