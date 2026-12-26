// Measurements that programs buy, seen by an attacker: the same thing twice at once, rights that end
// between purchase and sending, foreign grids and questions, and ways around the preview.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { sql } from 'drizzle-orm'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { Purchase, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { AreaGridConfig, DocumentId } from '@crawlfoundry/contracts/documents'
import {
  agentConnections,
  areaScheduleService,
  digest,
  storeDocument,
  visibilityService,
} from '@crawlfoundry/core'
import { processVisibilityApps } from '@crawlfoundry/core/worker'
import type { Principal } from '@crawlfoundry/database'
import { cloudCard } from '@crawlfoundry/core/cloud-metrics'
import { resolveScope } from '../../packages/core/src/access.ts'
import { checkRunner } from '../../packages/core/src/domain-check-runner.ts'
import { checkAccount } from '../../packages/core/src/providers/check-account.ts'
import { simulateChecks } from '../../packages/core/src/providers/check-simulator.ts'
import { agentServer, everyRight, without, type Program, type Reply } from '../agent.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { envelope, rankings } from '../keyword-supplier.ts'
import { buying, hosted, type Buying } from '../purchases.ts'
import { scripted } from '../rank-doubt.ts'
import { appService } from '../visibility-apps.ts'
import { at, hosted as areaCloud, minute, morning } from './area-run-fixture.ts'
import { businessSearch } from './maps-run-fixture.ts'

const uses = ['app', 'wallet', 'report', 'export', 'reuse', 'api', 'mcp'] as const
const nobody = () => assert.fail('No keyword order here')
const refused = ({ status, body }: Reply) => [status, body.error]

type Shop = {
  t: Buying
  area: AgentArea
  path: string
  // Something nobody bought before.
  wish: () => Promise<object>
  work: (runs: string[]) => Promise<unknown>
  // How many answers of the supplier were ordered.
  sent: () => number
  // Who sells it.
  cloud: Selling
  // The preview is already the quote of the order, which keeps its price until it expires.
  quoted?: true
  // Its preview takes maxCents.
  capped?: true
}
type Selling = Pick<Awaited<ReturnType<typeof agreedCloud>>, 'secret' | 'origin' | 'epoch'>
// The same server after its prices went up, as an update between two calls brings them.
function dearer({ secret: { card }, origin, epoch }: Selling) {
  const { eurPerUsd } = card
  const next = { ...card, priceVersion: card.priceVersion + 1, eurPerUsd: String(+eurPerUsd * 9) }
  return { origin, cloudCard: cloudCard({ ...next, validUntil: Date.now() + 3_600_000 }, origin, epoch) }
}

