// Programs ask AI assistants, with simulated answers. Nothing leaves the computer.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { CheckQuestions, Checks } from '@crawlfoundry/contracts/agent/ai-visibility'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import { presetRights } from '@crawlfoundry/contracts/agent/connections'
import { lineNotes, PurchasePreview } from '@crawlfoundry/contracts/agent/purchases'
import { ResearchSummary } from '@crawlfoundry/contracts/agent/research'
import { Purchases } from '@crawlfoundry/contracts/agent/sites'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { CheckRequest } from '@crawlfoundry/contracts/domain-checks'
import {
  changeQuestions,
  digest,
  purchaseService,
  storeDocument,
  visibilityService,
} from '@crawlfoundry/core'
import { installationMeter } from '@crawlfoundry/core/provider-settings'
import { processVisibilityApps } from '@crawlfoundry/core/worker'
import { domainCheckService } from '@crawlfoundry/core/domain-checks'
import { organizations, providerSettings, type Principal } from '@crawlfoundry/database'
import { origin, without, type Program, type Reply } from '../agent.ts'
import { checkRunner } from '../../packages/core/src/domain-check-runner.ts'
import { checkAccount } from '../../packages/core/src/providers/check-account.ts'
import { simulateChecks } from '../../packages/core/src/providers/check-simulator.ts'
import { agreedCloud } from '../cloud-purchase.ts'
import { finished, purchaseCases } from '../purchase-cases.ts'
import { buying, type Buying, samePendingOrder } from '../purchases.ts'
import { setup } from '../setup.ts'
import { appService } from '../visibility-apps.ts'
import { simulatedSuppliers } from '../visibility-suppliers.ts'

const signal = new AbortController().signal
const day = 86_400_000
const apps = ['chatgpt_app', 'gemini_app']
const refused = ({ status, body }: Reply) => [status, body.error]
const issues = ({ body }: Reply) =>
  (body.fields as { path: string; issue: string }[] | undefined)?.map(({ path, issue }) => [path, issue])

let asked = 0
// The Gemini app is only offered in English.
async function question(
  { app, fixture: { owner, a } }: Pick<Buying, 'app' | 'fixture'>,
  topic = '',
  language: 'de' | 'en' = 'en',
) {
  const text = `Which raised bed is number ${'I'.repeat(++asked)}?`
  const { id } = await storeDocument(app, owner, a, {
    ...{ id: DocumentId.parse(randomUUID()), version: null, maximumCents: 0, title: text },
    body: {
      ...{ kind: 'prompt', text, brand: 'GartenHaus', language, tracked: true },
      market: language === 'en' ? 'US' : 'DE',
    },
  })
  if (topic) await changeQuestions(app, owner, a, { action: 'topic', prompts: [id], topic })
  return id
}
// Together the lines are the maximum, and what is held back for longer answers is one of them.
function complete({ items, maximumCents, expectedCents, supplierUsd }: PurchasePreview) {
  assert.equal(
    items.reduce((sum, { cents }) => sum + cents, 0),
    maximumCents,
  )
  // The apps have a fixed price, so nothing is held back for them.
  const reserve = items.find(({ item }) => item === 'longer_answers')
  assert.equal(expectedCents, maximumCents - (reserve?.cents ?? 0))
  if (!reserve) return false
  assert.equal(reserve.note, lineNotes.longer_answers)
  const units = items.reduce((sum, { quantity, unitPrice }) => sum + quantity * Number(unitPrice), 0)
  if (supplierUsd === null) assert.equal(Number(reserve.unitPrice), reserve.cents / 100)
  else assert.ok(Math.abs(units - Number(supplierUsd)) < 1e-5, `${units} is not ${supplierUsd}`)
  return true
}
const pricing = (t: Buying) => async (program: Program, input: object) =>
  t.data(PurchasePreview, await t.server.call(program, 'ai_preview', { action: 'questions', ...input }))

// A Cloud that sells answers from the apps to programs.
async function appShop(resources: AsyncDisposableStack) {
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
  const send = () =>
    processVisibilityApps(
      worker,
      () => Promise.resolve({ current: own, known: [own] }),
      signal,
      service.send,
    )
  async function work(passes = 3) {
    for (let pass = 0; pass < passes; pass++) {
      await admin.query(`UPDATE jobs.visibility_dispatch SET next_check=0 WHERE state IN ('intent','accepted','unclear');
        UPDATE jobs.visibility_task SET checked_at=NULL; DELETE FROM jobs.visibility_app_wait`)
      await send()
      await ai.runBatches(signal)
      await ai.batchesIdle()
    }
  }
  return { ...t, service, work }
}

