// A person set up a paid schedule. A program that may change schedules but not buy tries to make it
// run more often, sooner or for more keywords, through every field and without naming a higher limit.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Cents } from '@crawlfoundry/contracts/access'
import type { ScheduleId, ScheduleRhythm, ScheduleScope } from '@crawlfoundry/contracts/automation'
import type { ConnectionRights } from '@crawlfoundry/contracts/agent/connections'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { automationService, digest, importKeywords, storeDocument } from '@crawlfoundry/core'
import { processAutomationDelivery } from '@crawlfoundry/core/worker'
import { listScopes, type Principal } from '@crawlfoundry/database'
import { agentServer, origin, type Program, type Reply } from '../agent.ts'
import { october } from '../capabilities/reports.ts'
import { exampleRates } from '../keyword-orders.ts'
import { setup } from '../setup.ts'
import { keywords } from './rankings-fixture.ts'

const day = 86400000
const iso = (at: number) => new Date(at).toISOString().slice(0, 10)
// A zone in which it is about noon now, so a time later today never belongs to tomorrow.
const ahead = 12 - new Date().getUTCHours()
const timezone = ahead > 0 ? `Etc/GMT-${ahead}` : ahead < 0 ? `Etc/GMT+${-ahead}` : 'UTC'
const clock = (minutes: number) => {
  const local = new Date(Date.now() + ahead * 3600000 + minutes * 60000)
  return local.toISOString().slice(11, 16)
}
const weekday = (days: number) => new Date(Date.now() + ahead * 3600000 + days * day).getUTCDay() || 7

async function rig(use: AsyncDisposableStack) {
  const t = use.use(await setup())
  const worker = await t.worker()
  use.defer(() => worker.close())
  const rates = exampleRates({ validUntil: Date.now() + 9 * day })
  const server = use.use(await agentServer(t, { providers: { keywordRates: rates } }))
  const { a, org, owner } = t.fixture
  await t.admin.query('UPDATE billing.wallet SET balance=100000 WHERE organization_id=$1', [org])
  const [found] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(found)
  const person = { ...owner, expectedAccess: found.stamp }
  const { ids } = await importKeywords(t.app, person, a, {
    ...keywords(['rosen', 'hecke', 'zaun'].map((phrase) => ({ phrase, topic: null }))),
    ...{ tracked: true, list: null },
  })
  const [rosen, hecke, zaun] = ids
  assert.ok(rosen && hecke && zaun)
  const service = automationService(t.app, () => rates)
  async function plan(scope: Partial<ScheduleScope> = {}, rhythm: Partial<ScheduleRhythm> = {}) {
    const schedule = await service.createSchedule(person, a, {
      ...{ name: 'Rankings', toolKind: 'tracking' },
      scope: {
        ...{ kind: 'tracking', depth: 10, filter: 'selected', keywordIds: [rosen!], fresh: true },
        ...scope,
      } as ScheduleScope,
      rhythm: {
        ...{ frequency: 'daily', timezone, timeOfDay: clock(60), startDate: iso(Date.now() - day) },
        ...rhythm,
      },
      capPerRunCents: Cents.parse(100),
      capPerMonthCents: Cents.parse(3100),
    })
    return schedule.id
  }
  const program = await server.connect('api', {
    rights: {
      sites: ['read'],
      rankings: ['read', 'write', 'delete'],
      keywords: ['read', 'write', 'delete'],
      automation: ['read', 'write', 'run', 'delete'],
    },
  })
  const path = `/api/v1/sites/${a}/schedules/`
  const change = (id: ScheduleId, input: object, by = program) =>
    server.rest(by, 'PATCH', path + id, input)
  const next = async (id: ScheduleId) => {
    const { rows } = await t.admin.query<{ at: string | null }>(
      'SELECT next_run_at AS at FROM jobs.automation_schedule WHERE id=$1',
      [id],
    )
    return Number(rows[0]?.at)
  }
  // The planner at the next date. Every run is an order that is paid for.
  async function run(id: ScheduleId) {
    const slotAt = await next(id)
    const delivery = { v: 1, scheduleId: id, slotAt, toolKind: 'tracking', estimatedRunCents: 1 }
    await processAutomationDelivery(
      worker,
      delivery as Parameters<typeof processAutomationDelivery>[1],
      () => rates,
      () => slotAt,
    )
    await t.admin.query(
      `UPDATE jobs.automation_run SET status='completed',finished_at=created_at
       WHERE schedule_id=$1 AND status IN ('claimed','started')`,
      [id],
    )
  }
  const orders = async (id: ScheduleId) => {
    const { rows } = await t.admin.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM jobs.keyword_order WHERE automation_schedule_id=$1',
      [id],
    )
    return rows[0]?.n
  }
  const ids3 = { rosen, hecke, zaun }
  return { t, a, person, rates, server, program, plan, change, next, run, orders, ids: ids3, path }
}
const dearer = ({ status, body }: Reply) => [status, body.fields]
const refused = (path: string) => [400, [{ path, issue: 'use_schedules_preview' }]]