async function attacks(suite: TestContext, { t, area, path, wish, work, sent, ...shop }: Shop) {
  const { owner, org, a } = t.fixture
  const price = async (who: Program, input: object) =>
    t.data(PurchasePreview, await t.send(who, path, input))
  const buy = (who: Program, previewId: string | null) => t.send(who, '/purchases', { previewId })
  const accepted = ({ body }: Reply) => {
    const { data } = Purchase.safeParse(body.data)
    return data?.state === 'accepted' ? data : null
  }
  const change = (program: Program, input: Parameters<typeof agentConnections.changeConnection>[4]) =>
    agentConnections.changeConnection(t.app, owner, org, program.connection.id, input)
  const spent = async () => {
    const { balance, reserved } = (await t.wallet()) ?? assert.fail()
    return { balance, reserved }
  }

  await suite.test('two previews of the same thing buy it once', async () => {
    const program = await t.server.connect('api')
    await t.agree(program)
    const input = await wish()
    const offers = [await price(program, input), await price(program, input)]
    assert.deepEqual(
      offers.map(({ state }) => state),
      ['ready', 'ready'],
    )
    const before = sent()
    const answers = await Promise.all(offers.map(({ previewId }) => buy(program, previewId)))
    const bought = answers.flatMap((answer) => accepted(answer) ?? [])
    await work(bought.flatMap(({ runs }) => runs))
    const once = sent() - before
    assert.equal(bought.length, 1, answers.map(({ text }) => text).join('\n'))
    const lost = answers.find((answer) => !accepted(answer)) ?? assert.fail()
    assert.deepEqual(refused(lost), [409, 'conflict'])
    // One after the other is no way around it.
    const next = await wish()
    const [first, second] = [await price(program, next), await price(program, next)]
    const one = accepted(await buy(program, first.previewId)) ?? assert.fail()
    assert.deepEqual(refused(await buy(program, second.previewId)), [409, 'conflict'])
    await work(one.runs)
    assert.equal(sent() - before, 2 * once)
    assert.equal((await spent()).reserved, 0)
  })

  await suite.test('one budget holds at the same moment', async () => {
    const program = await t.server.connect('api')
    const { maximumCents } = await price(program, await wish())
    const limit = 2 * maximumCents
    await t.agree(program, { perPurchaseCents: limit, perPeriodCents: limit, totalCents: limit })
    const offers = []
    for (let n = 0; n < 5; n++) offers.push(await price(program, await wish()))
    assert.ok(offers.every(({ state }) => state === 'ready'))
    const before = await spent()
    const answers = await Promise.all(offers.map(({ previewId }) => buy(program, previewId)))
    const bought = answers.flatMap((answer) => accepted(answer) ?? [])
    assert.equal(bought.length, 2, answers.map(({ text }) => text).join('\n'))
    const rest = Purchase.parse((await buy(program, bought[0]?.previewId ?? null)).body.data).budget
    assert.deepEqual([rest?.totalLeftCents, rest?.periodLeftCents], [0, 0])
    await work(bought.flatMap(({ runs }) => runs))
    const after = await spent()
    assert.equal(after.reserved, 0)
    assert.ok(before.balance - after.balance <= limit)
  })

  const ends: Record<string, (program: Program) => Promise<unknown>> = {
    'the right in this area': (program) => change(program, { rights: without(area, 'buy') }),
    'the whole connection': (program) => t.server.end(program),
    'the budget': (program) => t.setBudget(program, 'end'),
    'the budget, paused': (program) => t.setBudget(program, 'pause'),
    'the website': async (program) => {
      const other = randomUUID() as WorkspaceId
      await t.admin.query(
        `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,$4)`,
        [other, org, t.fixture.customerA, other.slice(0, 8) + '.example'],
      )
      await change(program, { sites: [other] })
    },
  }
  for (const [name, end] of Object.entries(ends))
    await suite.test(`ends between purchase and sending: ${name}`, async () => {
      const program = await t.server.connect('api')
      await t.agree(program)
      const early = await price(program, await wish())
      const { previewId } = await price(program, await wish())
      const { runs } = accepted(await buy(program, previewId)) ?? assert.fail()
      const before = sent()
      const { balance } = await spent()
      await end(program)
      const late = await buy(program, early.previewId)
      assert.equal(accepted(late), null, late.text)
      await work(runs)
      assert.equal(sent(), before)
      assert.deepEqual(await spent(), { balance, reserved: 0 })
    })

  await suite.test('nobody pays more than the preview showed when the price rises', async () => {
    const program = await t.server.connect('api')
    await t.agree(program)
    await using updated = await agentServer(t, dearer(shop.cloud))
    const input = await wish()
    const { previewId, items, maximumCents } = await price(program, input)
    const [before, posts] = [await spent(), sent()]
    const answer = await updated.rest(program, 'POST', `/api/v1/sites/${a}/purchases`, { previewId })
    if (shop.quoted) {
      const order = accepted(answer) ?? assert.fail(answer.text)
      await work(order.runs)
      const { balance, reserved } = await spent()
      assert.equal(reserved, before.reserved)
      assert.ok(before.balance - balance <= maximumCents)
    } else {
      // Whichever check comes first: the price itself, or a limit that the new one passes.
      assert.equal(answer.status, 409, answer.text)
      assert.deepEqual([await spent(), sent()], [before, posts])
    }
    // The new preview shows the new price.
    const again = await updated.rest(program, 'POST', `/api/v1/sites/${a}${path}`, input)
    assert.notDeepEqual(t.data(PurchasePreview, again).items, items)
  })

  if (shop.capped)
    await suite.test(
      'maxCents holds below the price, when it rises and when confirmed again',
      async () => {
        const program = await t.server.connect('api')
        await t.agree(program)
        const input = await wish()
        const { maximumCents: limit } = await price(program, input)
        const [before, posts] = [await spent(), sent()]

        // One cent pays for a smaller choice, or for nothing that could be confirmed.
        const least = await price(program, { ...input, maxCents: 1 })
        if (least.previewId) assert.ok(least.maximumCents <= 1)
        else assert.deepEqual([least.fitted?.count, least.state], [0, 'limit_reached'])

        const capped = { ...input, maxCents: limit }
        const offer = await price(program, capped)
        assert.deepEqual(
          [offer.state, offer.maximumCents, offer.fitted?.maxCents],
          ['ready', limit, limit],
        )
        await using updated = await agentServer(t, dearer(shop.cloud))
        const { previewId } = offer
        const late = await updated.rest(program, 'POST', `/api/v1/sites/${a}/purchases`, { previewId })
        assert.equal(late.status, 409, late.text)
        // At the new price the same limit still holds.
        const again = t.data(
          PurchasePreview,
          await updated.rest(program, 'POST', `/api/v1/sites/${a}${path}`, capped),
        )
        assert.ok(again.previewId === null || again.maximumCents <= limit)
        assert.deepEqual([await spent(), sent()], [before, posts])

        const next = await price(program, capped)
        const answers = await Promise.all([1, 2, 3].map(() => buy(program, next.previewId)))
        answers.push(await buy(program, next.previewId))
        const bought = answers.flatMap((answer) => accepted(answer) ?? [])
        const runs = [...new Set(bought.flatMap((purchase) => purchase.runs))]
        assert.ok(bought.length > 0 && runs.length === bought[0]?.runs.length)
        assert.ok((await spent()).reserved - before.reserved <= limit)
        await work(runs)
        const after = await spent()
        assert.equal(after.reserved, before.reserved)
        assert.ok(before.balance - after.balance <= limit)
      },
    )

  await suite.test('the number of a preview is no key', async () => {
    const program = await t.server.connect('api')
    const thief = await t.server.connect('api')
    await t.agree(program)
    await t.agree(thief)
    const { previewId } = await price(program, await wish())
    assert.deepEqual(refused(await buy(thief, previewId)), [404, 'not_found'])
    // Nor does a connection for another area confirm it.
    await change(program, { rights: without(area, 'buy') })
    assert.ok((await buy(program, previewId)).status >= 400)
    await change(program, { rights: everyRight })
    assert.equal((await t.server.rest(program, 'GET', `/api/v1/sites/${a}`)).status, 200)
  })
}