await test('a program asks the apps its saved questions', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await appShop(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const price = pricing(t)
  const lab = { action: 'lab', id: randomUUID(), revision: 1, purpose: 'answers', count: 3 }
  assert.equal((await t.server.call(program, 'ai_preview', lab)).status, 400)
  const ids = [await question(t, 'Beete'), await question(t, 'Beete'), await question(t)]
  let run = ''

  await suite.test('the preview names the price of every assistant', async () => {
    const offer = await price(program, { promptIds: ids, providers: apps })
    assert.partialDeepStrictEqual(offer, {
      ...{ kind: 'ai_visibility.questions', state: 'ready', payer: 'wallet', currency: 'EUR' },
      ...{ supplierUsd: null, reused: { count: 0, oldestAt: null }, running: [], availableCents: 1000 },
      items: [
        { item: 'answers_chatgpt_app', quantity: 3 },
        { item: 'answers_gemini_app', quantity: 3 },
      ],
    })
    assert.equal(complete(offer), false)
    // Without a choice every watched question counts, with a topic only its own.
    assert.equal((await price(program, { providers: apps })).items[0]?.quantity, 3)
    assert.equal((await price(program, { topic: 'Beete', providers: apps })).items[0]?.quantity, 2)
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: 0 })
  })
  await suite.test('a limit asks as many of the questions as it pays for', async () => {
    const wish = { promptIds: ids, providers: apps }
    const two = (await price(program, { ...wish, promptIds: ids.slice(0, 2) })).maximumCents
    const found = await price(program, { ...wish, maxCents: two })
    assert.partialDeepStrictEqual(found, {
      ...{ state: 'ready', maximumCents: two, fitted: { maxCents: two, count: 2, of: 3 } },
      items: [{ quantity: 2 }, { quantity: 2 }],
    })
    assert.equal((await price(program, { ...wish, maxCents: 1000 })).fitted?.count, 3)
  })
  await suite.test('a wrong choice names its field', async () => {
    const ask = (input: object) =>
      t.server.call(program, 'ai_preview', { action: 'questions', ...input })
    assert.deepEqual(issues(await ask({ promptIds: ids })), [['providers', 'required']])
    assert.deepEqual(issues(await ask({ promptIds: ids, topic: 'Beete', providers: apps })), [
      ['topic', 'unrecognized_keys'],
    ])
    const stranger = await ask({ promptIds: [randomUUID()], providers: apps })
    assert.deepEqual(refused(stranger), [404, 'not_found'])
    // The Cloud asks no bare models.
    assert.deepEqual(issues(await ask({ promptIds: ids, providers: ['openai', ...apps] })), [
      ['providers.openai', 'not_offered'],
    ])
    const german = [await question(t, '', 'de')]
    assert.deepEqual(issues(await ask({ promptIds: german, providers: apps })), [
      ['providers.gemini_app', 'language_not_offered'],
    ])
  })
  await suite.test('confirmed twice they are asked and paid once', async () => {
    const offer = await price(program, { promptIds: ids.slice(0, 2), providers: apps })
    const bought = await t.confirm(program, offer.previewId)
    assert.deepEqual([bought.state, bought.runs.length], ['accepted', 1])
    samePendingOrder(bought, await t.confirm(program, offer.previewId))
    assert.deepEqual(await t.wallet(), { balance: 1000, reserved: offer.maximumCents })
    run = bought.runs[0] ?? ''
    const reader = await t.server.connect('api', { rights: without('ai_visibility', 'buy') })
    const path = `/api/v1/sites/${t.fixture.a}/ai/runs`
    const limited = await t.server.rest(reader, 'GET', path)
    assert.partialDeepStrictEqual(limited.body.data, {
      items: [{ id: run, maximumCents: null, chargedCents: null }],
    })
    // Two of the three are on their way.
    assert.partialDeepStrictEqual(await price(program, { promptIds: ids, providers: apps }), {
      ...{ running: [run], items: [{ quantity: 1 }, { quantity: 1 }] },
    })
    await t.work()
    assert.equal(t.service.sent.flat().length, 4)
    const done = await t.confirm(program, offer.previewId)
    assert.ok(done.chargedCents && done.chargedCents <= offer.maximumCents)
    assert.equal(done.budget?.totalLeftCents, 6000 - done.chargedCents)
    assert.deepEqual(await t.wallet(), { balance: 1000 - done.chargedCents, reserved: 0 })
  })
  await suite.test('the program reads the answers, and today they are free', async () => {
    const answers = await t.server.call(program, 'ai_answers', {})
    assert.match(answers.text, /GartenHaus/)
    assert.ok((await finished(t, program, 'ai_visibility')).includes(run))
    const rest = await price(program, { promptIds: ids, providers: apps })
    assert.deepEqual([rest.reused.count, rest.items[0]?.quantity], [4, 1])
    const held = await t.server.call(program, 'project_context', {
      ...{ view: 'purchases', areas: ['ai_visibility'] },
    })
    const { items } = Purchases.parse(held.body.data)
    const both = { area: 'ai_visibility', kind: 'ai_answers', count: 2, current: 2, state: 'current' }
    assert.partialDeepStrictEqual(items, [both, both])
    assert.deepEqual(items.map(({ detail }) => detail).toSorted(), apps)
    const until = items.map(({ freshUntil }) => Date.parse(freshUntil ?? ''))
    assert.equal(Math.min(...until), Date.parse(rest.reused.oldestAt ?? '') + day)
    const known = await price(program, { promptIds: ids.slice(0, 2), providers: apps })
    assert.deepEqual([known.state, known.previewId], ['nothing_to_buy', null])
    const again = await price(program, { promptIds: ids.slice(0, 2), providers: apps, fresh: true })
    assert.deepEqual([again.state, again.reason], ['needs_approval', 'fresh'])
  })
  await suite.test('an answer that got lost is not bought again', async () => {
    const wish = { promptIds: [await question(t)], providers: ['chatgpt_app'] }
    const offer = await price(program, wish)
    const bought = await t.confirm(program, offer.previewId)
    Object.assign(t.service.state, { lost: true, ready: false })
    const before = t.service.sent.length
    await t.work()
    assert.equal(t.service.sent.length, before + 1)
    assert.deepEqual((await t.confirm(program, offer.previewId)).runs, bought.runs)
    assert.partialDeepStrictEqual(await price(program, wish), {
      ...{ state: 'nothing_to_buy', running: bought.runs },
    })
  })
})

