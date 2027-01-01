// What is new since the last question and what waits for a person (updates.sql, core/updates.ts).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { UpdateEvent, UpdatesQuery } from '@crawlfoundry/contracts/updates'
import { automationService, cancelAudit, startAudit, updateService } from '@crawlfoundry/core'
import { accessRequests, agents, type Principal } from '@crawlfoundry/database'
import { sql } from 'drizzle-orm'
import { setup, standard } from '../setup.ts'
import { admission, agent, org as asTeam, task } from './action-agent-fixture.ts'
import { code } from './keyword-discovery-fixture.ts'

await test('an agent reads on where it stopped and sees what waits for a person', async (suite) => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { a, b, c, org, foreignOrg, owner, reader, other } = t.fixture
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const service = updateService(t.app, 0)
  const told = (items: UpdateEvent[]) => items.map((item) => item.kind)
  let cursor = (await service.events(owner, org)).cursor
  const next = async (more: UpdatesQuery = {}) => {
    await setTimeout(5)
    const page = await service.events(owner, org, { cursor, ...more })
    cursor = page.cursor
    return page
  }
  assert.deepEqual((await next()).items, [])

  const lead = agent('strategist', 500)
  await asTeam(t, owner, (tx) => agents.configureAgent(tx, org, lead))
  const { id: taskId } = await task(t, a)
  const run = admission(lead, a, 0, { packageId: taskId })
  assert.equal(await worker.process((tx) => agents.admitRun(tx, run)), 'admitted')
  await worker.process((tx) => agents.claimRun(tx, run.runId, Date.now()))
  const lease = { runId: run.runId, generation: 1 }
  const question = 'Which word must stay in the title?'

  const stamp = async (who: Principal, team: OrganizationId) => {
    const { rows } = await t.app.read(who, (tx) =>
      tx.execute(sql`SELECT app.org_info(${team}::uuid)->>'accessRevision' AS value`),
    )
    return String(rows[0]?.value)
  }

  await suite.test('ended runs, steps of tasks and messages come once and in order', async () => {
    const { operationId } = await startAudit(t.app, owner, a, randomUUID(), standard)
    assert.deepEqual(
      (await next()).items.filter(({ kind }) => kind === 'run'),
      [],
      'a running crawl is not news',
    )
    await cancelAudit(t.app, owner, a, operationId, { confirmed: true })
    await worker.process((tx) =>
      agents.writeStep(
        tx,
        lease,
        taskId,
        { kind: 'waitingForUser', summary: question, costCents: 0 },
        Date.now(),
      ),
    )
    const plan = await automationService(t.app).createSchedule(owner, a, {
      toolKind: 'audit',
      name: 'Crawl',
      scope: { kind: 'audit', mode: 'standard', maxPages: 50 },
      rhythm: { frequency: 'weekly', timezone: 'UTC', timeOfDay: '06:00', startDate: '2026-01-01' },
    })
    for (const who of [owner, reader])
      await t.admin.query(
        `INSERT INTO app.automation_notification(workspace_id,organization_id,schedule_id,recipient_user_id,event,title,message,created_at)
         VALUES ($1,$2,$3,$4,'finished','Crawl: Fertig','Fertig',$5)`,
        [a, org, plan.id, who.subject, Date.now()],
      )
    const page = await next({ limit: 2 })
    assert.deepEqual([page.items.length, page.more, page.pollAfterSeconds], [2, true, 30])
    const rest = await next()
    assert.equal(rest.more, false)
    const items = [...page.items, ...rest.items]
    assert.deepEqual(told(items), ['run', 'task', 'notification'])
    const [ended, step] = items
    assert.ok(ended?.kind === 'run' && step?.kind === 'task')
    assert.deepEqual([ended.run.id, ended.run.state, ended.workspaceId], [operationId, 'cancelled', a])
    assert.deepEqual([step.taskId, step.step, step.summary], [taskId, 'waitingForUser', question])
    assert.deepEqual((await next()).items, [])

    // Two earlier notices used to fill the SQL page and hide the only task forever.
    await t.admin.query(
      `INSERT INTO app.automation_notification(workspace_id,organization_id,schedule_id,recipient_user_id,event,title,message,created_at)
       SELECT $1,$2,$3,$4,'finished','Crawl','Fertig',$5::bigint-n FROM generate_series(1,2) n`,
      [a, org, plan.id, owner.subject, step.at],
    )
    const filter = { sites: [a], kinds: ['task' as const], limit: 1 }
    const before = await service.events(owner, org, filter, step.at)
    assert.deepEqual(before.items, [])
    const only = await service.events(owner, org, { ...filter, cursor: `${step.at - 2}.` })
    assert.deepEqual(only.items, [step])
    assert.equal(only.more, false)
    assert.deepEqual((await service.events(owner, org, { ...filter, cursor: only.cursor })).items, [])
  })

  await suite.test(
    'a request for more access is news for both sides and a waiting approval',
    async () => {
      const ask = async () =>
        t.app.write(reader, async (tx) =>
          accessRequests.ask(tx, org, await stamp(reader, org), {
            target: { kind: 'site', workspaceId: a },
            level: 'edit',
            reason: 'Texte bearbeiten',
          }),
        )
      assert.ok('requestId' in (await ask()))
      const [asked] = (await next()).items
      assert.ok(asked?.kind === 'approval')
      assert.deepEqual(
        [asked.state, asked.mine, asked.workspaceId, asked.reason],
        [...['open', false, a, 'Texte bearbeiten']],
      )
      const mine = await service.approvals(reader, org, { mine: true })
      assert.partialDeepStrictEqual(mine.items, [
        { kind: 'access', mine: true, decides: false, level: 'edit', workspaceId: a },
      ])
      const open = await service.approvals(owner, org, { kinds: ['access'] })
      assert.partialDeepStrictEqual(open, {
        total: 1,
        items: [{ id: asked.requestId, mine: false, decides: true, title: 'garten.example' }],
      })

      const since = (await service.events(reader, org)).cursor
      await t.app.write(owner, async (tx) =>
        accessRequests.decide(tx, org, await stamp(owner, org), asked.requestId, {
          decision: 'decline',
          reason: 'Später',
        }),
      )
      await setTimeout(5)
      const answered = await service.events(reader, org, { cursor: since, kinds: ['approval'] })
      assert.partialDeepStrictEqual(answered.items, [
        { state: 'declined', mine: true, reason: 'Später', requestId: asked.requestId },
      ])
      assert.equal((await service.approvals(owner, org, { kinds: ['access'] })).total, 0)
    },
  )

  await suite.test('questions, finished changes and a company profile wait for an answer', async () => {
    const waiting = async () =>
      (await service.approvals(owner, org)).items.map(({ kind, title, taskId: id }) => [kind, title, id])
    assert.deepEqual(await waiting(), [['result', question, taskId]])
    await t.admin.query(
      `INSERT INTO data.change_proposal(id,workspace_id,package_id,run_id,source,instruction,summary,state,actor,brief_version,created_at)
       VALUES ($1,$2,$3,$4,'instruction','{}','Neuer Titel','ready',$5,1,$6)`,
      [randomUUID(), a, taskId, run.runId, 'agent:' + lead.agentId, Date.now()],
    )
    assert.deepEqual(await waiting(), [['result', 'Neuer Titel', taskId]])
    await t.admin.query(
      `INSERT INTO data.company_proposal(id,workspace_id,run_id,body,state,created_at)
       VALUES ($1,$2,$3,'{}','open',$4)`,
      [randomUUID(), a, run.runId, Date.now() + 1],
    )
    const first = await service.approvals(owner, org, { limit: 1 })
    assert.deepEqual([first.items[0]?.kind, first.total], ['profile', 2])
    const second = await service.approvals(owner, org, { limit: 1, cursor: first.nextCursor! })
    assert.deepEqual([second.items[0]?.kind, second.nextCursor], ['result', null])
    assert.ok((await service.approvals(owner, org)).items.every((item) => item.decides))
    assert.ok((await service.approvals(reader, org)).items.every((item) => !item.decides))
  })

  await suite.test('nobody reads a foreign organization or website', async () => {
    assert.deepEqual((await service.approvals(owner, org, { sites: [b] })).items, [])
    assert.deepEqual((await service.events(owner, org, { sites: [b] })).items, [])
    for (const read of [service.events, service.approvals]) {
      assert.equal(await code(() => read(owner, foreignOrg)), 'not_found')
      assert.equal(await code(() => read(other, org)), 'not_found')
      assert.equal(await code(() => read(owner, org, { sites: [c] })), 'not_found')
    }
    assert.deepEqual((await service.events(other, foreignOrg)).items, [])
  })
})