await test('rankings', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const cloud = await hosted(resources)
  const t = await buying(resources, cloud.installation)
  let [n, posts] = [0, 0]
  const { simulate } = rankings()
  const answer = async (request: Parameters<typeof simulate>[0]) => {
    if (request.url.endsWith('/appendix/user_data')) return priceReply()
    if (request.method === 'POST') posts++
    const { tasks } = JSON.parse(await simulate(request)) as { tasks: object[] }
    return envelope(tasks.map((task) => ({ ...task, cost: 0.0006 })) as never)
  }
  await attacks(suite, {
    ...{
      t,
      cloud,
      capped: true,
      area: 'rankings',
      path: '/rankings/measurements/preview',
      sent: () => posts,
    },
    wish: async () => ({ keywordIds: await t.add(['beet ' + String(++n)]) }),
    work: async (runs) => {
      for (const run of runs)
        for (let turn = 0; turn < 8; turn++) {
          await t.admin.query(
            'UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1 AND next_check_at>0',
            [run],
          )
          const state = await t.deliver(run, answer)
          if (state === 'completed' || state === 'blocked') break
        }
    },
  })
})

// A position that vanished is measured once more, as the preview said. That second order goes out
// later and on its own, so the connection has to be there for it too.
await test('a second measurement ends with the connection that bought the first', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const { owner, org, a } = t.fixture
  const lists = scripted()
  let posts = 0
  const answer = async (request: Parameters<typeof lists.simulate>[0]) => {
    if (request.url.endsWith('/appendix/user_data')) return priceReply()
    if (request.method === 'POST') posts++
    const { tasks } = JSON.parse(await lists.simulate(request)) as { tasks: object[] }
    return envelope(tasks.map((task) => ({ ...task, cost: 0.0006 })) as never)
  }
  const turn = async (run: string) => {
    await t.admin.query(
      'UPDATE jobs.keyword_order SET next_check_at=0 WHERE id=$1 AND next_check_at>0',
      [run],
    )
    return t.deliver(run, answer)
  }
  const finish = async (run: string) => {
    for (let n = 0; n < 8; n++) if (['completed', 'blocked'].includes(String(await turn(run)))) return
  }
  const path = '/rankings/measurements/preview'
  let n = 0
  // The first order is on its way, for a keyword whose known position is about to vanish.
  async function sent() {
    const program = await t.server.connect('api')
    await t.agree(program)
    const keywordIds = await t.add(['esche ' + String(++n)])
    lists.next({ position: 3 })
    const known = t.data(PurchasePreview, await t.send(program, path, { keywordIds }))
    const [before = ''] = (await t.confirm(program, known.previewId)).runs
    await finish(before)
    const again = t.data(PurchasePreview, await t.send(program, path, { keywordIds, fresh: true }))
    assert.ok(again.items.some(({ item }) => item === 'second_measurement'))
    const asked = await t.confirm(program, again.previewId)
    const number = asked.approval?.number ?? assert.fail()
    const { offerId, preview } = await t.people.price(owner, a, number)
    await t.people.approve(owner, a, number, {
      ...{ offerId: offerId ?? assert.fail(), maximumCents: preview.maximumCents },
      ...{ supplierUsd: preview.supplierUsd, confirmed: true },
    })
    const [first = ''] = (await t.confirm(program, again.previewId)).runs
    lists.next({ position: null })
    await turn(first)
    return { program, first, maximum: preview.maximumCents }
  }
  const second = async (first: string) =>
    (
      await t.admin.query<{ id: string; charged: number | null }>(
        'SELECT id,charged FROM jobs.keyword_order WHERE verifies=$1',
        [first],
      )
    ).rows

  await suite.test('it runs once, inside what a person approved', async () => {
    const { program, first, maximum } = await sent()
    await finish(first)
    const [order, ...more] = await second(first)
    assert.ok(order && !more.length)
    const before = posts
    await finish(order.id)
    await finish(first)
    assert.equal(posts, before + 1)
    assert.equal((await second(first)).length, 1)
    const { rows } = await t.admin.query<{ charged: number }>(
      'SELECT sum(charged)::int AS charged FROM jobs.keyword_order WHERE id=$1 OR verifies=$1',
      [first],
    )
    assert.ok((rows[0]?.charged ?? assert.fail()) <= maximum)
    assert.equal((await t.wallet())?.reserved, 0)
    assert.ok((await t.budget(program)).budget)
  })
  const ends = {
    'the connection ended': (program: Program) => t.server.end(program),
    'the right to buy is gone': (program: Program) =>
      agentConnections.changeConnection(t.app, owner, org, program.connection.id, {
        ...{ sites: [a], rights: without('rankings', 'buy') },
      }),
  }
  for (const [name, end] of Object.entries(ends))
    for (const waits of [false, true])
      await suite.test(`${name}, ${waits ? 'the second one waits' : 'the first one runs'}`, async () => {
        const { program, first } = await sent()
        if (waits) await finish(first)
        const [order] = await second(first)
        assert.equal(!!order, waits)
        await end(program)
        const before = posts
        await finish(first)
        if (order) await finish(order.id)
        assert.equal((await second(first)).length, waits ? 1 : 0)
        assert.equal(posts, before)
        assert.equal((await t.wallet())?.reserved, 0)
      })
})

