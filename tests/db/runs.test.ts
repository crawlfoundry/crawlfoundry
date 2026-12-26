// One list and one way to stop for everything that runs (runs.sql, core/runs.ts).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { AgentRunId } from '@crawlfoundry/contracts/agents'
import { AreaGridConfig } from '@crawlfoundry/contracts/documents'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { RunPage } from '@crawlfoundry/contracts/runs'
import {
  buyMarket,
  exportService,
  exportSources,
  quoteMarket,
  runService,
  startAudit,
} from '@crawlfoundry/core'
import { platformModels, schedulePass, type ModelGateway } from '@crawlfoundry/core/agent-loop'
import { agents } from '@crawlfoundry/database'
import { pricing, schedulerStore } from '../../apps/worker/src/agent/store.ts'
import { aiCheck } from '../capabilities/ai-visibility.ts'
import { setup, standard } from '../setup.ts'
import { directTaskFixture } from './agent-direct-fixture.ts'
import { selfhost, single } from './area-run-fixture.ts'
import { shop } from './domain-checks-shop.ts'
import { code, world } from './keyword-discovery-fixture.ts'
import { market, marketSupplier } from './market-channel-fixture.ts'
import { appRuns } from './visibility-app-runs.ts'

await test('crawls and research share one list, their own rules and one way to stop', async (suite) => {
  await using t = await setup()
  const { a, b, org, foreignOrg, owner, editor, reader, other } = t.fixture
  const runs = runService(t.app)
  await using w = await world(t)
  await w.start()
  const quote = await w.discovery.quote(owner, a, 1, { kind: 'metrics' })
  const { id: order } = await w.confirm(owner, a, 1, quote)
  const crawl = async (site: typeof a) =>
    (await startAudit(t.app, owner, site, randomUUID(), standard)).operationId
  const crawls = [await crawl(a), await crawl(a), await crawl(b)] as const

  await suite.test('newest first, page by page, across websites', async () => {
    const all = RunPage.parse(await runs.organization.list(owner, org))
    assert.deepEqual(
      all.items.map((run) => run.id).filter((id) => [order, ...crawls].some((known) => known === id)),
      [...crawls.toReversed(), order],
    )
    const seen = []
    let cursor: string | undefined
    do {
      const page = await runs.organization.list(owner, org, { limit: 2, ...(cursor && { cursor }) })
      assert.ok(page.items.length <= 2)
      seen.push(...page.items)
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    assert.deepEqual(
      seen.map((run) => run.id),
      all.items.map((run) => run.id),
    )
    const own = await runs.list(owner, a, { kinds: ['audit'], states: ['queued'] })
    assert.deepEqual(
      own.items.map((run) => run.id),
      crawls.slice(0, 2).toReversed(),
    )
    assert.deepEqual((await runs.list(owner, a, { origin: 'schedule' })).items, [])
    const named = await runs.organization.list(owner, org, { q: 'kaffeemaschine' })
    assert.ok(named.items.some((run) => run.id === order))
    assert.ok(named.items.every((run) => run.subject === 'Kaffeemaschine'))
  })

  await suite.test('the list becomes a file with the same filters', async () => {
    const files = exportService(t.app, exportSources(t.app)).organization
    const read = async (format: 'csv' | 'json', filter: Record<string, unknown>) => {
      const { id, rows } = await files.create(owner, org, { kind: 'automation.runs', format, filter })
      const { body } = await files.open(owner, org, id)
      const parts = []
      for await (const part of body) parts.push(part)
      return { rows, text: Buffer.concat(parts).toString('utf8') }
    }
    const { rows, text } = await read('csv', { sites: [a] })
    assert.equal(rows, (await runs.list(owner, a)).items.length)
    assert.match(text, /^\uFEFF"id","kind","subject","site_id","state",/)
    assert.ok(text.includes(`"${order}","discovery","Kaffeemaschine","${a}","queued",`))
    const json = await read('json', { q: 'Kaffeemaschine' })
    const found = (await runs.organization.list(owner, org, { q: 'Kaffeemaschine' })).items
    assert.deepEqual(JSON.parse(json.text), found)
    const input = { kind: 'automation.runs', filter: { limit: 5 } }
    assert.equal(await code(() => files.create(owner, org, input)), 'invalid_request')
    assert.equal(
      await code(() => files.create(owner, foreignOrg, { kind: 'automation.runs' })),
      'forbidden',
    )
  })

  await suite.test('a waiting purchase says what it may cost and when to look again', async () => {
    const run = await runs.get(owner, a, order)
    assert.partialDeepStrictEqual(run, {
      kind: 'discovery',
      state: 'queued',
      workspaceId: a,
      subject: 'Kaffeemaschine',
      number: 1,
      mine: true,
      finishedAt: null,
      cost: { maximumCents: quote.maximumCents, chargedCents: null, reservedCents: quote.maximumCents },
      next: { action: 'wait', afterSeconds: 30 },
      cancellable: true,
    })
    assert.equal((await runs.get(reader, a, order)).cancellable, false)
  })

  await suite.test('strangers see and stop nothing', async () => {
    assert.notEqual(await code(() => runs.get(other, a, order)), 'ok')
    assert.equal(await code(() => runs.get(owner, b, order)), 'not_found')
    assert.equal(await code(() => runs.organization.list(owner, foreignOrg)), 'not_found')
    assert.equal(await code(() => runs.organization.get(other, foreignOrg, order)), 'not_found')
    assert.equal(
      await code(() => runs.organization.list(owner, org, { sites: [t.fixture.c] })),
      'not_found',
    )
    assert.equal(await code(() => runs.cancel(reader, a, order)), 'forbidden')
    assert.equal(await code(() => runs.cancel(editor, a, order)), 'forbidden')
  })

  await suite.test('stopping releases what was reserved and repeats without effect', async () => {
    const stopped = await runs.organization.cancel(owner, org, order)
    assert.partialDeepStrictEqual(stopped, {
      state: 'cancelled',
      cost: { chargedCents: 0, reservedCents: 0 },
      next: { action: 'none', afterSeconds: null },
      cancellable: false,
    })
    assert.deepEqual(await runs.cancel(owner, a, order), stopped)
    const posts = w.posts()
    await w.drain()
    assert.equal(w.posts(), posts)
    const stopping = await runs.cancel(owner, a, crawls[0])
    assert.ok(stopping.state === 'cancelled' || stopping.stopping)
    assert.deepEqual(await runs.cancel(owner, a, crawls[0]), stopping)
  })
})

await test('a check of a domain belongs to the organization and stops there', async () => {
  await using resources = new AsyncDisposableStack()
  const s = await shop(resources)
  const { owner, editor, reader, other, org, a } = s.t.fixture
  const runs = runService(s.t.app)
  const quote = await s.quote()
  await s.accept(quote.id)
  await s.receive((await s.send(quote.id, 1)).id)
  const [run] = (await runs.organization.list(owner, org)).items
  assert.ok(run)
  assert.partialDeepStrictEqual(run, {
    kind: 'domainCheck',
    state: 'running',
    workspaceId: null,
    subject: 'fremd.example',
    number: 1,
    cost: { maximumCents: 25, chargedCents: null, reservedCents: 25 },
    cancellable: true,
  })
  assert.deepEqual((await runs.list(owner, a)).items, [])
  assert.equal(await code(() => runs.organization.get(other, org, run.id)), 'not_found')
  // Who works on single websites does not see the checks of the organization.
  assert.equal(await code(() => runs.organization.get(editor, org, run.id)), 'not_found')
  await s.admin("UPDATE app.membership SET scope='all' WHERE organization_id=$1", [org])
  assert.equal((await runs.organization.get(editor, org, run.id)).cancellable, false)
  for (const who of [reader, editor])
    assert.equal(await code(() => runs.organization.cancel(who, org, run.id)), 'forbidden')
  for (let i = 0; i < 2; i++)
    assert.partialDeepStrictEqual(await runs.organization.cancel(owner, org, run.id), {
      state: 'running',
      cancellable: false,
      stopping: true,
    })
  // Nothing more is sent, the delivered part is paid once.
  assert.notEqual((await s.send(quote.id, 2)).state, 'send')
  await s.settle(quote.id, 'partial', 'stopped')
  assert.partialDeepStrictEqual(await runs.organization.get(owner, org, run.id), {
    state: 'partial',
    cost: { chargedCents: 9, reservedCents: 0 },
    stopping: false,
  })
})

await test('a purchase of domain data keeps its own rules', async () => {
  await using t = await setup()
  const { a, org, owner, editor } = t.fixture
  await t.admin.query(
    "INSERT INTO billing.budget VALUES(gen_random_uuid(),'workspace',$1,'cents','daily',500)",
    [a],
  )
  await t.admin.query('UPDATE app.customer SET name=id::text WHERE organization_id=$1', [org])
  const config = marketSupplier(t, a)
  const today = new Date().toISOString().slice(0, 10)
  const selection = MarketSelection.parse({
    ...{ kind: 'domainSnapshot', domain: 'shop.example', from: today, to: today, page: 1, market },
  })
  const { id, priceVersion, maximumCents, pricing } = await quoteMarket(
    t.app,
    owner,
    a,
    { selection, refresh: true },
    config,
  )
  const consent = { id, priceVersion, maximumCents, confirmed: true as const }
  await buyMarket(t.app, owner, a, { ...consent, externalUsd: pricing?.externalUsd }, config)
  const runs = runService(t.app)
  const [run] = (await runs.list(owner, a)).items
  assert.ok(run)
  assert.partialDeepStrictEqual(run, {
    id,
    kind: 'domainSnapshot',
    state: 'queued',
    subject: 'shop.example',
    cost: { maximumCents, chargedCents: null, reservedCents: maximumCents },
    next: { action: 'wait', afterSeconds: 15 },
    cancellable: true,
  })
  assert.equal(await code(() => runs.cancel(editor, a, id)), 'forbidden')
  assert.partialDeepStrictEqual(await runs.cancel(owner, a, id), {
    state: 'cancelled',
    cost: { chargedCents: 0, reservedCents: 0 },
    cancellable: false,
  })
})

await test('a stopped grid measurement collects what was sent and buys nothing more', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const runs = runService(t.app)
  const keywords = ['one', 'two', 'three', 'four', 'five', 'six', 'seven']
  const id = await t.start(AreaGridConfig.parse({ ...single, keywords }))
  await t.tick(3)
  const [run] = (await runs.list(t.owner, t.a, { kinds: ['area'] })).items
  assert.ok(run)
  assert.partialDeepStrictEqual(run, {
    state: 'running',
    scheduleId: id,
    origin: 'schedule',
    subject: 'Berlin Mitte',
    parts: { done: 0, total: 63 },
    cancellable: true,
  })
  assert.deepEqual((await runs.list(t.owner, t.a, { scheduleId: id })).items, [run])
  // Only who manages the website sees its schedules.
  assert.equal(await code(() => runs.cancel(t.editor, t.a, run.id)), 'not_found')
  assert.partialDeepStrictEqual(await runs.cancel(t.owner, t.a, run.id), {
    state: 'running',
    stopping: true,
    cancellable: false,
  })
  await runs.cancel(t.owner, t.a, run.id)
  t.supplier.ready = true
  await t.tick(5)
  assert.equal(t.supplier.posts, 3)
  const done = await runs.get(t.owner, t.a, run.id)
  assert.partialDeepStrictEqual(done, {
    state: 'partial',
    parts: { done: 27, total: 63 },
    reason: 'cancelled',
    cost: { chargedCents: 2, reservedCents: 0 },
    stopping: false,
    next: { action: 'order_missing' },
  })
  // The schedule itself goes on as agreed.
  const plan = await t.plan(id)
  assert.deepEqual([plan.state, plan.reason, plan.admitted], ['active', null, 1])
  assert.deepEqual(await runs.cancel(t.owner, t.a, run.id), done)
})

