// One list and one way to stop for everything that runs (runs.sql, core/runs.ts).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OperationId } from '@crawlfoundry/contracts/access'
import { OpenState } from '@crawlfoundry/contracts/orders'
import { jobsPerPage } from '@crawlfoundry/contracts/audit'
import { AgentRunId } from '@crawlfoundry/contracts/agents'
import { AreaGridConfig } from '@crawlfoundry/contracts/documents'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { cancellationReceipt, RunCancellation, RunPage } from '@crawlfoundry/contracts/runs'
import {
  buyMarket,
  dashboard,
  dashboardStates,
  ordersPage,
  exportService,
  exportSources,
  quoteMarket,
  runService,
  startAudit,
} from '@crawlfoundry/core'
import { schedulePass, type ModelGateway } from '@crawlfoundry/core/agent-loop'
import { agents, sessionScope, type Database } from '@crawlfoundry/database'
import { currentView } from '../../packages/core/src/audit.ts'
import { agentServer } from '../agent.ts'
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
    const audits = await runs.list(owner, a, { q: 'audit' })
    assert.deepEqual(audits.items, own.items)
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
    const { view } = await dashboard(t.app, reader)
    assert.ok(view)
    const hidden = { maximumCents: null, chargedCents: null, heldCents: null }
    const receipt = OperationId.parse(order)
    for (const filter of [{ kind: 'discovery' as const }, { receipt }]) {
      const page = await ordersPage(t.app, reader, { view, workspaceId: a, ...filter })
      assert.partialDeepStrictEqual(
        page.rows.find((row) => row.operationId === receipt),
        {
          detail: hidden,
          cancellable: false,
        },
      )
    }
    assert.deepEqual((await runs.get(reader, a, order)).cost, {
      maximumCents: null,
      chargedCents: null,
      reservedCents: null,
      supplierUsd: null,
    })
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

  await suite.test('each dashboard cell opens the same rows', async () => {
    const { view } = await dashboard(t.app, owner)
    assert.ok(view)
    const { states } = await dashboardStates(t.app, owner, { view })
    const matching = await ordersPage(t.app, owner, { view, term: 'audit' })
    const audits = await ordersPage(t.app, owner, { view, kind: 'audit' })
    assert.deepEqual(matching.rows, audits.rows)
    assert.ok(
      states.some((s) => s.workspaceId === a && s.service === 'rankings' && s.state === 'queued'),
    )
    for (const { workspaceId, service, state, count } of states) {
      const page = await ordersPage(t.app, owner, { view, workspaceId, service, state })
      assert.equal(page.total, count)
      assert.ok(page.rows.every((row) => row.state === state))
    }
    const { createdAt: from } = await runs.get(owner, a, order)
    const filter = { view, workspaceId: a, owned: 'yes', from } as const
    const board = await dashboardStates(t.app, owner, filter)
    const group = board.states.filter((row) => row.service === 'rankings')
    let open = 0
    for (const state of OpenState.options) {
      const page = await ordersPage(t.app, owner, { ...filter, service: 'rankings', state })
      assert.equal(page.total, group.find((row) => row.state === state)?.count ?? 0)
      assert.ok(page.rows.every((row) => row.state === state && row.createdAt >= from))
      open += page.total
    }
    assert.ok(open > 0)
    assert.equal(
      open,
      group.reduce((n, row) => n + row.count, 0),
    )
    const { view: reading } = await dashboard(t.app, reader)
    assert.ok(reading)
    assert.equal((await ordersPage(t.app, reader, { view: reading, owned: 'yes' })).total, 0)
    assert.deepEqual((await dashboardStates(t.app, reader, { view: reading, owned: 'yes' })).states, [])
    const { view: foreign } = await dashboard(t.app, other)
    assert.ok(foreign)
    await assert.rejects(dashboardStates(t.app, other, { view: foreign, organizationId: org }), {
      code: 'not_found',
    })
    await assert.rejects(ordersPage(t.app, other, { view: foreign, workspaceId: a, term: 'audit' }), {
      code: 'not_found',
    })
    assert.deepEqual((await dashboardStates(t.app, other, { view: foreign })).states, [])
    const createdAt = from
    for (const kind of ['audit', 'discovery'] as const) {
      const receipt = kind === 'audit' ? crawls[0] : OperationId.parse(order)
      const before = await ordersPage(t.app, owner, { view, kind, receipt, to: createdAt })
      assert.equal(before.total, 0)
      assert.deepEqual(before.counts, {})
      const after = await ordersPage(t.app, owner, { view, kind, from: createdAt })
      assert.ok(after.rows.length > 0)
      assert.ok(after.rows.every((row) => row.createdAt >= createdAt))
    }
    assert.deepEqual((await dashboardStates(t.app, owner, { view, to: 1 })).states, [])
    await assert.rejects(ordersPage(t.app, owner, { view, from: 1, to: 1 }), { code: 'invalid_request' })
  })

  await suite.test('stopping releases what was reserved and repeats without effect', async () => {
    const stopped = await runs.organization.cancel(owner, org, order)
    assert.partialDeepStrictEqual(RunCancellation.parse(cancellationReceipt(stopped)), {
      kind: 'discovery',
      billing: 'answered_only',
      sent: 0,
    })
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

  await suite.test('orders keep the same counts and cursor across sources and websites', async () => {
    for (let i = 0; i < jobsPerPage; i++) await crawl(i % 2 ? a : b)
    const { view } = await dashboard(t.app, owner)
    assert.ok(view)
    const first = await ordersPage(t.app, owner, { view })
    assert.ok(first.next)
    const second = await ordersPage(t.app, owner, { view, cursor: first.next })
    assert.ok(second.previous)
    assert.deepEqual(second.counts, first.counts)
    assert.deepEqual(await ordersPage(t.app, owner, { view, cursor: second.previous }), first)
    const rows = [...first.rows, ...second.rows]
    assert.equal(new Set(rows.map((row) => row.operationId)).size, first.total)
    assert.partialDeepStrictEqual(
      rows.find((row) => row.operationId === String(order)),
      {
        kind: 'discovery',
        target: { kind: 'discovery', id: 1 },
        workspaceId: a,
      },
    )
    await t.admin.query(
      "UPDATE app.organization SET disabled_modules='{keywords}',modules_version=modules_version+1 WHERE id=$1",
      [org],
    )
    const { view: current } = await dashboard(t.app, owner)
    assert.ok(current)
    assert.equal((await ordersPage(t.app, owner, { view: current, kind: 'discovery' })).total, 0)
    assert.ok(
      !(await dashboardStates(t.app, owner, { view: current })).states.some(
        (s) => s.service === 'rankings',
      ),
    )
  })
})