async function localShop(resources: AsyncDisposableStack) {
  const cloud = await areaCloud(resources, { uses: [...uses], products: ['area', 'areaMaps'] })
  const { app, worker, cash: admin, fixture, origin, tariff } = cloud
  cloud.supplier.ready = true
  const t = await buying(resources, {
    ...{ app, worker, admin, fixture, options: { origin, cloudCard: tariff } },
    source: nobody,
  })
  let day = 0
  // Every pass is a later moment, as the clock of the worker never goes back.
  const work = () => at(morning + ++day * minute, cloud.setClock, () => cloud.tick(4))
  return { t, cloud, work, sent: () => cloud.supplier.posts }
}
const spot = (n: number) => ({ lat: 53.55 + n / 100, lon: 9.99 })
const grid = (n: number, ...more: string[]) => ({
  ...{ location: 'Hamburg', keywords: ['garden', ...more], center: spot(n), grid: 'ring9' as const },
})

await test('a new grid', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { t, cloud, work, sent } = await localShop(resources)
  let n = 0
  await attacks(suite, {
    ...{ t, cloud, capped: true, area: 'local', path: '/local/measurements/preview', work, sent },
    wish: () => Promise.resolve(grid(++n)),
  })
  await suite.test('an overlap buys nothing twice either', async () => {
    const program = await t.server.connect('api')
    await t.agree(program)
    const price = async (wish: object) =>
      t.data(PurchasePreview, await t.send(program, '/local/measurements/preview', wish))
    const buy = ({ previewId }: PurchasePreview) => t.send(program, '/purchases', { previewId })
    const [small, wide] = [await price(grid(90)), await price(grid(90, 'roses'))]
    assert.equal((await buy(small)).status, 202)
    assert.deepEqual(refused(await buy(wide)), [409, 'conflict'])
    // Another keyword, another town and another size are something else.
    for (const wish of [{ ...grid(90), keywords: ['roses'] }, grid(91), { ...grid(90), radiusM: 900 }])
      assert.equal((await buy(await price(wish))).status, 202)
    await work()
  })
})

