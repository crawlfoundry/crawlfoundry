import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { automationService, digest } from '@crawlfoundry/core'
import { schedulePass, type ModelGateway } from '@crawlfoundry/core/agent-loop'
import { startPass, scheduleOf } from '@crawlfoundry/core/agent-starts'
import { issueProposer, pullTask } from '@crawlfoundry/core/tasks'
import { AgentRunId } from '@crawlfoundry/contracts/agents'
import { Cents, WorkspaceId } from '@crawlfoundry/contracts/access'
import { StopResult } from '@crawlfoundry/contracts/task-work'
import { agents, bind, listScopes } from '@crawlfoundry/database'
import { pricing, schedulerStore, startStore } from '../../apps/worker/src/agent/store.ts'
import { directTaskFixture } from './agent-direct-fixture.ts'
import { agentServer } from '../agent.ts'
import { setSetupModules, setup } from '../setup.ts'
import { admission, agent } from './action-agent-fixture.ts'

await test('new sites inherit restrictions on schedules and team agents independently', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, customerA, org, owner } = t.fixture
  const lead = agent('strategist', 500)
  await t.app.write(owner, (tx) => agents.configureAgent(tx, org, lead))
  await setSetupModules(t, owner, ['agents', 'keywords', 'content'], false)
  const site = WorkspaceId.parse(randomUUID())
  await t.admin.query(
    "INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'neu.example')",
    [site, org, customerA],
  )
  await setSetupModules(t, owner, [], false)
  const contentReadable = () =>
    t.app.read(owner, async (tx) => {
      const [scope] = await listScopes(tx, site)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      const result = await tx.execute(sql`SELECT 'content'=ANY(app.measurement_features(${site})) AS ok`)
      return result.rows[0]?.ok
    })
  assert.equal(await contentReadable(), false)
  const worker = await t.worker()
  await using cleanup = new AsyncDisposableStack()
  cleanup.defer(() => worker.close())
  const scheduled = async () =>
    (await worker.process((tx) => agents.schedule(tx))).map((row) => row.workspaceId)
  const sites = await scheduled()
  assert.ok(sites.includes(a))
  assert.ok(!sites.includes(site))
  const run = admission(lead, site, 100)
  assert.equal(await worker.process((tx) => agents.admitRun(tx, run)), 'disabled')

  await assert.rejects(
    automationService(t.app).createSchedule(owner, site, {
      toolKind: 'tracking',
      name: 'Rankings',
      scope: { kind: 'tracking', depth: 10, filter: 'all', protect: true },
      rhythm: {
        frequency: 'daily',
        timeOfDay: '07:00',
        timezone: 'Europe/Berlin',
        startDate: '2026-01-01',
      },
      capPerRunCents: Cents.parse(50),
      capPerMonthCents: Cents.parse(500),
    }),
    { code: 'forbidden' },
  )
  const input = { kind: 'rankings', limits: { perMonthCents: 500 } }
  const api = await server.connect('api', { sites: [site] })
  const mcp = await server.connect('mcp', { sites: [site] })
  const rest = await server.rest(api, 'POST', `/api/v1/sites/${site}/schedules/preview`, input)
  const tool = await server.call(mcp, 'schedules_preview', { site, ...input })
  for (const reply of [rest, tool]) assert.equal(reply.status, 403, reply.text)
  for (const table of ['automation_schedule', 'agent_run', 'keyword_order'])
    assert.equal(
      (await t.admin.query(`SELECT FROM jobs.${table} WHERE workspace_id=$1`, [site])).rowCount,
      0,
    )
  await setSetupModules(t, owner, [])
  assert.equal(await contentReadable(), true)
  assert.ok((await scheduled()).includes(site))
})