await test('a page of link checks skips old runs and follows the write right even for another starter', async () => {
  await using t = await setup()
  const { a, owner, reader, editor } = t.fixture
  const size = 10_000
  const start = Date.now() - size
  await t.admin.query(
    `INSERT INTO data.link_check(workspace_id,epoch,actor,domain,day,state,created_at,finished_at)
     SELECT $1,$2,$3,'garten.example','2025-11-01',
       CASE WHEN n=$4 THEN 'running' ELSE 'complete' END,
       $5::bigint+n,CASE WHEN n<$4 THEN $5::bigint+n END
     FROM generate_series(1,$4::integer) n`,
    [a, t.epoch, owner.subject, size, start],
  )
  const { view } = await dashboard(t.app, editor)
  assert.ok(view)
  const filter = { view, workspaceId: a, kind: 'linkCheck' as const }
  const from = start + size - jobsPerPage
  const first = await ordersPage(t.app, editor, { ...filter, from })
  assert.equal(first.total, jobsPerPage + 1)
  assert.equal(first.rows.length, jobsPerPage)
  assert.ok(first.next)
  const last = await ordersPage(t.app, editor, { ...filter, from, cursor: first.next })
  assert.equal(last.rows.length, 1)
  assert.equal(last.rows[0]?.createdAt, from)
  assert.equal(last.next, null)
  const running = first.rows[0]
  assert.ok(running && !running.mine && running.cancellable)
  assert.equal((await ordersPage(t.app, editor, { ...filter, receipt: running.operationId })).total, 1)
  const { states } = await dashboardStates(t.app, editor, { view, workspaceId: a })
  assert.partialDeepStrictEqual(states, [{ service: 'backlinks', state: 'running', count: 1 }])
  const runs = runService(t.app)
  assert.equal((await runs.get(reader, a, running.operationId)).cancellable, false)
  assert.equal(await code(() => runs.cancel(reader, a, running.operationId)), 'forbidden')
  assert.equal((await runs.get(editor, a, running.operationId)).cancellable, true)
  assert.equal((await runs.cancel(editor, a, running.operationId)).state, 'cancelled')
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
  const { view } = await dashboard(s.t.app, owner)
  assert.ok(view)
  const checks = await ordersPage(s.t.app, owner, { view, organizationId: org, kind: 'domainCheck' })
  assert.equal(checks.total, 1)
  assert.partialDeepStrictEqual(checks.rows[0], {
    workspaceId: null,
    organizationId: org,
    cancellable: true,
    target: { kind: 'domainCheck', id: 1 },
    detail: { sent: 1 },
  })
  assert.equal((await ordersPage(s.t.app, owner, { view, workspaceId: a })).total, 0)
  const { states } = await dashboardStates(s.t.app, owner, { view, organizationId: org })
  assert.deepEqual(states, [
    { workspaceId: null, organizationId: org, service: 'reports', state: 'running', count: 1 },
  ])
  for (const { count, ...cell } of states) {
    const page = await ordersPage(s.t.app, owner, { view, ...cell })
    assert.equal(page.total, count)
    assert.deepEqual(page.rows, checks.rows)
  }
  assert.deepEqual((await dashboardStates(s.t.app, owner, { view, workspaceId: a })).states, [])
  assert.deepEqual((await runs.list(owner, a)).items, [])
  assert.equal(await code(() => runs.organization.get(other, org, run.id)), 'not_found')
  // Who works on single websites does not see the checks of the organization.
  assert.equal(await code(() => runs.organization.get(editor, org, run.id)), 'not_found')
  await s.admin("UPDATE app.membership SET scope='all' WHERE organization_id=$1", [org])
  assert.equal((await runs.organization.get(editor, org, run.id)).cancellable, false)
  for (const who of [reader, editor])
    assert.equal(await code(() => runs.organization.cancel(who, org, run.id)), 'forbidden')
  await s.admin('UPDATE data.domain_check SET actor=$1 WHERE purchase_id=$2', [reader.subject, run.id])
  await s.admin('UPDATE jobs.check_order SET actor=$1 WHERE id=$2', [reader.subject, run.id])
  const { view: readView } = await dashboard(s.t.app, reader)
  assert.ok(readView)
  const own = await ordersPage(s.t.app, reader, {
    view: readView,
    workspaceId: null,
    organizationId: org,
  })
  assert.partialDeepStrictEqual(own.rows[0], { mine: true, cancellable: false })
  assert.equal((await runs.organization.get(reader, org, run.id)).cancellable, false)
  assert.equal(await code(() => runs.organization.cancel(reader, org, run.id)), 'forbidden')
  await s.admin('UPDATE jobs.check_order SET actor=$1 WHERE id=$2', [owner.subject, run.id])
  await s.admin('UPDATE data.domain_check SET actor=$1 WHERE purchase_id=$2', [owner.subject, run.id])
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

await test('texts of the lab and of a study keep the area they were bought in', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, org, customerA, owner, reader } = t.fixture
  const bought = { analysis: randomUUID(), study: randomUUID(), answer_lab: randomUUID() }
  // Only the entries matter here, so the plans behind them are left out.
  await t.admin.query('ALTER TABLE jobs.company_brief DISABLE TRIGGER USER')
  for (const [source, id] of Object.entries(bought)) {
    await t.admin.query(
      `INSERT INTO app.provider_usage(id,kind,maximum_cents,cost_cents,created_at,settled_at)
       VALUES($1,'openrouter',7,3,$2,$2)`,
      [id, Date.now()],
    )
    await t.admin.query(
      `INSERT INTO jobs.company_brief(id,workspace_id,organization_id,customer_id,actor,automatic,source,result,
         created_at,maximum_cents,charged_cents,settled_at) VALUES($1,$2,$3,$4,$5,false,$6,'ready',$7,7,3,$7)`,
      [id, a, org, customerA, owner.subject, source, Date.now()],
    )
  }
  await t.admin.query('ALTER TABLE jobs.company_brief ENABLE TRIGGER USER')
  const runs = runService(t.app)
  const ids = async (filter: object) => (await runs.list(owner, a, filter)).items.map(({ id }) => id)
  assert.deepEqual(new Set(await ids({})), new Set(Object.values(bought)))
  assert.deepEqual(await ids({ kinds: ['answerLab'] }), [bought.answer_lab])
  assert.deepEqual(await ids({ kinds: ['studyWording'] }), [bought.study])
  assert.deepEqual(await ids({ q: 'Such-Labor' }), [bought.answer_lab])
  assert.deepEqual(await ids({ q: 'Tiefenanalyse' }), [bought.study])
  assert.deepEqual((await runs.list(reader, a)).items, [])

  // A connection sees a purchase only with the right to its area, also by its ID.
  const read = ['read' as const]
  for (const [rights, own] of [
    [{ knowledge: read }, [bought.analysis]],
    [{ knowledge: read, competitors: read }, [bought.analysis, bought.study]],
    [{ ai_visibility: read }, [bought.answer_lab]],
  ] as const) {
    const program = await server.connect('api', { rights })
    const path = `/api/v1/sites/${a}/runs`
    const { status, text } = await server.rest(program, 'GET', path)
    assert.equal(status, 200, text)
    for (const id of Object.values(bought)) {
      const seen = own.some((entry) => entry === id)
      assert.equal(text.includes(id), seen, JSON.stringify([rights, id]))
      assert.equal((await server.rest(program, 'GET', path + '/' + id)).status, seen ? 200 : 404)
    }
  }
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
  assert.equal(run.sent, 27)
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
    available: () => [],
    eurPerUsd: () => '1',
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
  const { view } = await dashboard(t.app, t.owner)
  assert.ok(view && run.agentId)
  const filter = { view, agent: 'agent:' + run.agentId }
  const orders = await ordersPage(t.app, t.owner, filter)
  assert.equal(orders.total, 1)
  assert.partialDeepStrictEqual(orders.rows[0], {
    kind: 'agent',
    target: { kind: 'agent', id: run.id },
    detail: { agentId: run.agentId },
  })
  assert.equal((await ordersPage(t.app, t.owner, { view, agent: 'agent:' + randomUUID() })).total, 0)
  assert.equal((await runs.list(t.owner, t.a, { agentId: run.agentId })).items[0]?.id, run.id)
  assert.deepEqual((await dashboardStates(t.app, t.owner, { view })).agents, {
    running: 1,
    waiting: 0,
    completed: 0,
  })
  assert.equal((await ordersPage(t.app, t.owner, { view, agentState: 'running' })).total, 1)
  const later = { view, from: run.createdAt + 1 }
  assert.equal((await dashboardStates(t.app, t.owner, later)).agents.running, 0)
  const live = await dashboardStates(t.app, t.owner, { ...later, currentAgents: 'yes' })
  assert.equal(live.agents.running, orders.total)
  assert.ok(!live.states.some((s) => s.service === 'agents'))
  const owned = { ...later, owned: 'yes', currentAgents: 'yes', figures: '1' } as const
  const current = await dashboardStates(t.app, t.owner, owned)
  const matching = await ordersPage(t.app, t.owner, { view, owned: 'yes', agentState: 'running' })
  assert.equal(current.agents.running, matching.total)
  assert.equal(current.items?.find((row) => row.workspaceId === t.a)?.agents, undefined)
  assert.equal(orders.ownAgents?.[0]?.id, run.agentId)
  const { view: readOnly } = await dashboard(t.app, t.reader)
  assert.ok(readOnly)
  const seen = await ordersPage(t.app, t.reader, { ...filter, view: readOnly })
  assert.equal(seen.rows[0]?.cancellable, false)
  assert.equal(await code(() => runs.cancel(t.reader, t.a, run.id)), 'forbidden')
  assert.partialDeepStrictEqual(await runs.cancel(t.owner, t.a, run.id), { cancellable: false })
  const path = '/runs/' + run.id + '/cancel'
  await t.post(path, { confirmed: true }, 403, t.reader)
  assert.partialDeepStrictEqual(await t.post(path, { confirmed: true }), {
    cancellable: false,
    billing: 'sent_as_agreed',
  })
  await runs.cancel(t.owner, t.a, run.id)
  assert.equal(
    await t.db.process((tx) => agents.claimRun(tx, AgentRunId.parse(run.id), Date.now())),
    null,
  )
  assert.partialDeepStrictEqual(await runs.get(t.owner, t.a, run.id), {
    state: 'cancelled',
    cost: { chargedCents: 0, reservedCents: 0 },
  })
  await t.admin.query(
    "UPDATE app.membership SET level='customer' WHERE organization_id=$1 AND user_id=$2",
    [t.org, t.reader.subject],
  )
  const { view: restricted } = await dashboard(t.app, t.reader)
  assert.ok(restricted)
  const privatePage = await ordersPage(t.app, t.reader, { ...filter, view: restricted })
  assert.equal(privatePage.total, 0)
  assert.equal(privatePage.ownAgents, undefined)
  assert.deepEqual((await dashboardStates(t.app, t.reader, { view: restricted })).agents, {
    running: 0,
    waiting: 0,
    completed: 0,
  })
  await t.admin.query(
    "UPDATE app.organization SET disabled_modules='{agents}',modules_version=modules_version+1 WHERE id=$1",
    [t.org],
  )
  const { view: hidden } = await dashboard(t.app, t.owner)
  assert.ok(hidden)
  assert.equal((await ordersPage(t.app, t.owner, { ...filter, view: hidden })).total, 0)
})