await test('stopping a run of AI questions keeps back the ones that were not asked yet', async () => {
  await using t = await setup()
  await using cleanup = new AsyncDisposableStack()
  const ai = await appRuns(t, cleanup)
  const runs = runService(t.app)
  const { a, owner } = t.fixture
  const questions = [await ai.question('Wer baut Hochbeete?'), await ai.question('Was kostet ein Beet?')]
  const newest = async () => (await runs.list(owner, a, { kinds: ['visibility'] })).items[0]!

  await ai.start(questions, 'chatgpt_app')
  const waiting = await newest()
  assert.partialDeepStrictEqual(waiting, {
    state: 'running',
    parts: { done: 0, total: 2 },
    cancellable: true,
  })
  assert.equal(await code(() => runs.cancel(t.fixture.editor, a, waiting.id)), 'forbidden')
  await runs.cancel(owner, a, waiting.id)
  await ai.settle()
  await ai.pass()
  await ai.settle()
  assert.equal(ai.service.sent.length, 0)
  const stopped = await newest()
  assert.partialDeepStrictEqual(stopped, {
    state: 'cancelled',
    reason: 'cancelled',
    cost: { chargedCents: 0, reservedCents: 0 },
  })
  assert.deepEqual(await runs.cancel(owner, a, waiting.id), stopped)

  // Once the order is with the supplier there is nothing left to keep back.
  await ai.start(questions, 'chatgpt_app')
  await ai.settle()
  await ai.pass()
  const sent = await newest()
  assert.equal(sent.cancellable, false)
  await assert.rejects(runs.cancel(owner, a, sent.id), {
    code: 'conflict',
    details: { reason: 'already_sent' },
  })
  await ai.later()
  await ai.pass()
  await ai.settle()
  const completed = await newest()
  assert.partialDeepStrictEqual(completed, { state: 'completed', parts: { done: 2, total: 2 } })
  assert.equal(ai.service.sent.length, 1)
  // The receipt of the supplier, for people who may buy.
  const [bill] = await ai.rows<{ usd: string }>(
    'SELECT trim_scale(sum(actual_usd::numeric))::text AS usd FROM data.visibility_run WHERE plan=$1',
    [completed.id],
  )
  assert.ok(Number(bill?.usd) > 0)
  assert.deepEqual(completed.cost.supplierUsd, { maximum: null, actual: bill?.usd })
  assert.equal(stopped.cost.supplierUsd, null)
  assert.equal((await runs.get(t.fixture.reader, a, completed.id)).cost.supplierUsd, null)
})