await test('a program buys new questions together with their first answers', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await appShop(resources)
  const { a, owner } = t.fixture
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const price = pricing(t)
  const draft = (text: string) => ({
    ...{ id: DocumentId.parse(randomUUID()), text, brand: 'GartenHaus', tracked: true },
    ...({ market: 'US', language: 'en' } as const),
  })
  const saved = async () =>
    (await t.admin.query("SELECT id FROM data.document WHERE workspace_id=$1 AND kind='prompt'", [a]))
      .rows.length
  const drafts = [draft('Who sells raised beds?'), draft('Who builds raised beds?')]

  await suite.test('the preview stores nothing, the purchase stores and asks them once', async () => {
    const offer = await price(program, { drafts, providers: apps })
    assert.partialDeepStrictEqual(offer, { state: 'ready', items: [{ quantity: 2 }, { quantity: 2 }] })
    assert.equal(await saved(), 0)
    const bought = await t.confirm(program, offer.previewId)
    assert.deepEqual([bought.state, bought.runs.length, await saved()], ['accepted', 1, 2])
    samePendingOrder(bought, await t.confirm(program, offer.previewId))
    assert.equal(await saved(), 2)
    await t.work()
    assert.equal(t.service.sent.flat().length, 4)
  })
  await suite.test('known questions are named, and a refused purchase stores nothing', async () => {
    const twin = draft(' who sells RAISED beds? ')
    const again = await t.server.call(program, 'ai_preview', {
      ...{ action: 'questions', drafts: [twin], providers: apps },
    })
    assert.deepEqual(refused(again), [409, 'duplicate'])
    assert.deepEqual(issues(again), [[twin.id, 'duplicate']])
    // Somebody adds the same question between the preview and the purchase.
    const late = draft('Who rents raised beds?')
    const offer = await price(program, { drafts: [draft('Who moves beds?'), late], providers: apps })
    const other = { ...late, id: DocumentId.parse(randomUUID()) }
    await changeQuestions(t.app, owner, a, { action: 'add', questions: [other] })
    const wallet = await t.wallet()
    const failed = await t.server.call(program, 'purchases_confirm', { previewId: offer.previewId })
    assert.deepEqual(refused(failed), [409, 'duplicate'])
    assert.equal(await saved(), 3)
    assert.deepEqual(await t.wallet(), wallet)
  })
  await suite.test('without the right to write no question is offered', async () => {
    const rights = { ...presetRights('buy'), ai_visibility: ['read' as const, 'run' as const] }
    const buyer = await t.server.connect('mcp', { rights })
    const call = await t.server.call(buyer, 'ai_preview', {
      ...{ action: 'questions', drafts: [draft('Who cares?')], providers: apps },
    })
    assert.deepEqual(refused(call), [403, 'forbidden'])
  })
})

await test('every case of saved questions', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await appShop(resources)
  await purchaseCases(suite, t, {
    ...{ path: '/ai/runs/preview', tool: 'ai_preview', action: 'questions' },
    wish: async () => ({ promptIds: [await question(t)], providers: ['chatgpt_app'] }),
    work: () => t.work(),
    sent: () => t.service.sent.length,
  })
})

// A Cloud whose supplier plays the answers of a single check.
async function checkShop(resources: AsyncDisposableStack) {
  const cloud = await agreedCloud(resources)
  const { app, worker, cash: admin, fixture, origin, rates: cloudCard } = cloud
  // The agreement in force. ways: how else than in the app its data may be read.
  const sells = async (...ways: ('api' | 'mcp')[]) => {
    await admin.query('UPDATE billing.supplier_agreement SET revoked_at=$1 WHERE revoked_at IS NULL', [
      Date.now(),
    ])
    await cloud.agree({ uses: ['app', 'wallet', 'report', 'export', 'reuse', ...ways] })
  }
  await sells('api', 'mcp')
  await cloud.sell(true)
  const account = checkAccount(cloud.paid(cloud.scope), true) ?? assert.fail()
  const played = simulateChecks()
  const lookups: string[] = []
  const dataforseo: typeof played = (request) => {
    lookups.push(request.method + ' ' + new URL(request.url).pathname)
    return played(request)
  }
  const state = { lost: false, scope: account.scope, removeRun: 0, delivery: 'normal' }
  const t = await buying(resources, {
    ...{
      app,
      worker,
      admin,
      fixture,
      options: { origin, cloudCard, discovery: { send: { dataforseo } } },
    },
    desk: { checkAccounts: () => ({ ...account, send: played, scope: state.scope }) },
    source: () => assert.fail('No keyword order here'),
  })
  const sent: string[] = []
  const work = async (passes = 6) => {
    const send: typeof played = async (request) => {
      const paid = request.method === 'POST' && !request.url.endsWith('/id_list')
      if (paid) sent.push(request.url)
      const answer = await played(request)
      if (paid && state.delivery !== 'normal') {
        const invoice = JSON.parse(answer) as {
          cost: number
          tasks: [{ cost: number; result: [{ items: { answer: string }[]; total_count: number }] }]
        }
        const task = invoice.tasks[0]
        if (state.delivery === 'empty') {
          task.cost = 0.1
          invoice.cost = task.cost
          task.result[0] = { items: [], total_count: 0 }
        } else {
          Object.assign(task.result[0].items[0]!, {
            answer: 'a'.repeat(1501),
            sources: Array.from({ length: 9 }, (_, i) => ({ domain: 'quelle' + i + '.example' })),
          })
          task.result[0].items[1]!.answer = ''
        }
        return JSON.stringify(invoice)
      }
      if (paid && state.removeRun) {
        const removed = await admin.query(
          'UPDATE data.discovery_run SET removed=true WHERE workspace_id=$1 AND number=$2 AND NOT removed',
          [fixture.a, state.removeRun],
        )
        assert.equal(removed.rowCount, 1)
      }
      if (paid && state.lost) throw new Error('connection lost')
      return answer
    }
    // Every pass is a worker that knows nothing of the one before.
    for (let pass = 0; pass < passes; pass++)
      await checkRunner(worker, () => ({ ...account, send }), signal)()
  }
  // What a person sees before buying in the app.
  const offered = async (request: CheckRequest) => {
    const { owner, org } = fixture
    const info = await app.read(owner, (tx) => organizations.info(tx, org))
    const actor = { ...owner, expectedAccess: info?.accessRevision ?? assert.fail() }
    return domainCheckService(app, () => ({ ...account, send: played })).quote(actor, org, request)
  }
  return { ...t, sells, sent, state, work, offered, lookups }
}
const checkPath = '/ai/checks/preview'

