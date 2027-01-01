// Programs measure watched keywords now, from a simulated supplier. Nothing leaves the computer.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { Purchases } from '@crawlfoundry/contracts/agent/sites'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import { addReading, getSettings, modifyKeywords, updateSettings } from '@crawlfoundry/core'
import { without, type Channel, type Program, type Reply } from '../agent.ts'
import type { Transport } from '@crawlfoundry/core/providers'
import { priceReply } from '../dataforseo-rates.ts'
import { envelope, rankings } from '../keyword-supplier.ts'
import { finished, purchaseCases } from '../purchase-cases.ts'
import { buying, hosted, selfHosted, type Buying, samePendingOrder } from '../purchases.ts'
import { scripted } from '../rank-doubt.ts'
import { partialTrackingOrder } from './rankings-fixture.ts'

const day = 86_400_000
const refused = ({ status, body }: Reply) => [status, body.error]
const issues = ({ body }: Reply) =>
  (body.fields as { path: string; issue: string }[] | undefined)?.map(({ path, issue }) => [path, issue])

// Lists of results at the price of the tariff, 0.0006 US dollars for a page.
function lists({ simulate } = rankings()): Transport {
  return async (request) => {
    if (request.url.endsWith('/appendix/user_data')) return priceReply()
    const answer = Answer.parse(JSON.parse(await simulate(request)))
    return envelope(answer.tasks.map((task) => ({ ...task, cost: 0.0006 })))
  }
}
const Answer = z.object({ tasks: z.array(z.looseObject({ status_code: z.int() })) })
function measuring(t: Buying) {
  const ask = (program: Program, input: object) =>
    t.ask(program, '/rankings/measurements/preview', 'rankings_preview', input)
  const price = async (program: Program, input: object = {}) =>
    t.data(PurchasePreview, await ask(program, input))
  // The worker sends the order and reads the lists as soon as they are there.
  async function deliver(id: string, answer = lists()) {
    const states: string[] = []
    for (let turn = 0; turn < 12; turn++) {
      await t.admin.query(
        'UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1 AND next_check_at>0',
        [id],
      )
      const state = await t.deliver(id, answer)
      states.push(String(state))
      if (state === 'completed' || state === 'blocked') return
    }
    assert.fail('The measurement never ended: ' + states.join())
  }
  return { ask, price, deliver }
}