await test('a search for a business', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { t, cloud, work, sent } = await localShop(resources)
  const { place } = await businessSearch(t.admin)
  let n = 0
  await attacks(suite, {
    ...{ t, cloud, area: 'local', path: '/local/business-searches/preview', work, sent },
    wish: () => Promise.resolve({ phrase: 'garden ' + String(++n), place: place.code }),
  })
})

async function questionShop(resources: AsyncDisposableStack) {
  const cloud = await agreedCloud(resources)
  const { app, worker, cash: admin, fixture, origin, rates, secret, profile } = cloud
  await cloud.agree({ uses: [...uses], products: ['visibility', 'visibility_app'] })
  await cloud.sell(true)
  const ai = visibilityService(app, undefined, cloud.paid)
  const t = await buying(resources, {
    ...{ app, worker, admin, fixture, options: { origin, cloudCard: rates } },
    desk: { questions: () => ai },
    source: nobody,
  })
  const { priceVersion, validUntil } = rates
  const own = { ...secret.account, hash: profile, eurPerUsd: '1', priceVersion, validUntil }
  const service = appService()
  const { signal } = new AbortController()
  async function work() {
    for (let pass = 0; pass < 3; pass++) {
      await admin.query(`UPDATE jobs.visibility_dispatch SET next_check=0 WHERE state IN ('intent','accepted','unclear');
        UPDATE jobs.visibility_task SET checked_at=NULL; DELETE FROM jobs.visibility_app_wait`)
      await processVisibilityApps(
        worker,
        () => Promise.resolve({ current: own, known: [own] }),
        signal,
        service.send,
      )
      await ai.runBatches(signal)
      await ai.batchesIdle()
    }
  }
  let n = 0
  const question = async (site: WorkspaceId = fixture.a) => {
    const text = `Which raised bed is number ${'I'.repeat(++n)}?`
    const { id } = await storeDocument(app, fixture.owner, site, {
      ...{ id: DocumentId.parse(randomUUID()), version: null, maximumCents: 0, title: text },
      body: {
        ...{ kind: 'prompt', text, brand: 'GartenHaus', language: 'en', tracked: true, market: 'US' },
      },
    })
    return id
  }
  return { t, cloud, work, question, sent: () => service.sent.flat().length }
}

await test('questions to assistants', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { t, cloud, work, question, sent } = await questionShop(resources)
  await attacks(suite, {
    ...{ t, cloud, capped: true, area: 'ai_visibility', path: '/ai/runs/preview', work, sent },
    wish: async () => ({ promptIds: [await question()], providers: ['chatgpt_app'] }),
  })
  await suite.test('an overlap buys nothing twice either', async () => {
    const program = await t.server.connect('api')
    await t.agree(program)
    const [one, two] = [await question(), await question()]
    const price = async (...promptIds: string[]) =>
      t.data(
        PurchasePreview,
        await t.send(program, '/ai/runs/preview', { promptIds, providers: ['chatgpt_app'] }),
      )
    const [small, wide] = [await price(one), await price(one, two)]
    const buy = ({ previewId }: PurchasePreview) => t.send(program, '/purchases', { previewId })
    assert.equal((await buy(small)).status, 202)
    assert.deepEqual(refused(await buy(wide)), [409, 'conflict'])
    assert.equal((await buy(await price(two))).status, 202)
    await work()
  })
  await suite.test('questions of another website stay out', async () => {
    const program = await t.server.connect('api')
    await t.agree(program)
    const { b, c } = t.fixture
    const foreign = await question(b)
    const ask = (body: object) => t.send(program, '/ai/runs/preview', body)
    assert.deepEqual(refused(await ask({ promptIds: [foreign], providers: ['chatgpt_app'] })), [
      ...[404, 'not_found'],
    ])
    assert.deepEqual(refused(await ask({ runId: randomUUID() })), [404, 'not_found'])
    for (const site of [b, c])
      assert.equal(
        (await t.send(program, '/ai/runs/preview', { providers: ['chatgpt_app'] }, site)).status,
        404,
      )
  })
})