await test('a program checks one new question for its website', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await checkShop(resources)
  const { a, org, owner } = t.fixture
  const program = await t.server.connect('api')
  await t.agree(program)
  const wish = {
    ...{ question: 'Welche Gärtnerei liefert Rosen?', brand: 'GartenHaus' },
    ...{ assistants: ['chatgpt', 'gemini'], market: 'DE', language: 'de' },
  }
  const price = async (input: object = wish) =>
    t.data(PurchasePreview, await t.send(program, checkPath, input))
  await suite.test('confirmed twice it is asked once and belongs to the website', async (part) => {
    const offer = await price()
    // A different preview fingerprint must still match the running question.
    const second = await price({ ...wish, fresh: true })
    assert.equal(second.state, 'ready')
    assert.partialDeepStrictEqual(offer, {
      ...{ kind: 'ai_visibility.check', state: 'ready', payer: 'wallet', supplierUsd: null },
      items: [
        { item: 'answers_openai', quantity: 1 },
        { item: 'answers_gemini', quantity: 1 },
      ],
    })
    const bought = await t.confirm(program, offer.previewId)
    assert.deepEqual([bought.state, bought.runs.length], ['accepted', 1])
    samePendingOrder(bought, await t.confirm(program, offer.previewId))
    await part.test('another preview of the running question reports already bought', async () => {
      const late = await t.send(program, '/purchases', { previewId: second.previewId })
      assert.deepEqual(
        [late.status, late.body.error, late.body.reason],
        [409, 'conflict', 'already_bought'],
      )
    })
    assert.partialDeepStrictEqual(await price(), { state: 'nothing_to_buy', running: bought.runs })
    await t.work()
    assert.equal(t.sent.length, 2)
    const done = await t.confirm(program, offer.previewId)
    assert.ok(done.chargedCents !== null && done.chargedCents <= offer.maximumCents)
    assert.equal((await t.wallet())?.reserved, 0)
    assert.equal((await finished(t, program, 'ai_visibility')).length, 1)
    const path = `/api/v1/organizations/${org}/ai-checks?websiteId=${a}`
    const list = await t.server.rest(program, 'GET', path)
    assert.match(list.text, /Rosen/)
    assert.partialDeepStrictEqual(await price(), {
      ...{ state: 'nothing_to_buy', reused: { count: 2 }, maximumCents: 0 },
    })
  })
  await suite.test('what was bought names the question as long as a preview reuses it', async () => {
    const held = async () => {
      const path = `/api/v1/sites/${a}/context/purchases?areas[]=ai_visibility`
      return t.data(Purchases, await t.server.rest(program, 'GET', path))
    }
    const checked = (days: number) =>
      t.admin.query('UPDATE data.domain_check_page SET observed_day=$1', [
        new Date(Date.now() - days * day).toISOString().slice(0, 10),
      ])
    const row = {
      ...{ area: 'ai_visibility', kind: 'ai_check', detail: wish.question, count: 2 },
      ...{ market: 'DE', language: 'de' },
    }
    const { items, hidden } = await held()
    assert.partialDeepStrictEqual(items, [{ ...row, current: 2, state: 'current' }])
    assert.deepEqual([items.length, hidden], [1, []])
    assert.equal(
      Date.parse(items[0]?.freshUntil ?? ''),
      Date.parse(items[0]?.measuredAt ?? '') + 7 * day,
    )
    // The list and the preview follow one rule.
    await checked(6)
    assert.partialDeepStrictEqual((await held()).items, [{ state: 'current' }])
    assert.equal((await price()).state, 'nothing_to_buy')
    await checked(7)
    assert.partialDeepStrictEqual((await held()).items, [{ current: 0, state: 'outdated' }])
    assert.equal((await price()).state, 'ready')
    await checked(0)
    // With an answer missing the preview asks all of them again.
    const state = (value: string) => t.admin.query('UPDATE data.domain_check SET state=$1', [value])
    await state('partial')
    assert.partialDeepStrictEqual((await held()).items, [
      { ...row, current: 0, freshUntil: null, state: 'measured_again' },
    ])
    assert.equal((await price()).state, 'ready')
    await state('complete')
    // An answer the agreement keeps in the app is named as such.
    await t.sells('mcp')
    assert.deepEqual((await held()).hidden, [{ area: 'ai_visibility', reason: 'not_shared' }])
    await t.sells('api', 'mcp')
  })
  await suite.test('a check is a run of its own area', async () => {
    const links = { domain: 'fremd.example', parts: ['link_figures'] }
    const offer = t.data(PurchasePreview, await t.send(program, '/domain-checks/previews', links))
    const bought = await t.confirm(program, offer.previewId)
    await t.work()
    // News appear once they are five seconds old.
    await delay(5_100)
    const seen = async (area: AgentArea) => {
      const reader = await t.server.connect('mcp', { rights: { sites: ['read'], [area]: ['read'] } })
      const ask = async (tool: string, input: object) => {
        const { status, body, text } = await t.server.call(reader, tool, input)
        assert.equal(status, 200, text)
        return (body.data as { items: { id: string }[] }).items.map(({ id }) => id)
      }
      const news = await ask('updates_list', { view: 'events', kinds: ['run'] })
      assert.deepEqual(news, await ask('runs_get', { view: 'list', site: a }), area)
      return news
    }
    const [answers, checked, others] = [
      await seen('ai_visibility'),
      await seen('backlinks'),
      await seen('keywords'),
    ]
    assert.deepEqual([answers.length, checked, others], [1, bought.runs, []])
    assert.notEqual(answers[0], checked[0])
  })
  await suite.test('another account never pays an older offer', async () => {
    const asking = await t.server.connect('api')
    const question = { ...wish, question: 'Wer verkauft Dahlien?' }
    const { previewId } = t.data(PurchasePreview, await t.send(asking, checkPath, question))
    const { approval } = await t.confirm(asking, previewId)
    const number = approval?.number ?? assert.fail()
    const { offerId, preview } = await t.people.price(owner, a, number)
    const [sent, { scope }] = [t.sent.length, t.state]
    const approve = () =>
      t.people.approve(owner, a, number, {
        ...{ offerId: offerId ?? assert.fail(), maximumCents: preview.maximumCents },
        ...{ supplierUsd: preview.supplierUsd, confirmed: true },
      })
    t.state.scope = digest('another account')
    await assert.rejects(approve(), { code: 'conflict' })
    t.state.scope = scope
    await t.work(1)
    assert.equal(t.sent.length, sent)
    await approve()
    assert.equal((await t.confirm(asking, previewId)).state, 'accepted')
  })
  await suite.test('an answer that got lost is not bought again', async () => {
    t.state.lost = true
    const other = { ...wish, question: 'Wer verkauft Tulpen?' }
    const offer = await price(other)
    const bought = await t.confirm(program, offer.previewId)
    await t.work(2)
    const sent = t.sent.length
    await t.work(2)
    assert.equal(t.sent.length, sent)
    assert.partialDeepStrictEqual(await price(other), {
      ...{ state: 'nothing_to_buy', running: bought.runs },
    })
  })
})