for (const channel of ['mcp', 'api'] satisfies Channel[])
  await test(`rankings measured now for ${channel}`, async (suite) => {
    await using resources = new AsyncDisposableStack()
    const { installation, epoch } = await hosted(resources)
    const t = await buying(resources, installation)
    const { a, owner, b } = t.fixture
    const { ask, price, deliver } = measuring(t)
    const program = await t.server.connect(channel)
    await t.agree(program)
    const empty = await ask(program, {})
    assert.deepEqual(refused(empty), [404, 'not_found'])
    assert.deepEqual(issues(empty), [['keywordIds', 'not_watched']])
    const ids = await t.add(['rosen', 'tulpen', 'lilien'])
    const [aside = assert.fail()] = await t.add(['nelken'])
    await modifyKeywords(t.app, owner, a, {
      kind: 'bulk',
      input: {
        selection: { kind: 'ids', ids: [aside] },
        change: { type: 'track', enabled: false },
      },
    })

    await suite.test('the preview names every part and orders nothing', async () => {
      const offer = await price(program)
      assert.partialDeepStrictEqual(offer, {
        ...{ kind: 'rankings.measurement', state: 'ready', payer: 'wallet', currency: 'EUR' },
        ...{ supplierUsd: null, running: [], reused: { count: 0, oldestAt: null } },
      })
      assert.deepEqual(
        offer.items.map(({ item, quantity }) => [item, quantity]),
        [
          ['ranking_measurement', 3],
          ['complete_results', 3],
        ],
      )
      assert.equal(
        offer.items.reduce((sum, { cents }) => sum + cents, 0),
        offer.maximumCents,
      )
      const left = Date.parse(offer.expiresAt ?? '') - Date.now()
      assert.ok(left > 0 && left <= 300_000)
      assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
      // Fewer places cost less.
      assert.ok((await price(program, { depth: 10 })).maximumCents < offer.maximumCents)
      assert.equal(offer.expectedCents, offer.maximumCents)
    })
    await suite.test('a limit finds the largest measurement within it', async () => {
      const most = async (input: object) => {
        const { fitted, ...offer } = await price(program, input)
        assert.ok(fitted && offer.maximumCents <= fitted.maxCents)
        return { ...fitted, cents: offer.maximumCents, state: offer.state, id: offer.previewId }
      }
      const cost = async (input: object) => (await price(program, input)).maximumCents
      const full = await cost({ depth: 100 })
      const whole = await most({ maxCents: full })
      assert.partialDeepStrictEqual(whole, { count: 3, of: 3, depth: 100, cents: full, state: 'ready' })
      // All of them in a shallower search come first.
      const shallow = await most({ maxCents: full - 1 })
      assert.equal(shallow.count, 3)
      assert.ok(shallow.depth && shallow.depth < 100)
      assert.equal(shallow.cents, await cost({ depth: shallow.depth }))
      assert.ok((await cost({ depth: shallow.depth + 10 })) > full - 1)
      // A named depth stays, so the first keywords are left.
      const one = await cost({ depth: 100, first: 1, sort: 'phrase' })
      const few = await most({ depth: 100, sort: 'phrase', maxCents: one })
      assert.partialDeepStrictEqual(few, { count: 1, of: 3, depth: 100, cents: one })
      // Looking for it leaves nothing behind, neither an order nor a hold.
      assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
    })
    await suite.test('a wrong choice names its field', async () => {
      const wrong = async (input: object) => {
        const reply = await ask(program, input)
        return [...refused(reply), ...(issues(reply) ?? [])]
      }
      assert.deepEqual(await wrong({ keywordIds: [ids[0], aside] }), [
        ...[400, 'invalid_request'],
        ['keywordIds', 'not_watched'],
      ])
      assert.deepEqual(await wrong({ keywordIds: ids, first: 2 }), [
        ...[400, 'invalid_request'],
        ['first', 'unrecognized_keys'],
      ])
      const foreign = await t.server.connect(channel, { sites: [b], customer: t.fixture.customerB })
      const reply =
        channel === 'api'
          ? await t.server.rest(foreign, 'POST', `/api/v1/sites/${b}/rankings/measurements/preview`, {
              keywordIds: ids,
            })
          : await t.server.call(foreign, 'rankings_preview', { keywordIds: ids })
      assert.notEqual(reply.status, 200)
    })
    await suite.test('confirmed twice it is ordered and paid once', async () => {
      const offer = await price(program, { first: 2, sort: 'phrase' })
      assert.equal(offer.items[0]?.quantity, 2)
      const bought = await t.confirm(program, offer.previewId)
      assert.deepEqual([bought.state, bought.runs.length], ['accepted', 1])
      samePendingOrder(bought, await t.confirm(program, offer.previewId))
      assert.deepEqual(await t.wallet(), { balance: 1000, reserved: offer.maximumCents })
      const [run = ''] = bought.runs
      // Whoever asks now hears that two of three are on their way.
      assert.partialDeepStrictEqual(await price(program), {
        running: [run],
        items: [{ item: 'ranking_measurement', quantity: 1 }],
      })
      await deliver(run)
      const done = await t.confirm(program, offer.previewId)
      assert.ok(done.chargedCents && done.chargedCents <= offer.maximumCents)
      assert.equal(done.budget?.totalLeftCents, 6000 - done.chargedCents)
      assert.deepEqual(await t.wallet(), { balance: 1000 - done.chargedCents, reserved: 0 })
      assert.deepEqual(await finished(t, program, 'rankings'), [run])
    })
    await suite.test('what was measured today is free, and the list of purchases says so', async () => {
      const rest = await price(program)
      assert.deepEqual([rest.reused.count, rest.items[0]?.quantity], [2, 1])
      const held = await t.server.call(await t.server.connect('mcp'), 'project_context', {
        ...{ view: 'purchases', areas: ['rankings', 'keywords'] },
      })
      const { items } = Purchases.parse(held.body.data)
      assert.partialDeepStrictEqual(items, [
        { area: 'rankings', kind: 'keyword_positions', count: 2, current: 2, state: 'current' },
      ])
      const oldest = Date.parse(rest.reused.oldestAt ?? '')
      assert.equal(Date.parse(items[0]?.freshUntil ?? ''), oldest + day)
      const known = await price(program, { first: 2, sort: 'phrase' })
      assert.deepEqual([known.state, known.previewId], ['nothing_to_buy', null])
    })
    await suite.test(
      'measuring it again needs a person and explains the second measurement',
      async () => {
        const again = await price(program, { first: 2, sort: 'phrase', fresh: true })
        assert.deepEqual([again.state, again.reason], ['needs_approval', 'fresh'])
        const second = again.items.find(({ item }) => item === 'second_measurement')
        assert.ok(second && second.quantity === 2)
        assert.equal(again.expectedCents, again.maximumCents - second.cents)
        assert.match(second.note ?? '', /measured once more .* released/)
        // Every line that is not a plain measurement says what it is for.
        const plain = (item: string) => !['second_measurement', 'complete_results'].includes(item)
        assert.ok(again.items.every(({ item, note }) => plain(item) === !note))
      },
    )
    await suite.test('what a run did not deliver is measured by its number', async () => {
      const late = await t.add(['dahlien'])
      const { order: run } = await partialTrackingOrder({ ...t, epoch }, late, Date.now() - 3_600_000)
      const offer = await price(program, { runId: run })
      assert.equal(offer.items[0]?.quantity, 1)
      assert.deepEqual(issues(await ask(program, { runId: run, keywordIds: ids })), [
        ['runId', 'unrecognized_keys'],
      ])
    })
  })