await test('a single question', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const cloud = await agreedCloud(resources)
  const { app, worker, cash: admin, fixture, origin, rates } = cloud
  await cloud.agree({ uses: [...uses] })
  await cloud.sell(true)
  const account = checkAccount(cloud.paid(cloud.scope), true) ?? assert.fail()
  const t = await buying(resources, {
    ...{ app, worker, admin, fixture, options: { origin, cloudCard: rates } },
    desk: { checkAccounts: () => account },
    source: nobody,
  })
  const played = simulateChecks()
  let [n, posts] = [0, 0]
  const send: typeof played = (request) => {
    if (request.method === 'POST' && !request.url.endsWith('/id_list')) posts++
    return played(request)
  }
  const { signal } = new AbortController()
  await attacks(suite, {
    ...{ t, cloud, quoted: true, area: 'ai_visibility', path: '/ai/checks/preview', sent: () => posts },
    wish: () =>
      Promise.resolve({
        ...{ question: `Welcher Laden hat Beet ${String(++n)}?`, brand: 'GartenHaus' },
        ...{ assistants: ['chatgpt'], market: 'DE', language: 'de' },
      }),
    work: async () => {
      for (let pass = 0; pass < 4; pass++)
        await checkRunner(worker, () => ({ ...account, send }), signal)()
    },
  })
})

await test('no way around the preview of a grid', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const { t, cloud } = await localShop(resources)
  const { a, b, owner, customerB } = t.fixture
  const program = await t.server.connect('api')
  await t.agree(program)
  const service = areaScheduleService(t.app, () => cloud.tariff, cloud.tariff)
  const config = AreaGridConfig.parse({
    ...{ ...grid(1), market: 'DE', language: 'de', engine: 'google', radiusM: 2000 },
    ...{ devices: ['mobile'], depth: 10 },
  })
  const plan = {
    ...{ config, cadence: 'monthly' as const, maximumRuns: 1, firstAt: null },
    ...{ capPerRunCents: null, capTotalCents: null },
  }
  const { item } = await service.change(owner, a, { action: 'save', ...plan })
  assert.ok(item)
  const as = (right: string, area = 'local', { channel, token, address } = program) =>
    ({
      ...{ kind: channel, digest: digest(token), client: '' },
      ...{ area, right, resource: t.server.origin + address },
    }) as Principal

  await suite.test('the services of the app sell nothing without a confirmed purchase', async () => {
    const free = Cents.parse(0)
    for (const actor of [as('buy'), as('write'), as('run'), as('buy', 'rankings')]) {
      const { id, version } = item
      await assert.rejects(
        service.measureNow(actor, a, { id, version, keywords: ['garden'], devices: ['mobile'] }),
      )
      await assert.rejects(service.preview(actor, a, plan))
      await assert.rejects(
        service.change(actor, a, {
          ...{ action: 'activate', id, version, firstAt: null, maximumRuns: 1, confirmed: true },
          ...{ priceVersion: 1, maximumCents: free, totalCents: free, externalUsd: '0' },
          ...{ totalExternalUsd: '0', offerId: randomUUID() },
        }),
      )
    }
    const { rows } = await t.admin.query(
      'SELECT state,count(*)::int AS n FROM jobs.area_schedule GROUP BY state',
    )
    assert.deepEqual(rows, [{ state: 'draft', n: 1 }])
  })
  await suite.test('a grid and a place of another customer do not exist', async () => {
    const other = await t.server.connect('api', { sites: [b], customer: customerB })
    await t.agree(other)
    const path = '/local/measurements/preview'
    assert.deepEqual(refused(await t.send(other, path, { gridId: item.id }, b)), [404, 'not_found'])
    const listed = await t.send(other, path, { businessId: randomUUID(), keywords: ['garden'] }, b)
    assert.ok(listed.status >= 400, listed.text)
    // The last measurement of a grid is shown on its own website only.
    const last = (actor: Principal, home: WorkspaceId, target: WorkspaceId) =>
      t.app.read(actor, async (tx) => {
        await resolveScope(tx, home, 'read')
        const { rows } = await tx.execute<{ item: string | null }>(
          sql`SELECT jobs.area_now(${target},NULL,${item.id})#>>'{grid,id}' AS item`,
        )
        return rows[0]?.item ?? null
      })
    // The same program that sold nothing above does read its own.
    for (const actor of [owner, as('read')]) assert.equal(await last(actor, a, a), item.id)
    assert.equal(await last(owner, b, b), null)
    for (const target of [a, b]) assert.equal(await last(as('read', 'local', other), b, target), null)
  })
})