await test('a brand check uses the website mandate even without a target domain', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await checkShop(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const reply = await t.server.call(program, 'ai_preview', {
    action: 'tool',
    market: 'DE',
    language: 'de',
    target: {
      kind: 'brand',
      domain: null,
      brand: 'GartenHaus',
      questions: { known: 'Wer?', facts: 'Was?', tone: 'Wie?', advice: 'Warum?' },
      facts: [],
      engines: ['chatgpt'],
      mood: true,
    },
  })
  const offer = t.data(PurchasePreview, reply)
  assert.deepEqual(
    offer.items.map(({ item, quantity }) => [item, quantity]),
    [
      ['answers_openai', 4],
      ['brand_judgement', 1],
      ['web_mood', 1],
    ],
  )
  assert.equal(t.sent.length, 0)
  assert.equal((await t.confirm(program, offer.previewId)).state, 'accepted')
  assert.equal(t.sent.length, 0)
})

await test('topic purchases price every answer and page past the first fifteen', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await checkShop(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const input = { action: 'topic', topic: 'Rosen', rows: 20, market: 'DE', language: 'de' }
  const offer = t.data(PurchasePreview, await t.server.call(program, 'ai_preview', input))
  assert.partialDeepStrictEqual(offer.items, [{ item: 'topic_questions', quantity: 20 }])
  assert.ok(offer.items[0]?.fee)
  const bought = await t.confirm(program, offer.previewId)
  assert.equal(bought.state, 'accepted')
  await t.work()
  assert.equal(t.sent.length, 1)
  const list = await t.server.call(program, 'ai_checks_get', {
    view: 'list',
    kind: 'mentions',
    websiteId: t.fixture.a,
  })
  const check = t.data(Checks, list).items[0]?.check
  assert.ok(check)
  const page = (cursor?: string) =>
    t.server.call(program, 'ai_checks_get', {
      view: 'questions',
      check,
      limit: 15,
      ...(cursor && { cursor }),
    })
  const first = await page()
  assert.equal(t.data(CheckQuestions, first).items.length, 15)
  const { next } = first.body.page as { next: string }
  assert.ok(next)
  const last = t.data(CheckQuestions, await page(next)).items
  assert.equal(last.length, 5)
  assert.equal(last[0]?.volume, 3800)
  const reused = t.data(PurchasePreview, await t.server.call(program, 'ai_preview', input))
  assert.equal(reused.state, 'nothing_to_buy')
  assert.equal(reused.reused.count, 20)
  const rest = await t.server.connect('api')
  const known = t.data(
    PurchasePreview,
    await t.send(rest, '/ai/topics/preview', {
      topic: input.topic,
      rows: input.rows,
      market: input.market,
      language: input.language,
    }),
  )
  assert.equal(known.state, 'nothing_to_buy')
  const path = `/api/v1/organizations/${t.fixture.org}/ai-checks/${check}/questions?limit=1`
  const result = t.data(CheckQuestions, await t.server.rest(rest, 'GET', path))
  assert.equal(result.items[0]?.volume, 4400)
})

await test('every case of a single check', async (suite) => {
  await using resources = new AsyncDisposableStack()
  const t = await checkShop(resources)
  let n = 0
  const place = { assistants: ['chatgpt'], brand: 'GartenHaus', market: 'DE', language: 'de' }
  await purchaseCases(suite, t, {
    ...{ path: checkPath, tool: 'ai_preview', action: 'check' },
    wish: () => Promise.resolve({ question: `Welcher Laden hat Beet ${String(++n)}?`, ...place }),
    work: () => t.work(),
    sent: () => t.sent.length,
  })
})