await test('every case of a measurement', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const { deliver } = measuring(t)
  let n = 0
  const wish = async () => ({ keywordIds: await t.add(['rosen ' + String(++n)]) })
  await purchaseCases(suite, t, {
    ...{ path: '/rankings/measurements/preview', tool: 'rankings_preview', wish },
    work: ([run = '']) => deliver(run),
    sent: () => t.requests.length,
  })
})

// An entered position from yesterday, so that a sudden loss can be measured once more.
const place = (t: Buying, id: string) =>
  addReading(t.app, t.fixture.owner, t.fixture.a, {
    id: KeywordId.parse(id),
    reading: {
      ...{ kind: 'serp', source: 'manual', costCents: 0, observedAt: Date.now() - day },
      value: {
        depth: 10,
        results: Array.from({ length: 10 }, (_, i) => ({
          ...{ organic: i + 1, absolute: i + 1, title: null },
          url: `https://${i === 2 ? 'garten' : 'other'}.example/${String(i)}`,
        })),
      },
    },
  })

await test('a second measurement belongs to the run that caused it', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const { price, deliver } = measuring(t)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const [id = ''] = await t.add(['rosen'])
  await place(t, id)
  const offer = await price(program)
  const [run = ''] = (await t.confirm(program, offer.previewId)).runs
  const source = scripted()
  await deliver(run, lists(source))
  const { rows } = await t.admin.query<{ id: string; price: number }>(
    'SELECT id,price::int AS price FROM jobs.keyword_order WHERE verifies=$1',
    [run],
  )
  const [second = assert.fail()] = rows
  const site = t.fixture.a
  const get = async (args: object) => (await t.server.call(program, 'runs_get', { site, ...args })).body
  const charged = async (order: string) =>
    (
      await t.admin.query<{ cents: number }>(
        'SELECT charged::int AS cents FROM jobs.keyword_order WHERE id=$1',
        [order],
      )
    ).rows[0]?.cents ?? assert.fail()
  const first = await charged(run)
  const open = {
    ...{ state: 'completed', chargedCents: first, next: { action: 'wait' } },
    secondMeasurement: { runId: second.id, state: 'queued', togetherCents: first + second.price },
  }
  assert.partialDeepStrictEqual((await get({ view: 'one', runId: run })).data, open)
  const listed = z.object({ items: z.array(z.looseObject({ id: z.string() })) })
  const inList = async () =>
    listed.parse((await get({ view: 'list' })).data).items.find((item) => item.id === run)
  assert.partialDeepStrictEqual(await inList(), open)
  const rights = without('rankings', 'buy')
  const reader = await t.server.connect('mcp', { rights })
  const limited = await t.server.call(reader, 'runs_get', { site, view: 'one', runId: run })
  assert.partialDeepStrictEqual(limited.body.data, {
    chargedCents: null,
    secondMeasurement: { runId: second.id, state: 'queued', togetherCents: null },
  })
  const api = await t.server.connect('api', { rights })
  const path = `/api/v1/sites/${site}/rankings/measurements/${run}`
  const measurement = await t.server.rest(api, 'GET', path)
  assert.partialDeepStrictEqual(measurement.body.data, { maximumCents: null, chargedCents: null })
  // The purchase waits for it as well, and names no final amount.
  const waiting = await t.confirm(program, offer.previewId)
  assert.deepEqual([waiting.state, waiting.chargedCents], ['accepted', null])
  assert.ok(waiting.afterSeconds)
  // Another website hears nothing about it.
  const foreign = await t.server.connect('mcp', {
    ...{ sites: [t.fixture.b], customer: t.fixture.customerB },
  })
  const no = await t.server.call(foreign, 'runs_get', { site, view: 'one', runId: run })
  assert.notEqual(no.status, 200)

  source.next({ position: null })
  await deliver(second.id, lists(source))
  const both = first + (await charged(second.id))
  assert.partialDeepStrictEqual((await get({ view: 'one', runId: run })).data, {
    ...{ state: 'completed', next: { action: 'use_result' } },
    secondMeasurement: { state: 'completed', togetherCents: both },
  })
  const done = await t.confirm(program, offer.previewId)
  assert.deepEqual([done.state, done.chargedCents], ['delivered', both])
  const spent = await t.server.call(program, 'team_spending', { view: 'purchases' })
  assert.ok(spent.text.includes(run) && spent.text.includes(second.id), spent.text)
})