await test('one dashboard read per page of 200 sites, with current customer and module access', async () => {
  await using t = await setup()
  const { owner, editor, other, org, customerB, a, b, c } = t.fixture
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain)
     SELECT gen_random_uuid(),$1,$2,'batch-'||n||'.example' FROM generate_series(1,199) n`,
    [org, customerB],
  )
  await t.admin.query(
    "UPDATE app.organization SET disabled_modules='{backlinks}',modules_version=modules_version+1 WHERE id=$1",
    [org],
  )
  const viewOf = (actor: typeof owner) =>
    t.app.read(actor, async (tx) => currentView((await sessionScope(tx)).scopes))
  let calls = 0
  const counted: Database = {
    ...t.app,
    read: (actor, read) =>
      t.app.read(actor, (tx) =>
        read(
          new Proxy(tx, {
            get(target, key, receiver): unknown {
              if (key === 'execute') calls++
              return Reflect.get(target, key, receiver)
            },
          }),
        ),
      ),
  }
  const query = {
    view: await viewOf(owner),
    figures: '1',
    organizationId: org,
    from: Date.now() - 7 * 86_400_000,
    currentAgents: 'yes',
  } as const
  const first = await dashboardStates(counted, owner, query)
  assert.equal(first.items?.length, 200)
  assert.ok(first.next)
  assert.equal(calls, 3)
  calls = 0
  const last = await dashboardStates(counted, owner, { ...query, after: first.next })
  assert.equal(calls, 3)
  assert.equal(last.next, null)
  const ids = new Set([...first.items, ...last.items!].map((row) => row.workspaceId))
  assert.equal(ids.size, 201)
  assert.ok(ids.has(a) && ids.has(b) && !ids.has(c))
  await assert.rejects(dashboardStates(t.app, other, { ...query, view: await viewOf(other) }), {
    code: 'not_found',
  })
  const customer = { ...query, view: await viewOf(editor) }
  const { items } = await dashboardStates(t.app, editor, customer)
  assert.deepEqual(
    items?.map((row) => row.workspaceId),
    [a],
  )
  assert.equal(items?.[0]?.agents, undefined)
  assert.deepEqual(items?.[0]?.services.backlinks, { missing: 'module_off' })
  assert.deepEqual(items?.[0]?.services.reports, { value: 0, previous: null, asOf: null })
  await assert.rejects(dashboardStates(t.app, editor, { ...customer, workspaceId: b }), {
    code: 'not_found',
  })

  // The customer assignment stays, but client view only allows shared reports.
  await t.admin.query(
    "UPDATE app.membership SET level='customer' WHERE organization_id=$1 AND user_id=$2",
    [org, editor.subject],
  )
  await assert.rejects(dashboardStates(t.app, editor, customer), { code: 'conflict' })
  const restricted = { ...query, view: await viewOf(editor) }
  assert.deepEqual((await dashboardStates(t.app, editor, restricted)).items, [])
  await assert.rejects(dashboardStates(t.app, editor, { ...restricted, workspaceId: a }), {
    code: 'not_found',
  })
})