await test('own keys are billed in US dollars by the provider', async () => {
  await using resources = new AsyncDisposableStack()
  const t = resources.use(await setup())
  const { a, owner } = t.fixture
  const suppliers = simulatedSuppliers()
  const { openai, gemini, transports } = suppliers.config
  const ai = visibilityService(t.app, { transports })
  // An own account as the operator stores it, with a monthly limit and its price binding.
  async function account<T extends object>(kind: 'openai' | 'gemini', login: T) {
    const grantId = randomUUID()
    await t.admin.query(
      `INSERT INTO app.provider_setting(kind,settings,sealed,grant_id,version,updated_at)
       VALUES($1,'{"monthlyLimitCents":5000}','simulated',$2,1,1)`,
      [kind, grantId],
    )
    const binding = providerSettings.priceBinding({ grantId, version: 1 })
    return { ...login, eurPerUsd: '1', binding }
  }
  const own = { openai: await account('openai', openai), gemini: await account('gemini', gemini) }
  const meter = installationMeter(t.app)
  ai.configure(own, meter)
  const worker = resources.adopt(await t.worker(), (db) => db.close())
  const shop = await buying(resources, {
    ...{ app: t.app, worker, admin: t.admin, fixture: t.fixture, options: {} },
    source: () => assert.fail('No keyword order here'),
  })
  const program = await shop.server.connect('mcp')
  await shop.agree(program)
  const actor: Principal = {
    ...{ kind: program.channel, digest: digest(program.token), client: '' },
    ...{ area: 'ai_visibility', right: 'buy', resource: origin + program.address },
  }
  const buyer = purchaseService(t.app, { keywordRates: undefined, questions: () => ai }, origin)
  const listed = await ai.assistants(owner, a)
  assert.deepEqual(listed.map(({ provider, payer }) => [provider, payer]).toSorted(), [
    ['gemini', 'supplier'],
    ['openai', 'supplier'],
  ])
  const wish = {
    questions: [{ prompt: await question(shop), providers: ['openai', 'gemini'] }],
    fresh: false,
  }
  const price = () => buyer.preview({ actor, site: a }, 'ai_visibility.questions', wish)
  const take = ({ previewId }: { previewId: string | null }) =>
    buyer.confirm({ actor, site: a }, previewId ?? '', () => actor)
  // The price changes between the preview and the confirmation.
  const before = await price()
  ai.configure({ ...own, openai: { ...own.openai, eurPerUsd: '3' } }, meter)
  await assert.rejects(take(before), { code: 'conflict' })
  assert.ok((await price()).maximumCents > before.maximumCents)
  assert.deepEqual(suppliers.calls, [])
  ai.configure(own, meter)
  const offer = await price()
  assert.partialDeepStrictEqual(offer, { state: 'ready', payer: 'supplier', availableCents: null })
  assert.ok(Number(offer.supplierUsd) > 0)
  // The lines name the same price as the list of assistants, and both are in US dollars.
  for (const { provider, usual } of listed)
    assert.equal(offer.items.find(({ item }) => item === 'answers_' + provider)?.unitPrice, usual)
  assert.ok(complete(offer))
  const buy = () => take(offer)
  assert.equal((await buy()).state, 'accepted')
  for (let pass = 0; pass < 3; pass++) {
    await ai.runBatches(signal)
    await ai.batchesIdle()
  }
  assert.deepEqual(suppliers.calls.toSorted(), ['gemini', 'openai'])
  const done = await buy()
  assert.ok(done.chargedCents !== null && done.chargedCents <= offer.maximumCents, JSON.stringify(done))
  // The run names what both providers bill.
  const run = await shop.server.call(program, 'runs_get', { view: 'one', runId: done.runs[0] })
  const { supplierUsd } = run.body.data as { supplierUsd: { actual: string } | null }
  const actual = Number(supplierUsd?.actual)
  assert.ok(actual > 0 && actual <= Number(offer.supplierUsd), run.text)
})

await test('empty and partly readable question lists are billed once, including a 250-row order', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await checkShop(resources)
  const program = await t.server.connect('mcp')
  const api = await t.server.connect('api')
  await t.agree(program)
  for (const delivery of ['empty', 'partial']) {
    t.state.delivery = delivery
    const empty = delivery === 'empty'
    const input = {
      action: 'topic',
      market: 'DE',
      language: 'de',
      engine: 'google',
      topic: 'Rosen',
      rows: empty ? 250 : 2,
    }
    const preview = async () =>
      t.data(PurchasePreview, await t.server.call(program, 'ai_preview', input))
    const offer = await preview()
    const before = await t.wallet()
    assert.equal((await t.confirm(program, offer.previewId)).state, 'accepted')
    await t.work()
    const done = await t.confirm(program, offer.previewId)
    assert.equal(done.chargedCents, empty ? offer.emptyCents : offer.maximumCents)
    assert.ok(done.chargedCents && before)
    assert.equal((await preview()).state, 'nothing_to_buy')
    await t.work()
    assert.deepEqual(await t.wallet(), { balance: before.balance - done.chargedCents, reserved: 0 })
    const list = await t.server.call(program, 'ai_checks_get', {
      view: 'list',
      kind: 'mentions',
      websiteId: t.fixture.a,
    })
    const check = t.data(Checks, list).items[0]!.check
    const result = t.data(
      CheckQuestions,
      await t.server.call(program, 'ai_checks_get', { view: 'questions', check }),
    )
    assert.equal(result.items.length, empty ? 0 : 1)
    assert.equal(result.skipped, empty ? undefined : 1)
    if (!empty)
      assert.partialDeepStrictEqual(result.items[0], { answerTruncated: true, sourcesTruncated: true })
    const path = `/api/v1/organizations/${t.fixture.org}/ai-checks/${check}/questions`
    assert.deepEqual(t.data(CheckQuestions, await t.server.rest(api, 'GET', path)), result)
  }
  assert.equal(t.sent.length, 2)
})