await test('only what changes the price or the scope outdates a preview', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const { price, deliver } = measuring(t)
  const { a, owner } = t.fixture
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const [rose = '', tulip = '', lily = ''] = await t.add(['rosen', 'tulpen', 'lilien'])
  const change = (id: string, value: object) =>
    modifyKeywords(t.app, owner, a, {
      ...{ kind: 'bulk' },
      input: { selection: { kind: 'ids', ids: [KeywordId.parse(id)] }, change: value as never },
    })
  const positions = await price(program, { keywordIds: [rose] })
  const volume = await t.preview(program, { keywordIds: [rose] })
  await change(rose, { type: 'priority', priority: 'high' })
  // The finished positions change nothing about the search volume.
  const [run = ''] = (await t.confirm(program, positions.previewId)).runs
  await deliver(run)
  const [figures = ''] = (await t.confirm(program, volume.previewId)).runs
  await change(rose, { type: 'priority', priority: 'low' })
  assert.equal(await t.deliver(figures), 'completed')

  const refusedNow = async (previewId: string | null) =>
    refused(await t.server.call(program, 'purchases_confirm', { previewId }))
  const watched = await price(program, { keywordIds: [tulip] })
  await change(tulip, { type: 'track', enabled: false })
  assert.deepEqual(await refusedNow(watched.previewId), [400, 'invalid_request'])
  // A second measurement became possible. The agreed maximum leaves no room for one, so none follows.
  const [agreed, twice] = [
    await price(program, { keywordIds: [lily] }),
    await price(program, { filter: { search: 'lilien' } }),
  ]
  await place(t, lily)
  const [only = ''] = (await t.confirm(program, agreed.previewId)).runs
  await deliver(only, lists(scripted()))
  const done = await t.confirm(program, agreed.previewId)
  assert.equal(done.state, 'delivered')
  assert.ok(done.chargedCents !== null && done.chargedCents <= agreed.maximumCents)
  // The same positions are there by now.
  assert.deepEqual(await refusedNow(twice.previewId), [409, 'conflict'])
})