await test('a check names what the supplier bills an own account, to people who may buy', async () => {
  await using t = await setup()
  const { a: site, owner, reader, org, customerA: customer } = t.fixture
  const runs = runService(t.app)
  for (const [number, home] of [
    [1, true],
    [2, false],
  ] as const)
    await aiCheck({ admin: t.admin, owner, site, org, customer }, { number, home, simulated: false })
  await t.admin.query(
    `INSERT INTO jobs.check_call(order_id,module,step,maximum_usd,sent_at,state,actual_usd,closed_at)
     SELECT id,'promptAnswers',1,0.06,accepted_at,'stored',0.0125*(CASE WHEN workspace_id IS NULL THEN 2 ELSE 1 END),accepted_at
     FROM jobs.check_order`,
  )
  const billed = async (who = owner) => {
    const own = await runs.list(who, site, { kinds: ['domainCheck'] })
    const all = who === owner ? await runs.organization.list(who, org, { kinds: ['domainCheck'] }) : own
    return new Map([...own.items, ...all.items].map((run) => [run.number, run.cost.supplierUsd]))
  }
  const receipt = (actual: string | null) => ({ maximum: '1', actual })
  assert.deepEqual(Object.fromEntries(await billed()), { 1: receipt('0.0125'), 2: receipt('0.025') })
  assert.deepEqual(Object.fromEntries(await billed(reader)), { 1: null })
  // Without the receipt of one request nobody knows the sum.
  await t.admin.query(`UPDATE jobs.check_call SET state='unresolved',actual_usd=NULL`)
  assert.deepEqual(Object.fromEntries(await billed()), { 1: receipt(null), 2: receipt(null) })
})