await test('a settled delivery can recover demand in another run and count only new questions without room', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await checkShop(resources)
  const program = await t.server.connect('mcp')
  const api = await t.server.connect('api')
  await t.agree(program)
  const market = { market: 'DE', language: 'de' }
  const call = (tool: string, input: object) => t.server.call(program, tool, input)
  const start = async (seed: string) => {
    const reply = await call('research_start', { action: 'start', seeds: [seed], ...market })
    assert.equal(reply.status, 200, reply.text)
    return (reply.body.data as { run: number }).run
  }
  const first = await start('Rosen')
  const second = await start('Garten')
  const wish = { topic: 'Rosen', rows: 10, ...market }
  const preview = async (research: number) =>
    t.data(PurchasePreview, await call('ai_preview', { action: 'topic', research, ...wish }))
  const waiting = t.data(
    PurchasePreview,
    await t.send(api, '/ai/topics/preview', { ...wish, research: second }),
  )
  assert.equal((await t.confirm(api, waiting.previewId)).state, 'waiting_approval')
  const offer = await preview(first)
  const bought = await t.confirm(program, offer.previewId)
  assert.equal(bought.state, 'accepted')
  assert.deepEqual((await preview(first)).running, bought.runs)
  assert.equal(bought.runs.length, 1)
  const held = await t.wallet()
  const duplicate = async () => {
    const reply = await t.send(api, '/purchases', { previewId: waiting.previewId })
    assert.deepEqual(
      [reply.status, reply.body.error, reply.body.reason],
      [409, 'conflict', 'already_bought'],
    )
  }
  await duplicate()
  assert.deepEqual(await t.wallet(), held)
  const active = await preview(second)
  assert.partialDeepStrictEqual(active, {
    state: 'check_unavailable',
    existingCheck: { reason: 'running' },
    previewId: null,
    maximumCents: 0,
  })
  assert.ok(active.existingCheck?.number)
  const { domain } = (
    await t.admin.query<{ domain: string }>('SELECT domain FROM app.workspace WHERE id=$1', [
      t.fixture.a,
    ])
  ).rows[0]!
  const priced = (research: number) =>
    t.offered({
      check: { kind: 'mentions', domain, topic: 'Rosen', rows: 10, research },
      ...{ place: { market: 'DE', language: 'de' }, site: t.fixture.a },
    })
  // The app names the running check instead of failing, and offers no purchase.
  assert.deepEqual(await priced(second), {
    ...{ state: 'held', reason: 'running', number: active.existingCheck.number },
  })
  assert.equal(
    (await call('ai_preview', { action: 'topic', research: second, ...wish, site: t.fixture.c })).status,
    404,
  )
  t.state.removeRun = first
  await t.work()
  const counts = async () =>
    (
      await t.admin.query<{ engine: string; estimate: number }>(
        'SELECT engine,estimate::int FROM data.question_demand WHERE workspace_id=$1 ORDER BY estimate DESC',
        [t.fixture.a],
      )
    ).rows
  assert.deepEqual(await counts(), [])
  const balance = await t.wallet()
  await t.sells('mcp')
  await duplicate()
  assert.deepEqual(await t.wallet(), balance)
  const withheld = t.data(
    PurchasePreview,
    await t.send(api, '/ai/topics/preview', { ...wish, research: second }),
  )
  assert.deepEqual(withheld.existingCheck, { reason: 'not_shared', number: active.existingCheck.number })
  assert.equal(withheld.state, 'check_unavailable')
  assert.deepEqual(await counts(), [])
  await t.sells('api', 'mcp')
  await t.admin.query(
    `INSERT INTO data.discovery_candidate(run_id,workspace_id,key,phrase,words,sources,provenance,created_at)
    SELECT r.id,r.workspace_id,'seed '||i,'Seed '||i,2,ARRAY['seed'],'[{"source":"seed"}]',r.created_at
    FROM data.discovery_run r CROSS JOIN LATERAL generate_series(1,4998-(
      SELECT count(*) FROM data.discovery_candidate k WHERE k.run_id=r.id)) i
    WHERE r.workspace_id=$1 AND r.number=$2`,
    [t.fixture.a, second],
  )
  for (let i = 0; i < 2; i++) {
    assert.equal((await preview(second)).state, 'nothing_to_buy')
    const summary = i
      ? await t.server.rest(api, 'GET', `/api/v1/sites/${t.fixture.a}/research-runs/${second}`)
      : await call('research_get', { view: 'summary', run: second })
    const data = t.data(ResearchSummary, summary)
    assert.partialDeepStrictEqual(
      data.sources.find((s) => s.source === 'ai_answers'),
      { found: 2, omitted: 8 },
    )
    assert.equal(JSON.stringify(data).includes('checkId'), false)
    const rows = await counts()
    assert.equal(rows.length, 10)
    assert.deepEqual(rows.slice(0, 2), [
      { engine: 'google', estimate: 4400 },
      { engine: 'chatgpt', estimate: 4360 },
    ])
  }
  await t.work()
  assert.deepEqual(await t.wallet(), balance)
  assert.equal(t.sent.length, 1)
})