await test('an answer that got lost is not bought again', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const { price } = measuring(t)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  await t.add(['rosen'])
  const { previewId } = await price(program)
  const { runs } = await t.confirm(program, previewId)
  const [run = ''] = runs
  // The order arrives, its receipt does not.
  await t.deliver(run, (request) =>
    request.url.endsWith('/appendix/user_data')
      ? Promise.resolve(priceReply())
      : Promise.reject(new Error('Lost supplier response')),
  )
  const sent = t.requests.length
  assert.equal(sent, 1)
  await t.deliver(run, () => Promise.reject(new Error('No receipt yet')))
  assert.equal(t.requests.length, sent)
  assert.deepEqual((await t.confirm(program, previewId)).runs, runs)
  // Nobody orders it a second time while the first one is unclear.
  assert.partialDeepStrictEqual(await price(program), { state: 'nothing_to_buy', running: [run] })
})

await test('with an account of its own the supplier sends the invoice', async () => {
  await using resources = new AsyncDisposableStack()
  const own = await selfHosted(resources)
  const listed = own.options.providers?.keywordRates ?? assert.fail()
  // The server has its own copy, so a test can change the price.
  const rates = { ...listed }
  const t = await buying(resources, { ...own, options: { providers: { keywordRates: rates } } })
  const { price, deliver } = measuring(t)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  await t.add(['rosen', 'tulpen'])
  const offer = await price(program)
  assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'supplier', availableCents: null })
  assert.ok(Number(offer.supplierUsd) > 0)
  // The price changes between the preview and the confirmation.
  Object.assign(rates, { priceVersion: rates.priceVersion + 1, serp100: '0.02' })
  const late = await t.server.call(program, 'purchases_confirm', { previewId: offer.previewId })
  assert.deepEqual(refused(late), [409, 'conflict'])
  assert.ok((await price(program)).maximumCents > offer.maximumCents)
  Object.assign(rates, listed)
  const next = await price(program)
  const { runs } = await t.confirm(program, next.previewId)
  await deliver(runs[0] ?? assert.fail())
  const done = await t.confirm(program, next.previewId)
  assert.ok(done.chargedCents !== null && done.chargedCents <= next.maximumCents)
  const table = await t.server.call(program, 'rankings_keywords', { view: 'table' })
  assert.match(table.text, /"position":3/)
})