await test('an agent run can be stopped before its model is called', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await directTaskFixture(stack)
  const runs = runService(t.app)
  await t.start(t.lead)
  const models: ModelGateway = {
    available: () => [
      { ...platformModels.find((m) => m.model === t.model)!, provider: 'crawlfoundry', available: true },
    ],
    open: () => assert.fail('No model call'),
  }
  await schedulePass({
    store: schedulerStore(t.db, pricing(t.db, () => 'selfhost').price),
    models,
    knowledgeVersion: 'test',
    clock: Date.now,
  })
  const [run] = (await runs.list(t.owner, t.a, { kinds: ['agent'] })).items
  assert.ok(run)
  assert.partialDeepStrictEqual(run, { state: 'queued', mine: true, cancellable: true })
  assert.ok(run.cost.maximumCents && run.cost.reservedCents === run.cost.maximumCents)
  assert.equal(await code(() => runs.cancel(t.reader, t.a, run.id)), 'forbidden')
  assert.partialDeepStrictEqual(await runs.cancel(t.owner, t.a, run.id), { cancellable: false })
  await runs.cancel(t.owner, t.a, run.id)
  assert.equal(
    await t.db.process((tx) => agents.claimRun(tx, AgentRunId.parse(run.id), Date.now())),
    null,
  )
  assert.partialDeepStrictEqual(await runs.get(t.owner, t.a, run.id), {
    state: 'cancelled',
    cost: { chargedCents: 0, reservedCents: 0 },
  })
})