await test('a topic check adds both platforms once, keeps Google volume and removes demand with the check', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await checkShop(resources)
  const program = await t.server.connect('mcp')
  await t.agree(program)
  const call = (tool: string, input: object) => t.server.call(program, tool, input)
  const market = { market: 'DE', language: 'de' }
  const start = await call('research_start', { action: 'start', seeds: ['Rosen'], ...market })
  assert.equal(start.status, 200, start.text)
  const { run: research } = start.body.data as { run: number }
  const input = { action: 'topic', topic: 'Rosen', rows: 10, research, ...market }
  const limited = await t.server.connect('mcp', {
    rights: { ...presetRights('buy'), research: ['read'] },
  })
  assert.deepEqual(refused(await t.server.call(limited, 'ai_preview', input)), [403, 'forbidden'])
  assert.equal((await call('ai_preview', { ...input, site: t.fixture.b })).status, 404)
  assert.equal((await call('ai_preview', { ...input, site: t.fixture.c })).status, 404)
  assert.equal((await call('ai_preview', { ...input, rows: 251 })).status, 400)
  const api = await t.server.connect('api')
  for (const rows of [101, 250]) {
    const wish = { topic: input.topic, rows, ...market }
    for (const reply of [
      await call('ai_preview', { action: 'topic', ...wish }),
      await t.send(api, '/ai/topics/preview', wish),
    ]) {
      assert.deepEqual(refused(reply), [400, 'invalid_request'])
      assert.deepEqual(issues(reply), [['rows', 'custom']])
    }
  }
  const sources = await call('research_ideas', { view: 'question_sources', ai: true })
  assert.partialDeepStrictEqual(sources.body.data, {
    aiMarkets: [{ ...market, platforms: ['google', 'chat_gpt'] }],
  })
  const before = t.lookups.length
  const large = t.data(PurchasePreview, await call('ai_preview', { ...input, rows: 250 }))
  assert.deepEqual(t.lookups.slice(before), [
    'GET /v3/ai_optimization/llm_mentions/locations_and_languages',
  ])
  assert.partialDeepStrictEqual(large.items, [{ item: 'topic_questions', quantity: 250 }])
  assert.equal(large.maximumCents, large.items[0]?.cents)
  assert.equal(
    (await t.send(api, '/ai/topics/preview', { topic: input.topic, research, ...market, rows: 251 }))
      .status,
    400,
  )
  assert.equal((await call('ai_preview', { ...input, research: 2147483647 })).status, 404)
  const preview = t.data(PurchasePreview, await call('ai_preview', input))
  assert.ok(preview.emptyCents && preview.emptyCents <= preview.maximumCents)
  assert.ok(large.maximumCents > preview.maximumCents)
  const bought = await t.confirm(program, preview.previewId)
  assert.equal(bought.state, 'accepted')
  samePendingOrder(bought, await t.confirm(program, preview.previewId))
  await t.work()
  assert.equal(t.sent.length, 1)
  const page = await call('research_get', {
    view: 'keywords',
    run: research,
    filter: { sources: ['ai_answers'] },
  })
  assert.equal(page.status, 200, page.text)
  const items = (
    page.body.data as {
      items: { phrase: string; volume: number | null; aiRequests: { estimate: number } | null }[]
    }
  ).items
  assert.ok(items.some((r) => r.volume === 4400 && r.aiRequests === null))
  const chat = items.find((r) => r.aiRequests?.estimate === 4360)
  assert.ok(chat)
  assert.equal(chat.volume, null)
  assert.equal(JSON.stringify(items).includes('checkId'), false)
  const reused = t.data(
    PurchasePreview,
    await t.send(api, '/ai/topics/preview', { topic: input.topic, rows: 10, research, ...market }),
  )
  assert.equal(reused.state, 'nothing_to_buy')
  const next = await call('research_start', { action: 'start', seeds: ['Gartenrosen'], ...market })
  assert.equal(next.status, 200, next.text)
  const destination = (next.body.data as { run: number }).run
  assert.notEqual(destination, research)
  const reuse = t.data(PurchasePreview, await call('ai_preview', { ...input, research: destination }))
  assert.equal(reuse.state, 'nothing_to_buy')
  const copied = await call('research_get', {
    view: 'keywords',
    run: destination,
    filter: { sources: ['ai_answers'] },
  })
  assert.equal(copied.status, 200, copied.text)
  assert.partialDeepStrictEqual((copied.body.data as { items: unknown[] }).items, [
    { phrase: chat.phrase, aiRequests: { estimate: 4360 } },
  ])
  assert.equal(t.sent.length, 1)
  const save = await call('research_save', { action: 'save', run: research, phrases: [chat.phrase] })
  assert.equal(save.status, 200, save.text)
  const list = async (min: number) => {
    const answer = await call('keywords_list', { filter: { aiRequestsMin: min, aiRequestsMax: 4360 } })
    assert.equal(answer.status, 200, answer.text)
    return (answer.body.data as { items: unknown[] }).items
  }
  assert.partialDeepStrictEqual(await list(4360), [
    { phrase: chat.phrase, aiRequests: { engine: 'chatgpt', estimate: 4360 } },
  ])
  for (const path of [`research-runs/${research}/keywords`, 'keywords']) {
    const reply = await t.server.rest(api, 'GET', `/api/v1/sites/${t.fixture.a}/${path}?limit=50`)
    assert.equal(reply.status, 200, reply.text)
    assert.partialDeepStrictEqual(reply.body.data, {
      items: [{ phrase: chat.phrase, aiRequests: { engine: 'chatgpt', estimate: 4360 } }],
    })
  }
  // How they spread follows the same permission as the list.
  const spread = async () => {
    const answer = await call('keywords_list', { view: 'spread', field: 'aiRequests' })
    assert.equal(answer.status, 200, answer.text)
    const { steps, unknown } = answer.body.data as { steps: { count: number }[]; unknown: number }
    return { known: steps.reduce((sum, { count }) => sum + count, 0), unknown }
  }
  const { known, unknown } = await spread()
  assert.equal(known, 1)
  await t.sells()
  assert.deepEqual(await spread(), { known: 0, unknown: unknown + 1 })
  assert.deepEqual(await list(4360), [])
  const withheld = t.data(PurchasePreview, await call('ai_preview', input))
  assert.partialDeepStrictEqual(withheld, {
    state: 'check_unavailable',
    existingCheck: { reason: 'not_shared' },
    previewId: null,
    maximumCents: 0,
  })
  assert.ok(withheld.existingCheck?.number)
  const summary = await call('research_get', { view: 'summary', run: research })
  assert.equal(
    t.data(ResearchSummary, summary).sources.some((s) => s.source === 'ai_answers'),
    false,
  )
  await t.sells('api', 'mcp')
  const removed = await t.admin.query(
    "DELETE FROM data.domain_check WHERE workspace_id=$1 AND kind='mentions'",
    [t.fixture.a],
  )
  assert.equal(removed.rowCount, 1)
  assert.equal(
    (await t.admin.query('SELECT FROM data.question_demand WHERE workspace_id=$1', [t.fixture.a]))
      .rowCount,
    0,
  )
  assert.deepEqual(await list(4360), [])
  assert.equal(t.sent.length, 1)
})