await test('a paid schedule never runs sooner because a program moved its time', async (suite) => {
  await using use = new AsyncDisposableStack()
  const { plan, change, next, run, orders } = await rig(use)

  await suite.test('a daily one stays daily', async () => {
    const id = await plan()
    await run(id)
    const planned = await next(id)
    for (const minutes of [70, 80, 90]) {
      const { status, text } = await change(id, { rhythm: { timeOfDay: clock(minutes) } })
      assert.equal(status, 200, text)
      if ((await next(id)) < planned) await run(id)
    }
    assert.equal(await orders(id), 1)
    assert.equal(await next(id), planned + 30 * 60000)
  })
  await suite.test('a weekly one stays weekly', async () => {
    const id = await plan({}, { frequency: 'weekly', weekdays: [weekday(0)] })
    await run(id)
    const planned = await next(id)
    const { status, text } = await change(id, { rhythm: { weekdays: [weekday(1)] } })
    assert.equal(status, 200, text)
    assert.equal(await next(id), planned + day)
  })
  await suite.test('nor does it become daily after the counted year', async () => {
    const id = await plan({}, { frequency: 'monthly', monthDay: 1 })
    const daily = { frequency: 'daily', startDate: iso(Date.now() + 360 * day) }
    assert.deepEqual(dearer(await change(id, { rhythm: daily })), refused('rhythm'))
  })
})

await test('a paid schedule never reads more because a program changed its scope', async () => {
  await using use = new AsyncDisposableStack()
  const { plan, change, ids } = await rig(use)
  const narrow = await plan()
  for (const scope of [
    { keywords: 'all' },
    { keywords: 'starred' },
    { tag: 'Beet' },
    { keywordIds: [ids.hecke] },
    { keywordIds: [ids.rosen, ids.hecke] },
    { depth: 100 },
  ])
    assert.deepEqual(dearer(await change(narrow, { scope })), refused('scope'), JSON.stringify(scope))
  const wide = await plan({ filter: 'all' })
  for (const scope of [
    { device: 'desktop' },
    { keywordIds: [ids.rosen, ids.hecke] },
    { keywordIds: [ids.rosen] },
  ]) {
    const { status, text } = await change(wide, { scope })
    assert.equal(status, 200, text)
  }
  assert.deepEqual(dearer(await change(wide, { scope: { keywords: 'all' } })), refused('scope'))
})

await test('the database refuses the same past the services', async () => {
  await using use = new AsyncDisposableStack()
  const { t, a, plan, program, rates, ids } = await rig(use)
  const id = await plan()
  const caller = ({ token, channel, address }: Program) =>
    ({
      ...{ kind: channel, digest: digest(token), client: '', resource: origin + address },
      ...{ area: 'automation', right: 'write' },
    }) as Principal
  const service = automationService(t.app, () => rates)
  const before = await service.getSchedule(caller(program), a, id)
  assert.ok(before.scope.kind === 'tracking')
  const tries = {
    'more often': { rhythm: { ...before.rhythm, frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] } },
    sooner: { rhythm: { ...before.rhythm, timeOfDay: clock(30) } },
    deeper: { scope: { ...before.scope, depth: 50 } },
    'other keywords': { scope: { ...before.scope, keywordIds: [ids.hecke] } },
    protected: { scope: { ...before.scope, protect: true } },
  } as const
  const outcome: Record<string, string> = {}
  for (const [name, input] of Object.entries(tries))
    outcome[name] = await service
      .updateSchedule(caller(program), a, id, input as Parameters<typeof service.updateSchedule>[3])
      .then(
        () => 'saved',
        (error: { code?: string }) => error.code ?? 'unknown',
      )
  assert.deepEqual(outcome, {
    'more often': 'saved',
    sooner: 'forbidden',
    deeper: 'forbidden',
    'other keywords': 'forbidden',
    protected: 'forbidden',
  })
})

// Free schedules cost no money, but a crawl uses up the runs of the month and a report goes to
// clients. A connection that may not do that by hand does not get there through a date.
await test('a free schedule starts nothing that the connection may not start itself', async (suite) => {
  await using use = new AsyncDisposableStack()
  const { t, a, person, server, program, change, path } = await rig(use)
  const reportId = DocumentId.parse(randomUUID())
  await storeDocument(t.app, person, a, {
    ...{ id: reportId, title: 'Monatsbericht', version: null, maximumCents: 0, body: october },
  })
  const rights = { sites: ['read'], automation: ['read', 'write', 'run'] } satisfies ConnectionRights
  for (const [kind, scope, more] of [
    ['audit', undefined, { audit: ['read', 'run'] }],
    ['reports', { reportId }, { reports: ['read', 'write'] }],
    ['search_console', undefined, { search_console: ['read', 'run'] }],
  ] satisfies [string, object | undefined, ConnectionRights][])
    await suite.test(kind, async () => {
      const allowed = await server.connect('api', { rights: { ...rights, ...more } })
      const add = (by: Program, name: string) => {
        const rhythm = { frequency: 'monthly' }
        return server.rest(by, 'POST', path.slice(0, -1), {
          kind,
          name,
          rhythm,
          ...(scope && { scope }),
        })
      }
      const denied = await add(program, 'Heimlich')
      assert.equal(denied.status, 403, denied.text)
      const made = await add(allowed, 'Erlaubt')
      assert.equal(made.status, 200, made.text)
      const { id } = made.body.data as { id: ScheduleId }
      const state = (by: Program, step: 'pause' | 'resume') =>
        server.rest(by, 'POST', `${path}${id}/${step}`, {}).then((reply) => reply.status)
      const start = (by: Program) => server.rest(by, 'POST', `${path}${id}/runs`, {})
      const faster = await change(id, { rhythm: { frequency: 'weekly' } })
      assert.equal(faster.status, 403, faster.text)
      const started = await start(program)
      assert.equal(started.status, 403, started.text)
      // Making it rest is always fine, waking it up is a start.
      assert.equal((await change(id, { name: 'Umbenannt' })).status, 200)
      assert.equal(await state(program, 'pause'), 200)
      assert.equal(await state(program, 'resume'), 403)
      assert.equal(await state(allowed, 'resume'), 200)
      assert.equal((await change(id, { rhythm: { frequency: 'weekly' } }, allowed)).status, 200)
      assert.equal((await start(allowed)).status, 202)
    })
})