await test('bought search volume reaches positions that were entered by hand', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const program = await t.server.connect('api')
  await t.agree(program)
  const [id = assert.fail()] = await t.add(['rosen'])
  const measure = async (ago: number) => {
    const entries = Array.from({ length: 10 }, (_, i) => ({
      ...{ absolute: i + 1, organic: i + 1, title: null },
      url: `https://${i === 2 ? 'garten' : 'rival' + i}.example/`,
    }))
    const measuredAt = new Date(Date.now() - ago * day).toISOString()
    const body = { keywordId: id, measuredAt, depth: 10, entries }
    const { status, text } = await t.send(program, '/rankings/readings', body)
    assert.equal(status, 200, text)
  }
  const unknown = async () => {
    const { body, text } = await t.server.rest(
      program,
      'GET',
      `/api/v1/sites/${t.fixture.a}/rankings/summary`,
    )
    const { demand } = body.data as { demand: { unknownKeywords: number } | null }
    const [gap] = body.missing as { next?: string }[]
    assert.equal(demand === null, /known for 0 of 1 measured/.test(gap?.next ?? ''), text)
    return demand?.unknownKeywords ?? null
  }
  await measure(3)
  assert.equal(await unknown(), null)
  const { previewId } = await t.preview(program, { keywordIds: [id] })
  const { runs } = await t.confirm(program, previewId)
  await t.deliver(runs[0] ?? assert.fail())
  assert.equal((await t.preview(program, { keywordIds: [id] })).state, 'nothing_to_buy')
  assert.equal(await unknown(), 0)
  // And those that are entered later.
  await measure(1)
  assert.equal(await unknown(), 0)
})

for (const channel of ['mcp', 'api'] satisfies Channel[])
  await test(`website targets and depth price new keywords over ${channel}`, async () => {
    await using resources = new AsyncDisposableStack()
    const { installation } = await hosted(resources)
    const t = await buying(resources, installation)
    const { a, owner } = t.fixture
    const program = await t.server.connect(channel)
    await t.agree(program)
    const { revision, tracking } = await getSettings(t.app, owner, a)
    await updateSettings(t.app, owner, a, {
      revision,
      tracking: { ...tracking, device: 'both', place: 'Köln', depth: 20 },
    })
    const add = (extra: object) => {
      const input = { market: 'DE', language: 'de', keywords: [{ phrase: 'farn' }], ...extra }
      return channel === 'api'
        ? t.server.rest(program, 'POST', '/api/v1/sites/' + a + '/keywords', input)
        : t.server.call(program, 'keywords_save', { site: a, action: 'add', ...input })
    }
    assert.partialDeepStrictEqual((await add({})).body.data, { added: 2 })
    assert.partialDeepStrictEqual((await add({ device: 'desktop', location: null })).body.data, {
      added: 1,
    })
    const { rows } = await t.admin.query(
      "SELECT device,location FROM data.keyword WHERE workspace_id=$1 AND phrase='farn' ORDER BY device,location",
      [a],
    )
    assert.deepEqual(rows, [
      { device: 'desktop', location: '' },
      { device: 'desktop', location: 'Köln' },
      { device: 'mobile', location: 'Köln' },
    ])
    const wish = {
      data: 'positions',
      phrases: ['sonnenhut'],
      market: 'DE',
      language: 'de',
      location: null,
    }
    const offer = await t.preview(program, wish)
    assert.equal(offer.newKeywords, 2)
    const single = await t.preview(program, { ...wish, device: 'desktop' })
    assert.equal(single.newKeywords, 1)
    assert.ok(offer.maximumCents >= single.maximumCents)
    const keywordIds = await t.add(['rosen', 'tulpen', 'lilien'])
    const { price } = measuring(t)
    const own = await price(program, { keywordIds })
    const explicit = await price(program, { keywordIds, depth: 20 })
    assert.deepEqual(own.items, explicit.items)
    assert.equal(own.maximumCents, explicit.maximumCents)
    assert.ok(own.maximumCents < (await price(program, { keywordIds, depth: 100 })).maximumCents)
    const next = await getSettings(t.app, owner, a)
    await updateSettings(t.app, owner, a, {
      revision: next.revision,
      tracking: { ...next.tracking, device: 'mobile', depth: 100 },
    })
    await t.confirm(program, offer.previewId)
    const stored = await t.admin.query(
      "SELECT device,location FROM data.keyword WHERE workspace_id=$1 AND phrase='sonnenhut' ORDER BY device",
      [a],
    )
    assert.deepEqual(stored.rows, [
      { device: 'desktop', location: '' },
      { device: 'mobile', location: '' },
    ])
  })