// Own key and own computer. No model is ever called here.
await test('a confirmed schedule starts agents on an own key and on a customer computer', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await directTaskFixture(stack)
  const { admin, app, owner, reader, org, a, db, shared } = t
  const view = () => app.read(owner, (tx) => agents.scheduleView(tx, org))
  const set = (active: boolean, revision: number, stamp = '', user = owner) =>
    app.write(user, (tx) =>
      agents.setSchedule(tx, org, active ? { active, revision, stamp } : { active, revision }),
    )
  const models: ModelGateway = {
    available: () => [],
    eurPerUsd: () => '1',
    open: () => assert.fail('No model call'),
  }
  const starts = () =>
    startPass({ store: startStore(db), own: false, eurPerUsd: () => '1', clock: Date.now })
  const pass = () =>
    schedulePass({
      store: schedulerStore(db, pricing(db, () => 'selfhost').price),
      models,
      knowledgeVersion: 'test',
      clock: Date.now,
    })
  const due = () => admin.query('UPDATE jobs.agent_start SET slot=slot-604800000')
  const last = async () => {
    const s = (await view()).starts.find((s) => s.agentId === t.lead.agentId)!
    return [s.blockedBy, s.outcome]
  }
  const configure = async (member: typeof t.lead, change: object) => {
    const { rows } = await admin.query<{ revision: number }>(
      'SELECT revision FROM app.agent WHERE id=$1',
      [member.agentId],
    )
    const input = { ...member, ...change, revision: rows[0]!.revision }
    assert.equal(
      (await app.write(owner, (tx) => agents.configureAgent(tx, org, input))).status,
      'changed',
    )
  }

  await suite.test('nothing starts before a person confirmed exactly this', async () => {
    assert.deepEqual(await starts(), [])
    const before = await view()
    assert.deepEqual([before.active, before.source, before.monthCents], [false, 'own_key', 1000])
    assert.equal(await set(true, 0, '0'.repeat(64)), 'conflict')
    await assert.rejects(set(true, 0, before.stamp, reader))
    await configure(t.maker, { budgetCents: 400 })
    assert.equal(await set(true, 0, before.stamp), 'conflict')
    await configure(t.maker, { budgetCents: 500 })
    assert.equal(await set(true, 0, before.stamp), 'changed')
    assert.equal(await set(true, 0, before.stamp), 'conflict')
  })

  await suite.test('disabling agents for every site prevents a confirmed start', async () => {
    const scheduled = () => db.process((tx) => agents.schedule(tx))
    assert.ok((await scheduled()).some((row) => row.workspaceId === a))
    await setSetupModules(t, owner, ['agents'])
    assert.deepEqual(await scheduled(), [])
    assert.deepEqual(await starts(), [])
    assert.deepEqual(await pass(), [])
    assert.equal((await admin.query('SELECT FROM jobs.agent_run')).rowCount, 0)
    await setSetupModules(t, owner, [])
  })

  await suite.test('one planned time is one approved run with one reservation', async () => {
    assert.deepEqual((await starts()).toSorted(), ['nothing_to_do', 'started'])
    assert.deepEqual(await starts(), [])
    const outcomes = await pass()
    assert.equal(outcomes.filter((o) => o.outcome === 'admitted').length, 1)
    const { rows } = await admin.query<{ id: string; maximum: number; holds: string[]; actor: string }>(
      `SELECT r.id,r.maximum_cents AS maximum,k.by_actor AS actor,
        (SELECT array_agg(b.kind||' '||h.amount ORDER BY b.kind) FROM billing.agent_hold h JOIN billing.budget b ON b.id=h.budget
          WHERE h.run_id=r.id AND NOT h.settled) AS holds
       FROM jobs.agent_run r JOIN jobs.task_wake k ON k.id=r.wake_id WHERE k.reason='schedule'`,
    )
    assert.equal(rows.length, 1)
    const planned = scheduleOf(await view(), Date.now()).starts.find(
      (row) => row.agentId === t.lead.agentId,
    )!
    assert.equal(planned.last?.runId, rows[0]!.id)
    assert.equal(planned.last?.reason, null)
    assert.ok(
      planned.last?.checkedAt && planned.nextStartAt && planned.nextStartAt > planned.last.checkedAt,
    )
    // The organization has two budgets, the person who confirmed has one.
    // Each holds the maximum once.
    assert.deepEqual(
      [rows[0]!.maximum, rows[0]!.holds, rows[0]!.actor],
      [500, ['member 500', 'organization 500', 'organization 500'], 'user:' + owner.subject],
    )
    // The next time finds the run still open and starts nothing beside it.
    await due()
    assert.ok((await starts()).includes('busy'))
    const stop = async () => StopResult.parse(await t.post(t.path + '/stop', {})).status
    assert.equal(await stop(), 'stopping')
    const id = AgentRunId.parse(rows[0]!.id)
    assert.equal(await db.process((tx) => agents.claimRun(tx, id, Date.now())), null)
    const { rows: ended } = await admin.query(
      `SELECT state,charged_cents,(SELECT count(*)::int FROM billing.agent_hold WHERE run_id=r.id AND NOT settled) AS holds
       FROM jobs.agent_run r WHERE id=$1`,
      [id],
    )
    assert.deepEqual(ended, [{ state: 'cancelled', charged_cents: 0, holds: 0 }])
    assert.equal(await stop(), 'idle')
    // What a person stopped waits for a person. The next time takes other work.
    await due()
    assert.deepEqual((await starts()).toSorted(), ['nothing_to_do', 'started'])
    const { rows: next } = await admin.query(
      "SELECT package_id FROM jobs.task_wake WHERE state='open' AND reason='schedule'",
    )
    assert.deepEqual(next, [{ package_id: t.unrelated.packageId }])
    const other = await t.post('/tasks/' + t.unrelated.packageId + '/stop', {})
    assert.equal(StopResult.parse(other).status, 'stopped')
    assert.deepEqual(await pass().then((all) => all.filter((o) => o.outcome === 'admitted')), [])
  })

  await suite.test('limits and changes stop the start and say why', async () => {
    const again = async (expected: string | null, outcome: string) => {
      await due()
      await starts()
      assert.deepEqual(await last(), [expected, outcome])
    }
    // A new instruction is a new version of the task.
    await t.instruct('Check the headings as well.')
    await admin.query(
      `INSERT INTO app.agent_site_cap(organization_id,workspace_id,monthly_cents,changed_by,changed_at) VALUES($1,$2,10,'system',1)`,
      [org, a],
    )
    await again(null, 'site_cap')
    await admin.query('DELETE FROM app.agent_site_cap')
    await configure(t.lead, { pace: 'twice_daily' })
    await again('changed', 'changed')
    await configure(t.lead, { budgetCents: 900 })
    await again('changed', 'changed')
    await configure(t.lead, {})
    await admin.query('UPDATE billing.budget SET maximum=10 WHERE id=$1', [t.budget])
    await again(null, 'started')
    // Another budget refuses at admission. The approval ends with it.
    assert.equal((await pass())[0]?.outcome, 'limit')
    assert.deepEqual(await last(), [null, 'limit'])
    const { rows } = await admin.query(
      "SELECT FROM jobs.task_wake WHERE state='open' AND reason='schedule'",
    )
    assert.equal(rows.length, 0)
    await admin.query('UPDATE billing.budget SET maximum=2000 WHERE id=$1', [t.budget])
    // Turning the schedule off also ends a start nobody picked up yet.
    await again(null, 'started')
    assert.equal(await set(false, 1), 'changed')
    const stopped = scheduleOf(await view(), Date.now()).starts.find(
      (row) => row.agentId === t.lead.agentId,
    )!
    assert.equal(stopped.nextStartAt, null)
    assert.equal(stopped.reason, 'off')
    assert.deepEqual(
      (await pass()).filter((o) => o.outcome === 'admitted'),
      [],
    )
    assert.deepEqual(await starts(), [])
  })

  await suite.test('a due task waits visibly until the computer is online', async () => {
    await app.write(owner, (tx) => agents.setEnvironment(tx, org, 'own_computer', 0))
    const key = await issueProposer(
      app,
      owner,
      a,
      { requestId: randomUUID(), client: 'bench', domain: 'garten.example', confirmed: true, hours: 24 },
      'http://127.0.0.1:3100',
    )
    const actor = {
      kind: 'mcp',
      digest: digest(key.token),
      client: key.client,
      resource: key.resource,
    } as const
    const pull = () =>
      pullTask(app, actor, a, {
        workspaceId: a,
        domain: 'garten.example',
        environment: 'own_computer',
        agentId: t.lead.agentId,
        model: t.model,
        requestId: randomUUID(),
      })
    const computer = () => startPass({ store: startStore(shared), own: true, clock: Date.now })
    const { stamp, monthCents } = await view()
    assert.equal(monthCents, 0)
    assert.equal(await set(true, 2, stamp), 'changed')
    await due()
    // Confirmed, but not due yet: the computer gets nothing.
    assert.equal((await pull()).status, 'empty')
    assert.deepEqual(await starts(), [])
    assert.ok((await computer()).includes('waiting'))
    assert.deepEqual(await last(), [null, 'waiting'])
    // Offline for weeks. Still one waiting task.
    await due()
    await computer()
    assert.deepEqual(await last(), [null, 'waiting'])
    const { rows } = await admin.query(
      "SELECT maximum_cents FROM jobs.task_wake WHERE state='open' AND reason='schedule'",
    )
    assert.deepEqual(rows, [{ maximum_cents: 0 }])
    const claimed = await pull()
    assert.equal(claimed.status, 'claimed')
    assert.equal((await pull()).status, 'empty')
  })
})
