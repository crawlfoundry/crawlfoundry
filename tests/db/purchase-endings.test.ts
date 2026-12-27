// How a purchase ends when the supplier delivers nothing, a part or something unreadable. A
// program learns that waiting is over, what it cost and that a new preview can buy it again.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { RunDetail } from '@crawlfoundry/contracts/agent/runs'
import { endingNotes, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { discoveryRunner, storeDocument, visibilityService } from '@crawlfoundry/core'
import { processAudit, processVisibilityApps } from '@crawlfoundry/core/worker'
import type { Transport } from '@crawlfoundry/core/providers'
import type { OperationId } from '@crawlfoundry/contracts/access'
import { work as crawls } from '@crawlfoundry/database'
import { marketProcessor } from '@crawlfoundry/worker/market'
import { samples } from '@crawlfoundry/worker/sample'
import type { Program } from '../agent.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { priceReply } from '../dataforseo-rates.ts'
import { evaluationShop, place } from '../evaluations.ts'
import { buying, hosted, sampled, selfHosted, type Buying } from '../purchases.ts'
import { appService } from '../visibility-apps.ts'
import { at, hosted as areaCloud, minute, morning } from './area-run-fixture.ts'
import { articlePage } from './article-page.ts'
import { supplier } from './market-dispatch-fixture.ts'

const day = 86_400_000
// The order arrives, its receipt never does.
const lost: Transport = ({ url }) =>
  url.endsWith('/appendix/user_data')
    ? Promise.resolve(priceReply())
    : Promise.reject(new Error('Lost supplier response'))

async function runOf(t: Pick<Buying, 'server'>, program: Program, runId = '') {
  const { status, body, text } = await t.server.call(program, 'runs_get', { runId })
  assert.equal(status, 200, text)
  return body.data as RunDetail
}
const asked = async (
  t: Pick<Buying, 'server' | 'data'>,
  program: Program,
  tool: string,
  input: object,
) => t.data(PurchasePreview, await t.server.call(program, tool, input))
// The order was sent a day earlier, so nobody waits for its receipt any longer.
async function dayLater({ admin }: Buying, table: string, id = '') {
  await admin.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
  await admin.query(
    `UPDATE ${table} SET sent_at=sent_at-$2::bigint,next_check_at=0,lease_until=NULL WHERE id=$1`,
    [id, day],
  )
  await admin.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`)
}

await test('a grid without results is not taken for a measurement', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const cloud = await areaCloud(resources, {
    uses: ['app', 'wallet', 'report', 'export', 'reuse', 'api', 'mcp'],
    products: ['area', 'areaMaps'],
  })
  const { app, worker, cash: admin, fixture, origin, tariff: cloudCard } = cloud
  const t = await buying(resources, {
    ...{ app, worker, admin, fixture, options: { origin, cloudCard } },
    source: () => assert.fail('No keyword order here'),
  })
  const program = await t.server.connect('mcp')
  await t.agree(program)
  let passes = 0
  // The clock of the worker never goes back.
  const work = () => at(morning + ++passes * minute, cloud.setClock, () => cloud.tick(4))
  const wish = (n: number) => ({
    ...{ action: 'grid', location: 'Hamburg', keywords: ['garden'], grid: 'ring9' },
    center: { lat: 53.55 + n / 100, lon: 9.99 },
  })
  const buy = async (n: number) => {
    const offer = await asked(t, program, 'local_preview', wish(n))
    assert.equal(offer.state, 'ready')
    await t.confirm(program, offer.previewId)
    await work()
    const bought = await t.confirm(program, offer.previewId)
    return { bought, run: await runOf(t, program, bought.runs[0]) }
  }
  cloud.supplier.ready = true

  for (const [n, found] of [0, 3].entries())
    await suite.test(`${found} of 9 points can be bought again`, async () => {
      cloud.supplier.found = found
      const { bought, run } = await buy(n)
      assert.deepEqual([bought.state, run.parts], ['incomplete', { done: found, total: 9 }])
      cloud.supplier.found = Infinity
      const again = await asked(t, program, 'local_preview', wish(n))
      assert.partialDeepStrictEqual(again, { state: 'ready', reused: { count: 0 } })
      assert.ok(again.maximumCents > 0)
    })
  await suite.test('every point with fewer hits than asked for is a full delivery', async () => {
    const { bought, run } = await buy(5)
    assert.deepEqual(
      [run.state, run.parts, run.next.action],
      ['completed', { done: 9, total: 9 }, 'use_result'],
    )
    assert.deepEqual([bought.state, bought.afterSeconds], ['delivered', null])
    const again = await asked(t, program, 'local_preview', wish(5))
    assert.partialDeepStrictEqual(again, { state: 'nothing_to_buy', reused: { count: 1 } })
  })
})

for (const [name, make] of Object.entries({
  hosted: async (resources: AsyncDisposableStack) => (await hosted(resources)).installation,
  sampled,
  selfHosted,
}))
  await test(`${name}: figures that never arrived end and can be bought again`, async () => {
    await using resources = new AsyncDisposableStack()
    const t = await buying(resources, await make(resources))
    const program = await t.server.connect('mcp')
    await t.agree(program)
    const wish = { keywordIds: await t.add(['rosen', 'tulpen']) }
    const old = await t.preview(program, wish)
    const { previewId, maximumCents } = await t.preview(program, wish)
    const { runs } = await t.confirm(program, previewId)
    await t.deliver(runs[0] ?? '', lost)
    // Its receipt may still arrive, so nobody orders it a second time.
    const waiting = await t.confirm(program, previewId)
    assert.deepEqual([waiting.state, waiting.note], ['accepted', undefined])
    assert.partialDeepStrictEqual(await t.preview(program, wish), {
      state: 'nothing_to_buy',
      running: runs,
    })

    await dayLater(t, 'jobs.keyword_order', runs[0])
    await t.deliver(runs[0] ?? '', lost)
    const own = name === 'selfHosted'
    const ended = await t.confirm(program, previewId)
    assert.partialDeepStrictEqual(ended, {
      ...{
        state: 'incomplete',
        afterSeconds: null,
        note: own ? endingNotes.maybe_billed : endingNotes.not_charged,
      },
      chargedCents: own ? maximumCents : 0,
    })
    const run = await runOf(t, program, runs[0])
    assert.deepEqual([run.state, run.next], ['unresolved', { action: 'retry', afterSeconds: null }])
    assert.equal(run.reservedCents, 0)
    assert.equal((await t.wallet())?.reserved, 0)
    // A preview from before the lost order is no longer what a person or a budget agreed to.
    const late = await t.server.call(program, 'purchases_confirm', { previewId: old.previewId })
    assert.equal(late.status, 409)

    const posts = t.requests.length
    const again = await t.preview(program, wish)
    assert.partialDeepStrictEqual(again, { state: 'ready', running: [], maximumCents })
    const next = await t.confirm(program, again.previewId)
    // Nothing is sent before the new order is worked on, and then exactly once.
    assert.equal(t.requests.length, posts)
    await t.deliver(next.runs[0] ?? '')
    assert.equal(t.requests.length, posts + 1)
    assert.partialDeepStrictEqual(await t.confirm(program, again.previewId), {
      ...{ state: 'delivered', afterSeconds: null },
    })
    assert.equal((await t.confirm(program, again.previewId)).note, undefined)
  })

await test('a list of a domain that never arrived ends and can be bought again', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation, paid, scope } = await hosted(resources)
  const t = await buying(resources, installation)
  const { bought, send } = supplier()
  const deliver = (id: string, by: Transport) =>
    marketProcessor(t.worker, new AbortController().signal, {
      ...{ config: paid(scope), send: by },
    }).processOrder(id)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const wish = { action: 'data', domain: 'rosen.example', parts: ['keywords', 'pages'], rows: 100 }
  const offer = await asked(t, program, 'domains_preview', wish)
  const { runs } = await t.confirm(program, offer.previewId)
  assert.equal(runs.length, 2)
  for (const id of runs) await deliver(id, lost)
  assert.partialDeepStrictEqual(await asked(t, program, 'domains_preview', wish), {
    state: 'nothing_to_buy',
  })
  for (const id of runs) {
    await dayLater(t, 'jobs.market_order', id)
    await deliver(id, lost)
    const run = await runOf(t, program, id)
    assert.partialDeepStrictEqual(run, {
      ...{ state: 'unresolved', chargedCents: 0, reservedCents: 0 },
      next: { action: 'retry', afterSeconds: null },
    })
  }
  assert.partialDeepStrictEqual(await t.confirm(program, offer.previewId), {
    ...{ state: 'incomplete', afterSeconds: null, chargedCents: 0, note: endingNotes.not_charged },
  })
  const again = await asked(t, program, 'domains_preview', wish)
  assert.partialDeepStrictEqual(again, {
    ...{ state: 'ready', running: [], maximumCents: offer.maximumCents },
  })
  const next = await t.confirm(program, again.previewId)
  for (const id of next.runs) await deliver(id, send)
  // Each list is ordered once more, and the one the supplier has rows for arrives.
  assert.equal(bought.length, 2)
  const states = await Promise.all(next.runs.map(async (id) => (await runOf(t, program, id)).state))
  assert.ok(states.includes('completed'), states.join())
})

await test('while a receipt can still arrive, the whole amount counts as open', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await evaluationShop(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const phrases = { ...place, phrases: ['gartenhaus', 'carport'] }
  for (const [action, wish] of Object.entries({
    trends: phrases,
    reviews: t.wish('reviews', 1),
    serp_history: phrases,
  }))
    await suite.test(action, async () => {
      const tool = action === 'reviews' ? 'local_preview' : 'research_preview'
      const offer = await asked(t, program, tool, { action, ...wish })
      assert.equal(offer.state, 'ready')
      t.supplier.lost = true
      const { runs } = await t.confirm(program, offer.previewId)
      await t.drain()
      t.supplier.lost = false
      assert.partialDeepStrictEqual(await runOf(t, program, runs[0]), {
        ...{ state: 'unresolved', chargedCents: null, reservedCents: offer.maximumCents },
        next: { action: 'wait', afterSeconds: 3600 },
      })
      assert.equal((await t.wallet())?.reserved, offer.maximumCents)
      assert.partialDeepStrictEqual(await t.confirm(program, offer.previewId), {
        ...{ state: 'incomplete', afterSeconds: 3600, chargedCents: null },
      })

      await t.admin.query('ALTER TABLE data.discovery_task DISABLE TRIGGER USER')
      await t.admin.query('UPDATE data.discovery_task SET held_until=1 WHERE held_until IS NOT NULL')
      await t.admin.query('ALTER TABLE data.discovery_task ENABLE TRIGGER USER')
      await discoveryRunner(t.worker, { profile: () => assert.fail() } as never).sweep()
      assert.partialDeepStrictEqual(await runOf(t, program, runs[0]), {
        ...{ state: 'unresolved', chargedCents: 0, reservedCents: 0 },
        next: { action: 'retry', afterSeconds: null },
      })
      assert.partialDeepStrictEqual(await t.confirm(program, offer.previewId), {
        ...{ state: 'incomplete', afterSeconds: null, chargedCents: 0, note: endingNotes.not_charged },
      })
    })
})

await test('a crawl with a price shows what is set aside for it', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const { a } = t.fixture
  await t.admin.query("UPDATE app.workspace SET offline=true,domain='garten.auditfixture' WHERE id=$1", [
    a,
  ])
  await t.admin.query('UPDATE billing.compute_price SET active=(version=1)')
  await crawls.markSiteCrawl(t.worker, true)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const plan = async () => {
    const { status, body, text } = await t.server.call(program, 'audit_preview', { pageLimit: 2000 })
    assert.equal(status, 200, text)
    return PurchasePreview.parse((body.data as { purchase: unknown }).purchase)
  }
  const offer = await plan()
  assert.ok(offer.maximumCents > 0)
  const { runs } = await t.confirm(program, offer.previewId)
  const { maximumCents } = offer
  assert.partialDeepStrictEqual(await runOf(t, program, runs[0]), {
    ...{ maximumCents, reservedCents: maximumCents, chargedCents: null },
  })
  // As long as it runs there is nothing to buy, so nothing has a price.
  assert.partialDeepStrictEqual(await plan(), {
    ...{ state: 'nothing_to_buy', running: runs, items: [], maximumCents: 0, expectedCents: 0 },
  })
  await processAudit(
    t.worker,
    samples(undefined, ({ path }) => Promise.resolve(articlePage(path, 49, 'plain'))),
    runs[0] as OperationId,
  )
  const { chargedCents } = await t.confirm(program, offer.previewId)
  assert.ok(chargedCents)
  assert.partialDeepStrictEqual(await runOf(t, program, runs[0]), {
    ...{ maximumCents, reservedCents: 0, chargedCents },
  })
})

await test('a purchase that the balance no longer covers says so and charges nothing', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await buying(resources, await sampled(resources))
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const wishes = [
    { keywordIds: await t.add(['rosen', 'tulpen']) },
    { keywordIds: await t.add(['lilien', 'nelken']) },
  ]
  const offers = await Promise.all(wishes.map((wish) => t.preview(program, wish)))
  const cost = offers[0]?.maximumCents ?? 0
  // Something else takes the balance after both previews. One of the two still fits.
  const { balance = 0, reserved = 0 } = (await t.wallet()) ?? {}
  await t.admin.query(
    `SELECT billing.wallet_reserve($1,'market',gen_random_uuid(),'tester',$2::int,$2::int,1,
       (extract(epoch FROM clock_timestamp())*1000)::bigint)`,
    [t.fixture.org, balance - reserved - cost],
  )
  const answers = await Promise.all(
    offers.map(({ previewId }) => t.server.call(program, 'purchases_confirm', { previewId })),
  )
  const refused = answers.filter(({ status }) => status !== 200)
  assert.deepEqual(
    refused.map(({ status, body }) => [status, body.error, body.reason]),
    [[409, 'limit_reached', 'insufficient_funds']],
  )
  assert.equal((await t.wallet())?.reserved, balance)
  const missing = await t.preview(
    program,
    wishes[answers.findIndex(({ status }) => status !== 200)] ?? {},
  )
  assert.partialDeepStrictEqual(missing, { state: 'insufficient_funds', missingCents: cost })
})

await test('a question for something bought meanwhile says so', async () => {
  await using resources = new AsyncDisposableStack()
  const { installation } = await hosted(resources)
  const t = await buying(resources, installation)
  const [poor, rich] = [await t.server.connect('mcp'), await t.server.connect('mcp')]
  await t.agree(rich)
  const wish = { keywordIds: await t.add(['rosen', 'tulpen']) }
  const { previewId } = await t.preview(poor, wish)
  const question = await t.confirm(poor, previewId)
  assert.equal(question.state, 'waiting_approval')
  assert.equal((await t.confirm(poor, previewId)).approval?.number, question.approval?.number)
  const refusal = async () => {
    const { status, body } = await t.server.call(poor, 'purchases_confirm', { previewId })
    return [status, body.error, body.reason]
  }
  const bought = await t.confirm(rich, (await t.preview(rich, wish)).previewId)
  assert.deepEqual(await refusal(), [409, 'conflict', 'already_bought'])
  await t.deliver(bought.runs[0] ?? '')
  assert.deepEqual(await refusal(), [409, 'conflict', 'already_bought'])
  assert.partialDeepStrictEqual(await t.preview(poor, wish), { state: 'nothing_to_buy' })
})

await test('an unreadable answer of an assistant costs no balance', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await agreedCloud(resources)
  const { app, worker, cash: admin, fixture, origin, rates, secret, profile } = cloud
  await cloud.agree({
    uses: ['app', 'wallet', 'report', 'export', 'reuse', 'api', 'mcp'],
    products: ['visibility', 'visibility_app'],
  })
  await cloud.sell(true)
  const ai = visibilityService(app, undefined, cloud.paid)
  const t = await buying(resources, {
    ...{ app, worker, admin, fixture, options: { origin, cloudCard: rates } },
    desk: { questions: () => ai },
    source: () => assert.fail('No keyword order here'),
  })
  const { priceVersion, validUntil } = rates
  const own = { ...secret.account, hash: profile, eurPerUsd: '1', priceVersion, validUntil }
  const service = appService()
  const { signal } = new AbortController()
  const openTransactions: number[] = []
  const send: Transport = async (request) => {
    const { rows } = await admin.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database()
         AND application_name='cf-worker' AND xact_start IS NOT NULL`,
    )
    openTransactions.push(rows[0]!.count)
    return service.send(request)
  }
  async function work() {
    for (let pass = 0; pass < 3; pass++) {
      await admin.query(`UPDATE jobs.visibility_dispatch SET next_check=0 WHERE state IN ('intent','accepted','unclear');
        UPDATE jobs.visibility_task SET checked_at=NULL; DELETE FROM jobs.visibility_app_wait`)
      await processVisibilityApps(
        worker,
        () => Promise.resolve({ current: own, known: [own] }),
        signal,
        send,
      )
      await ai.runBatches(signal)
      await ai.batchesIdle()
    }
  }
  const program = await t.server.connect('mcp')
  await t.agree(program)
  async function preview(text: string) {
    const { id } = await storeDocument(app, fixture.owner, fixture.a, {
      ...{ id: DocumentId.parse(randomUUID()), version: null, maximumCents: 0, title: text },
      body: { kind: 'prompt', text, brand: 'GartenHaus', language: 'en', tracked: true, market: 'US' },
    })
    const wish = { action: 'questions', promptIds: [id], providers: ['chatgpt_app'] }
    return asked(t, program, 'ai_preview', wish)
  }
  const { previewId } = await preview('Which raised bed is the best?')
  const before = await t.wallet()
  assert.ok(before)
  await t.confirm(program, previewId)
  service.state.answer = () => ({ broken: true })
  await work()
  assert.equal(service.sent.flat().length, 1)
  assert.partialDeepStrictEqual(await t.confirm(program, previewId), {
    ...{ state: 'incomplete', afterSeconds: null, chargedCents: 0 },
  })
  assert.deepEqual(await t.wallet(), before)
  // The operator paid the supplier for it all the same.
  const { rows } = await admin.query<{ paid: boolean; failure: string }>(
    'SELECT actual_usd::numeric>0 AS paid,failure FROM data.visibility_run WHERE failure IS NOT NULL',
  )
  assert.deepEqual(rows, [{ paid: true, failure: 'invalid' }])

  const empty = await preview('Which raised bed fits on a balcony?')
  service.state.answer = (row) => ({ ...row, markdown: null })
  await t.confirm(program, empty.previewId)
  await work()
  const done = await t.confirm(program, empty.previewId)
  assert.ok(done.chargedCents && done.chargedCents <= empty.maximumCents)
  assert.deepEqual(await t.confirm(program, empty.previewId), done)
  assert.deepEqual(await t.wallet(), { balance: before.balance - done.chargedCents, reserved: 0 })
  assert.equal(service.sent.flat().length, 2)
  assert.ok(openTransactions.length > 0 && openTransactions.every((count) => count === 0))
})
