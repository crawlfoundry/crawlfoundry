// What programs may do with schedules: free ones completely, paid ones never dearer than a
// person agreed to, and results only of areas they may read (automation_opening.sql).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import { automationService, importKeywords } from '@crawlfoundry/core'
import { reconcileAutomationCompletions, runAutomationPlannerTick } from '@crawlfoundry/core/worker'
import { listScopes } from '@crawlfoundry/database'
import { agentServer, everyRight, type Program, type Reply } from '../agent.ts'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'

type Item = Record<string, unknown> & { id: string }
const data = ({ body, text }: Reply) => (body.data ?? assert.fail(text)) as Record<string, unknown>
const items = (reply: Reply) => data(reply).items as Item[]
const refusal = ({ status, body }: Reply) => [status, body.error, body.fields]
const dearer = (path: string) => [
  ...[400, 'invalid_request'],
  [{ path, issue: 'use_schedules_preview' }],
]

await test('REST and MCP keep a crawl selection across partial changes', async () => {
  await using t = await setup()
  const { a } = t.fixture
  await t.admin.query("UPDATE app.workspace SET offline=true,domain='garten.auditfixture' WHERE id=$1", [
    a,
  ])
  await using server = await agentServer(t)
  const api = await server.connect('api', { sites: [a] })
  const mcp = await server.connect('mcp', { sites: [a] })
  const path = `/api/v1/sites/${a}/schedules`
  const scope = { mode: 'list', urls: ['/one', '/two'], maxPages: 3, assets: false }
  const created = data(await server.rest(api, 'POST', path, { kind: 'audit', scope }))
  assert.deepEqual(created.scope, scope)
  const invalid = await server.rest(api, 'POST', path + '/' + String(created.id) + '/alerts', {
    on: 'rank_drop',
    value: 6,
  })
  assert.deepEqual(refusal(invalid), [
    400,
    'invalid_request',
    [
      {
        path: 'on',
        issue: 'invalid_value',
        allowed: ['finished', 'failed', 'budget_low', 'errors_min', 'score_drop'],
      },
    ],
  ])
  const change = (scope: object) =>
    server.call(mcp, 'schedules_save', {
      site: a,
      action: 'change',
      scheduleId: created.id,
      scope,
    })
  assert.deepEqual(refusal(await change({ maxPages: 1 })).slice(0, 2), [400, 'invalid_request'])
  assert.deepEqual(refusal(await change({ mode: 'standard' })).slice(0, 2), [400, 'invalid_request'])
  assert.deepEqual(data(await change({ maxPages: 2 })).scope, { ...scope, maxPages: 2 })
  const folders = { mode: 'sitemap', include: ['/shop'], exclude: ['/shop/old'] }
  const changed = await server.rest(api, 'PATCH', path + '/' + String(created.id), {
    scope: { ...folders, urls: [] },
  })
  assert.deepEqual(data(changed).scope, { ...folders, maxPages: 2, assets: false })
})

await test('programs keep schedules within what was agreed', async (suite) => {
  await using t = await setup()
  const { a, org, customerA, owner, editor } = t.fixture
  await using server = await agentServer(t)
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const sibling = randomUUID() as WorkspaceId
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'laden.example')`,
    [sibling, org, customerA],
  )
  const rates = exampleRates({ validUntil: Date.now() + 30 * 86_400_000 })
  await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const manager = { ...owner, expectedAccess: scope.stamp }
  const { ids } = await importKeywords(t.app, manager, a, {
    market: 'DE',
    language: 'de',
    engine: 'google',
    source: 'manual',
    list: null,
    device: 'desktop',
    location: null,
    tracked: true,
    maximumCents: 0,
    entries: [{ phrase: 'dahlien kaufen', topic: null }],
  })
  const paid = await automationService(t.app, () => rates).createSchedule(manager, a, {
    toolKind: 'tracking',
    name: 'Rankings',
    scope: {
      kind: 'tracking',
      depth: 10,
      filter: 'selected',
      keywordIds: ids,
      fresh: true,
      protect: true,
    },
    rhythm: {
      frequency: 'weekly',
      weekdays: [1],
      timeOfDay: '06:00',
      timezone: 'Europe/Berlin',
      startDate: new Date().toISOString().slice(0, 10),
      endDate: new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10),
    },
    capPerRunCents: Cents.parse(100),
    capPerMonthCents: Cents.parse(500),
    rules: [],
  })
  const stored = async () => {
    const { rows } = await t.admin.query<Record<string, unknown>>(
      `SELECT state,name,created_by,access_stamp,cap_per_run_cents::int AS run,
         cap_per_month_cents::int AS month FROM jobs.automation_schedule WHERE id=$1`,
      [paid.id],
    )
    return rows[0] ?? assert.fail()
  }
  const agreed = await stored()
  const program = await server.connect('mcp', { sites: [a, sibling] })
  const call = (name: string, args: object, site: string = a, from: Program = program) =>
    server.call(from, name, { site, ...args })
  const save = (args: object) => call('schedules_save', args)

  await suite.test(
    'schedule limits, calendar and monthly sums need automation buying rights',
    async () => {
      const reader = await server.connect('mcp', {
        rights: { automation: ['read'], rankings: everyRight.rankings ?? [] },
      })
      const read = async (args: object, from = reader) =>
        data(await call('schedules_list', args, a, from))
      const plan = { view: 'one', scheduleId: paid.id }
      assert.partialDeepStrictEqual(await read(plan, program), {
        limits: { perRunCents: 100, perMonthCents: 500 },
      })
      assert.partialDeepStrictEqual(await read(plan), {
        limits: { perRunCents: null, perMonthCents: null, totalCents: null },
      })
      const hidden = { spentCents: null, plannedCents: null, freeCents: null, limitCents: null }
      assert.partialDeepStrictEqual(await read({ view: 'budget' }), { total: hidden })
      const calendar = await read({ view: 'calendar' })
      assert.equal(calendar.expectedCents, null)
      assert.ok((calendar.items as Item[]).every((item) => item.expectedCents === null))
    },
  )

  await suite.test('a paid schedule neither gets dearer nor starts', async () => {
    for (const change of [
      { limits: { perRunCents: 101 } },
      { limits: { perMonthCents: 501 } },
      { rhythm: { frequency: 'daily' } },
      { rhythm: { endDate: '2099-01-01' } },
    ])
      assert.deepEqual(
        refusal(await save({ action: 'change', scheduleId: paid.id, ...change })),
        dearer(Object.keys(change)[0] ?? ''),
        JSON.stringify(change),
      )
    assert.deepEqual(refusal(await call('schedules_run', { scheduleId: paid.id })), dearer('scheduleId'))
    const rankings = await save({ action: 'create', kind: 'rankings', name: 'Rankings' })
    assert.deepEqual(refusal(rankings).slice(0, 2), [400, 'invalid_request'])
    assert.deepEqual(await stored(), agreed)
  })

  await suite.test('renaming, lowering and pausing always work and keep the payer', async () => {
    const lower = { name: 'Rankings, klein', limits: { perMonthCents: 400 } }
    const changed = await save({ action: 'change', scheduleId: paid.id, ...lower })
    assert.equal(changed.status, 200, changed.text)
    const state = (state: string) =>
      call('schedules_save', { action: 'set_state', scheduleIds: [paid.id, randomUUID()], state })
    const [stopped, unknown] = items(await state('paused'))
    assert.partialDeepStrictEqual(stopped, { result: 'done', error: null, state: 'paused' })
    assert.partialDeepStrictEqual(unknown, { result: 'failed', error: 'not_found' })
    const [again] = items(await state('active'))
    assert.partialDeepStrictEqual(again, { result: 'failed', error: 'use_schedules_preview' })
    assert.deepEqual(await stored(), {
      ...agreed,
      state: 'paused',
      name: 'Rankings, klein',
      month: 400,
    })
  })

  const made = async (args: object) => {
    const reply = await save({ action: 'create', ...args })
    assert.equal(reply.status, 200, reply.text)
    return data(reply) as Item & { version: number }
  }
  await suite.test('a program cannot save a list that would crawl other pages', async () => {
    const reply = await save({
      action: 'create',
      kind: 'audit',
      scope: { mode: 'list', maxPages: 1, urls: ['/one', '/two'] },
    })
    assert.deepEqual(refusal(reply).slice(0, 2), [400, 'invalid_request'])
  })
  const crawl = await made({ kind: 'audit', name: 'Technik', rhythm: { frequency: 'monthly' } })
  await suite.test('a free schedule belongs to its website', async () => {
    for (const [name, args] of [
      ['schedules_list', { view: 'one', scheduleId: crawl.id }],
      ['schedules_list', { view: 'runs', scheduleId: crawl.id }],
      ['schedules_save', { action: 'change', scheduleId: crawl.id, name: 'Fremd' }],
      ['schedules_run', { scheduleId: crawl.id }],
    ] as const)
      assert.equal((await call(name, args, sibling)).status, 404, name)
    const pause = { action: 'set_state', scheduleIds: [crawl.id], state: 'paused' }
    const paused = await call('schedules_save', pause, sibling)
    assert.partialDeepStrictEqual(items(paused), [{ result: 'failed', error: 'not_found' }])
    const remove = { kind: 'automation.schedule', ids: [crawl.id] }
    const gone = await call('items_delete', remove, sibling)
    assert.partialDeepStrictEqual(items(gone), [{ result: 'failed', error: 'not_found' }])
    assert.deepEqual(items(await call('schedules_list', { view: 'list' }, sibling)), [])
  })

  await suite.test('a change on an old version is a conflict, a repeated state is not', async () => {
    const change = { action: 'change', scheduleId: crawl.id, version: crawl.version, name: 'Neu' }
    assert.equal((await save(change)).status, 200)
    assert.deepEqual(refusal(await save({ ...change, name: 'Anders' })).slice(0, 2), [409, 'conflict'])
    const pause = { action: 'set_state', scheduleIds: [crawl.id, crawl.id], state: 'paused' }
    for (let n = 0; n < 2; n++)
      assert.partialDeepStrictEqual(items(await call('schedules_save', pause)), [
        { result: 'done', state: 'paused' },
      ])
    const missed = items(await call('schedules_save', { ...pause, state: 'active' }))
    assert.equal(missed.length, 1)
    assert.ok(Date.parse(String(missed[0]?.nextAt)) > Date.now())
  })

  await suite.test('an alert goes to a person of this website and says which value', async () => {
    const change = (scheduleId: string, alert: object) =>
      save({ action: 'change', scheduleId, alerts: [alert] })
    const add = (alert: object) => change(crawl.id, alert)
    const alerts = (reply: Reply) => data(reply).alerts as Item[]
    const before = alerts(await call('schedules_list', { view: 'one', scheduleId: crawl.id }))
    const added = alerts(await add({ on: 'errors_min', value: 5, recipients: [editor.subject] }))
    // The others stay as they are.
    assert.deepEqual(
      added.filter(({ on }) => on !== 'errors_min'),
      before,
    )
    const alert = added.find(({ on }) => on === 'errors_min')
    assert.partialDeepStrictEqual(alert, { on: 'errors_min', value: 5, recipients: [editor.subject] })
    const [changed, ...more] = alerts(await add({ alertId: alert?.id, value: 9 })).filter(
      ({ on }) => on === 'errors_min',
    )
    assert.deepEqual(more, [])
    assert.deepEqual(changed, { ...alert, value: 9 })
    assert.equal((await add({ alertId: randomUUID(), value: 9 })).status, 404)
    const missing = [400, 'invalid_request', [{ path: 'alerts.0.value', issue: 'required' }]]
    assert.deepEqual(refusal(await add({ on: 'errors_min' })), missing)
    assert.equal((await add({ on: 'rank_drop', value: 6 })).status, 400)
    assert.notEqual((await add({ on: 'finished', recipients: ['somebody-else'] })).status, 200)
    // A paid schedule gets its alerts here as well.
    const drop = alerts(await change(paid.id, { on: 'rank_drop', value: 6 })).at(-1)
    assert.partialDeepStrictEqual(drop, { on: 'rank_drop', value: 6, recipients: [owner.subject] })
    // One wrong entry leaves everything as it was.
    const both = [{ on: 'finished' }, { alertId: randomUUID(), enabled: false }]
    const mixed = { name: 'Halb', scheduleId: crawl.id, alerts: both }
    assert.equal((await save({ action: 'change', ...mixed })).status, 404)
    const after = await call('schedules_list', { view: 'one', scheduleId: crawl.id })
    assert.notEqual(data(after).name, 'Halb')
  })

  await suite.test('results show only with the right to read their area', async () => {
    await t.admin.query('UPDATE jobs.automation_schedule SET next_run_at=$2 WHERE id=$1', [
      crawl.id,
      Date.now() - 1000,
    ])
    await runAutomationPlannerTick(worker, () => undefined)
    await reconcileAutomationCompletions(worker)
    const only = await server.connect('mcp', { rights: { automation: ['read', 'write', 'run'] } })
    const plan = { scheduleId: crawl.id }
    const full = await call('schedules_list', { view: 'one', ...plan })
    assert.ok(data(full).last)
    assert.equal(items(await call('schedules_list', { view: 'runs', ...plan })).length, 1)
    const [crawled, ...more] = items(await call('runs_get', { view: 'list', ...plan }))
    assert.deepEqual(more, [])
    const { scheduleId, origin } = data(await call('runs_get', { runId: crawled?.id }))
    assert.deepEqual({ scheduleId, origin }, { scheduleId: crawl.id, origin: 'schedule' })
    const reader = await server.connect('mcp', { rights: { automation: ['read'], audit: ['read'] } })
    const detail = await call('schedules_list', { view: 'one', ...plan }, a, reader)
    assert.partialDeepStrictEqual(data(detail), {
      expectedRunCents: null,
      spentMonthCents: null,
      leftTotalCents: null,
      last: { costCents: null },
    })
    const history = await call('schedules_list', { view: 'runs', ...plan }, a, reader)
    assert.partialDeepStrictEqual(items(history), [{ costCents: null }])
    const narrow = await call('schedules_list', { view: 'one', ...plan }, a, only)
    assert.equal(data(narrow).name, 'Neu')
    assert.equal(data(narrow).last, null)
    assert.deepEqual(narrow.body.missing, [{ fields: ['last'], reason: 'no_right' }])
    const runs = await call('schedules_list', { view: 'runs', ...plan }, a, only)
    assert.ok(runs.status === 403 || items(runs).length === 0, runs.text)
    // Being told is a way to read, too.
    const alerts = [{ on: 'clicks_drop', value: 20 }]
    const watch = (from: Program) =>
      call('schedules_save', { action: 'create', kind: 'watch', alerts }, a, from)
    assert.deepEqual(refusal(await watch(only)).slice(0, 2), [403, 'forbidden'])
    const search = await server.connect('mcp', {
      rights: { automation: ['read', 'write'], search_console: everyRight.search_console ?? [] },
    })
    assert.equal((await watch(search)).status, 200)
  })

  await suite.test('deleting reaches the trash and comes back paused', async () => {
    const remove = () => call('items_delete', { kind: 'automation.schedule', ids: [crawl.id] })
    const [deleted] = items(await remove())
    assert.partialDeepStrictEqual(deleted, { result: 'deleted', label: 'Neu' })
    assert.ok(Date.parse(String(deleted?.restorableUntil)) > Date.now() + 29 * 86_400_000)
    assert.partialDeepStrictEqual(items(await remove()), [{ result: 'failed', error: 'not_found' }])
    const restore = { action: 'restore', kind: 'automation.schedule', ids: [crawl.id] }
    const back = items(await call('items_restore', restore))
    assert.partialDeepStrictEqual(back, [{ id: crawl.id, result: 'restored', label: 'Neu' }])
    const { state, alerts } = data(await call('schedules_list', { view: 'one', scheduleId: crawl.id }))
    assert.equal(state, 'paused')
    assert.ok((alerts as Item[]).some(({ on }) => on === 'errors_min'))
  })
})
