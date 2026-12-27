import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { agents, type Database, type Tx } from '@crawlfoundry/database'
import { ProposalId, type WorkBrief } from '@crawlfoundry/contracts/agents'
import { setup } from '../setup.ts'
import { day, agent, org, site, task, admission } from './action-agent-fixture.ts'
import { change } from './closure-fixture.ts'

await test('action center agents, tasks and runs', async (suite) => {
  await using t = await setup()
  const { a, b, c, owner, editor, reader, other } = t.fixture
  const team = t.fixture.org
  const foreign = t.fixture.foreignOrg
  const worker: Database = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const work = <T>(run: (tx: Tx) => Promise<T>) => worker.process(run)

  const lead = agent('strategist', 500)
  const siteLead = agent('strategist', 500, a)
  const writer = agent('content_maker', 300)

  await suite.test('one strategist per scope, with a fixed or the automatic model', async () => {
    assert.equal((await org(t, owner, (tx) => agents.configureAgent(tx, team, lead))).status, 'created')
    const second = agent('strategist', 500)
    assert.equal(
      (await org(t, owner, (tx) => agents.configureAgent(tx, team, second))).status,
      'strategist_exists',
    )
    assert.equal(
      (await org(t, owner, (tx) => agents.configureAgent(tx, team, siteLead))).status,
      'created',
    )
    const raw = (settings: object) =>
      org(t, owner, async (tx) => {
        const result = await tx.execute(
          sql`SELECT app.configure_agent(${team},${randomUUID()},${b},${JSON.stringify(settings)}::jsonb,NULL) AS value`,
        )
        return (result.rows[0]?.value as { status: string }).status
      })
    const base = {
      type: 'strategist',
      name: null,
      instructions: '',
      workTypes: [],
      pace: 'weekly',
      state: 'active',
      budgetCents: 0,
    }
    assert.equal(
      await raw({ ...base, model: { policy: 'fixed', fixedModel: { provider: 'anthropic' } } }),
      'invalid',
    )
    assert.equal(await raw({ ...base, type: 'robot', model: { policy: 'auto' } }), 'invalid')
    // Every run keeps its exact model and price, so the choice may be automatic.
    // Such a strategist is still the only one of its website.
    const auto = { ...agent('strategist', 500, b), model: { policy: 'auto' as const } }
    const made = await org(t, owner, (tx) => agents.configureAgent(tx, team, auto))
    assert.ok(made.status === 'created' && made.agent.model.policy === 'auto')
    assert.equal(await raw({ ...base, model: { policy: 'auto' } }), 'strategist_exists')
    const third = agent('strategist', 500, b)
    assert.equal(
      (await org(t, owner, (tx) => agents.configureAgent(tx, team, third))).status,
      'strategist_exists',
    )
    await org(t, owner, (tx) => agents.removeAgent(tx, team, auto.agentId, made.agent.revision))
  })

  await suite.test('changes need the current revision and a manager', async () => {
    const made = await org(t, owner, (tx) => agents.configureAgent(tx, team, writer))
    assert.equal(made.status, 'created')
    const stale = await org(t, owner, (tx) =>
      agents.configureAgent(tx, team, { ...writer, budgetCents: 200, revision: 5 }),
    )
    assert.equal(stale.status, 'conflict')
    const changed = await org(t, owner, (tx) =>
      agents.configureAgent(tx, team, { ...writer, pace: 'weekly', revision: 1 }),
    )
    assert.ok(
      changed.status === 'changed' && changed.agent.revision === 2 && changed.agent.pace === 'weekly',
    )
    const same = await org(t, owner, (tx) =>
      agents.configureAgent(tx, team, { ...writer, pace: 'weekly', revision: 2 }),
    )
    assert.equal(same.status, 'same')
    for (const who of [editor, reader, other])
      await assert.rejects(
        org(t, who, (tx) => agents.configureAgent(tx, team, agent('watcher', 100))),
        { code: 'forbidden' },
      )
    assert.equal(
      (await org(t, owner, (tx) => agents.setEnvironment(tx, team, 'own_computer', 0))).status,
      'changed',
    )
    assert.equal(
      (await org(t, owner, (tx) => agents.setEnvironment(tx, team, 'own_server', 0))).status,
      'conflict',
    )
  })

  await suite.test('a foreign organization sees nothing', async () => {
    const view = await org(t, owner, (tx) => agents.overview(tx, team))
    assert.deepEqual(
      view.agents.map((x) => x.agentId).sort(),
      [lead.agentId, siteLead.agentId, writer.agentId].sort(),
    )
    assert.equal(view.environment.kind, 'own_computer')
    await assert.rejects(
      org(t, other, (tx) => agents.overview(tx, team)),
      { code: 'forbidden' },
    )
    await assert.rejects(
      org(t, owner, (tx) => agents.overview(tx, foreign)),
      { code: 'forbidden' },
    )
    await assert.rejects(
      org(t, other, (tx) => agents.removeAgent(tx, team, writer.agentId, 2)),
      { code: 'forbidden' },
    )
    const own = await org(t, other, (tx) => agents.configureAgent(tx, foreign, agent('watcher', 100)))
    assert.equal(own.status, 'created')
    // The same agent id cannot be taken over by another organization.
    const takeover = await org(t, other, (tx) =>
      agents.configureAgent(tx, foreign, { ...writer, revision: 2 }),
    )
    assert.equal(takeover.status, 'not_found')
  })

  await suite.test('only the platform environment enables the scheduler and paid starts', async () => {
    const { id } = await task(t, a)
    for (const [kind, revision] of [
      ['own_computer', 1],
      ['own_server', 2],
    ] as const) {
      const view = await org(t, owner, (tx) => agents.overview(tx, team))
      assert.equal(view.environment.kind, kind)
      const schedule = await work((tx) => agents.schedule(tx))
      assert.ok(schedule.some((row) => row.organizationId === foreign))
      assert.ok(!schedule.some((row) => row.organizationId === team))
      const start = await site(t, owner, a, 'start', (tx, s) =>
        agents.startTask(tx, s, id, 100, randomUUID()),
      )
      assert.equal(start.status, 'conflict')
      assert.equal(await work((tx) => agents.admitRun(tx, admission(lead, a, 100))), 'disabled')
      const next = kind === 'own_computer' ? 'own_server' : 'crawlfoundry'
      assert.equal(
        (await org(t, owner, (tx) => agents.setEnvironment(tx, team, next, revision))).status,
        'changed',
      )
    }
    assert.ok((await work((tx) => agents.schedule(tx))).some((row) => row.organizationId === team))
  })

  await suite.test('a task is visible only inside its workspace', async () => {
    const { id } = await task(t, a)
    const record = await site(t, owner, a, 'read', (tx, s) => agents.taskRecord(tx, s, id))
    assert.ok(record)
    assert.deepEqual(record.origin, { kind: 'user', requester: 'user:' + owner.subject })
    assert.equal(record.brief, null)
    const readerView = await site(t, reader, a, 'read', (tx, s) => agents.taskRecord(tx, s, id))
    assert.equal(readerView?.packageId, id)
    await assert.rejects(
      site(t, reader, a, 'start', (tx, s) => agents.startTask(tx, s, id, 100, randomUUID())),
      { code: 'forbidden' },
    )
    await assert.rejects(
      site(t, owner, b, 'read', (tx) => tx.execute(sql`SELECT data.task_record(${a},${id})`)),
      { code: 'forbidden' },
    )
    await assert.rejects(
      site(t, other, a, 'read', (tx, s) => agents.taskRecord(tx, s, id)),
      { code: 'forbidden' },
    )
    await assert.rejects(
      site(t, other, c, 'read', (tx) => tx.execute(sql`SELECT data.task_overlay(${a})`)),
      { code: 'forbidden' },
    )
    const overlay = await site(t, owner, b, 'read', (tx, s) => agents.taskOverlay(tx, s))
    assert.ok(!overlay.some((x) => x.packageId === id))
  })

  await suite.test('brief versions and steps can only be appended', async () => {
    const { id } = await task(t, a)
    const key = randomUUID()
    const added = await site(t, owner, a, 'start', (tx, s) =>
      agents.addInstruction(tx, s, id, 'Keep the tone', key),
    )
    assert.deepEqual(added, { status: 'added', briefVersion: 2 })
    const replay = await site(t, owner, a, 'start', (tx, s) =>
      agents.addInstruction(tx, s, id, 'Keep the tone', key),
    )
    assert.equal(replay.status, 'same')
    const reused = await site(t, owner, a, 'start', (tx, s) =>
      agents.addInstruction(tx, s, id, 'Other words', key),
    )
    assert.equal(reused.status, 'conflict')
    const record = await site(t, owner, a, 'read', (tx, s) => agents.taskRecord(tx, s, id))
    assert.equal(record?.brief?.version, 2)
    assert.deepEqual(
      record?.brief?.body.userInstructions.map((x) => x.text),
      ['Keep the tone'],
    )
    assert.deepEqual(
      record?.steps.map((x) => [x.kind, x.briefVersion]),
      [['instructed', 2]],
    )
    await assert.rejects(
      t.admin.query(`UPDATE data.work_brief SET reason='replanned' WHERE package_id=$1`, [id]),
      { code: '42501' },
    )
    await assert.rejects(t.admin.query(`DELETE FROM data.work_brief WHERE package_id=$1`, [id]), {
      code: '42501',
    })
    await assert.rejects(
      t.admin.query(`UPDATE data.task_step SET summary='changed' WHERE package_id=$1`, [id]),
      { code: '42501' },
    )
    await assert.rejects(t.admin.query(`DELETE FROM data.task_step WHERE package_id=$1`, [id]), {
      code: '42501',
    })
    // Erasing the package removes its history with it.
    await t.admin.query(`DELETE FROM data.work_package WHERE id=$1`, [id])
    const left = await t.admin.query<{ n: string }>(
      `SELECT (SELECT count(*) FROM data.work_brief WHERE package_id=$1)+(SELECT count(*) FROM data.task_step WHERE package_id=$1) AS n`,
      [id],
    )
    assert.equal(Number(left.rows[0]?.n), 0)
  })

  await suite.test('a second start now finds the open wake', async () => {
    const { id } = await task(t, a)
    const first = await site(t, owner, a, 'start', (tx, s) =>
      agents.startTask(tx, s, id, 100, randomUUID()),
    )
    assert.equal(first.status, 'requested')
    assert.equal(first.agentId, siteLead.agentId)
    const second = await site(t, editor, a, 'start', (tx, s) =>
      agents.startTask(tx, s, id, 100, randomUUID()),
    )
    assert.deepEqual([second.status, second.wakeId], ['same', first.wakeId])
    const open = await t.admin.query<{ n: string }>(
      `SELECT count(*) AS n FROM jobs.task_wake WHERE package_id=$1 AND state='open'`,
      [id],
    )
    assert.equal(Number(open.rows[0]?.n), 1)
    const wakes = await work((tx) => agents.openWakes(tx))
    const wake = wakes.find((x) => x.packageId === id)
    assert.ok(wake && wake.wakeId === first.wakeId && wake.maximumCents === 100)
    // The consented maximum binds the run.
    const tooMuch = admission(siteLead, a, 150, { packageId: id, wakeId: wake.wakeId })
    assert.equal(await work((tx) => agents.admitRun(tx, tooMuch)), 'conflict')
    const run = admission(siteLead, a, 0, { packageId: id, wakeId: wake.wakeId })
    assert.equal(await work((tx) => agents.admitRun(tx, run)), 'admitted')
    assert.equal(await work((tx) => agents.admitRun(tx, run)), 'same')
    const generation = await work((tx) => agents.claimRun(tx, run.runId, Date.now()))
    assert.equal(generation, 1)
    const lease = { runId: run.runId, generation: 1 }
    assert.equal(
      await work((tx) =>
        agents.writeStep(tx, lease, id, { kind: 'worked', summary: 'Read the page' }, Date.now()),
      ),
      2,
    )
    assert.equal(
      await work((tx) =>
        agents.settleRun(tx, lease, { state: 'completed', chargedCents: 0 }, Date.now()),
      ),
      'settled',
    )
    const done = await t.admin.query<{ state: string }>(`SELECT state FROM jobs.task_wake WHERE id=$1`, [
      wake.wakeId,
    ])
    assert.equal(done.rows[0]?.state, 'done')
  })

  await suite.test('not now hides a task for 30 days', async () => {
    const { id } = await task(t, a)
    const removed = await site(t, owner, a, 'start', (tx, s) =>
      agents.removeTask(tx, s, id, 'not_now', 'After the launch', randomUUID()),
    )
    assert.equal(removed.status, 'removed')
    const until = removed.until ?? 0
    assert.ok(until > Date.now() + 29 * day && until <= Date.now() + 30 * day)
    const card = async () =>
      (await site(t, owner, a, 'read', (tx, s) => agents.taskOverlay(tx, s))).find(
        (x) => x.packageId === id,
      )
    assert.equal((await card())?.deferredUntil, until)
    const blocked = await site(t, owner, a, 'start', (tx, s) =>
      agents.startTask(tx, s, id, 100, randomUUID()),
    )
    assert.equal(blocked.status, 'deferred')
    assert.equal(await work((tx) => agents.restoreDeferred(tx, Date.now() + 29 * day)), 0)
    assert.equal(await work((tx) => agents.restoreDeferred(tx, until)), 1)
    const back = await card()
    assert.equal(back?.deferredUntil, null)
    assert.equal(back?.lastStep, 'planned')
    const decision = await t.admin.query<{ decision: string | null }>(
      `SELECT decision FROM data.work_package WHERE id=$1`,
      [id],
    )
    assert.equal(decision.rows[0]?.decision, null)
  })

  await suite.test('a lasting reason locks the fingerprint', async () => {
    const fingerprint = 'audit:' + randomUUID()
    const { id } = await task(t, a, fingerprint)
    await assert.rejects(
      site(t, editor, a, 'start', (tx, s) =>
        agents.removeTask(tx, s, id, 'wrong_finding', null, randomUUID()),
      ),
      { code: 'forbidden' },
    )
    const removed = await site(t, owner, a, 'start', (tx, s) =>
      agents.removeTask(tx, s, id, 'wrong_finding', 'The page is fine', randomUUID()),
    )
    assert.equal(removed.status, 'removed')
    const stored = await t.admin.query(
      `SELECT p.decision,d.code,d.source FROM data.work_package p JOIN data.work_dismissal d
       ON d.workspace_id=p.workspace_id AND d.fingerprint=p.fingerprint WHERE p.id=$1`,
      [id],
    )
    assert.deepEqual(stored.rows[0], {
      decision: 'declined',
      code: 'wrong_finding',
      source: 'user:' + owner.subject,
    })
    const record = await site(t, owner, a, 'read', (tx, s) => agents.taskRecord(tx, s, id))
    assert.equal(record?.brief?.reason, 'dismissed')
    assert.deepEqual(
      record?.brief?.body.dismissals.map((x) => x.code),
      ['wrong_finding'],
    )
    // The source erases the package and finds the same finding again.
    await t.admin.query(`DELETE FROM data.work_package WHERE id=$1`, [id])
    const again = await task(t, a, fingerprint)
    assert.equal(again.decision, 'declined')
    const elsewhere = await task(t, b, fingerprint)
    assert.equal(elsewhere.decision, null)
  })

  await suite.test('an agent run writes only through its lease and role', async () => {
    const { id } = await task(t, a)
    const plan = admission(siteLead, a, 0, { packageId: id })
    assert.equal(await work((tx) => agents.admitRun(tx, plan)), 'admitted')
    const lease = {
      runId: plan.runId,
      generation: (await work((tx) => agents.claimRun(tx, plan.runId, Date.now()))) ?? 0,
    }
    assert.equal(lease.generation, 1)
    const agenda = await work((tx) => agents.agenda(tx, lease))
    assert.deepEqual(
      agenda.tasks.map((x) => [x.packageId, x.brief]),
      [[id, null]],
    )
    const now = Date.now()
    const body = {
      goal: 'Shorten the title of the category page',
      origin: { kind: 'site_audit', agentId: siteLead.agentId, runId: plan.runId, at: now },
      assignee: null,
      assignment: null,
      evidence: [],
      rationale: 'The title is cut off in search results.',
      affected: [{ group: 'Pages', items: [{ target: 'https://garten.example/beete' }] }],
      knowledge: [{ topic: 'titles' }],
      constraints: [],
      acceptance: ['Title below 60 characters'],
      approval: { start: false, publish: true },
      budgetCapCents: null,
      verify: { method: 'next_crawl' },
      userInstructions: [],
      dismissals: [],
      wakes: [],
    } satisfies WorkBrief
    assert.equal(await work((tx) => agents.writeBrief(tx, lease, id, 'created', body, 0, now)), 1)
    assert.equal(await work((tx) => agents.writeBrief(tx, lease, id, 'created', body, 0, now)), null)
    const assigned = {
      ...body,
      assignee: writer.agentId,
      assignment: {
        agent: writer.agentId,
        provider: 'crawlfoundry',
        model: 'cf-agent-1',
        chosenBy: 'strategist',
        reason: 'Content task',
        decidedAt: now,
        briefVersion: 2,
      },
    } satisfies WorkBrief
    assert.equal(await work((tx) => agents.writeBrief(tx, lease, id, 'assigned', assigned, 1, now)), 2)
    assert.equal(
      await work((tx) =>
        agents.writeStep(
          tx,
          lease,
          id,
          { kind: 'planned', summary: 'Assigned to the content maker' },
          now,
        ),
      ),
      1,
    )
    await assert.rejects(
      work((tx) => agents.writeStep(tx, lease, id, { kind: 'removed', summary: 'Gone' }, now)),
      { code: 'forbidden' },
    )
    const woken = await work((tx) =>
      agents.wakeAgent(tx, lease, id, writer.agentId, 'agent', 'Please start', now),
    )
    assert.deepEqual([woken.status, woken.created], ['ok', true])
    await assert.rejects(
      work((tx) =>
        agents.propose(
          tx,
          lease,
          id,
          ProposalId.parse(randomUUID()),
          'Change it',
          { steps: ['Edit'], pages: [] },
          now,
        ),
      ),
      { code: 'forbidden' },
    )
    await assert.rejects(
      work((tx) => agents.renewRun(tx, { ...lease, generation: 2 }, now)),
      { code: 'forbidden' },
    )
    assert.equal(
      await work((tx) => agents.runEvent(tx, lease, 'note', { tool: 'seo_knowledge' }, now)),
      1,
    )
    assert.equal(
      await work((tx) => agents.settleRun(tx, lease, { state: 'completed', chargedCents: 0 }, now)),
      'settled',
    )

    const wake = (await work((tx) => agents.openWakes(tx))).find((x) => x.packageId === id)
    assert.equal(wake?.targetAgent, writer.agentId)
    const make = admission(writer, a, 0, { packageId: id, wakeId: wake?.wakeId ?? null })
    assert.equal(await work((tx) => agents.admitRun(tx, make)), 'admitted')
    const maker = {
      runId: make.runId,
      generation: (await work((tx) => agents.claimRun(tx, make.runId, now))) ?? 0,
    }
    await assert.rejects(
      work((tx) => agents.writeBrief(tx, maker, id, 'replanned', assigned, 2, now)),
      { code: 'forbidden' },
    )
    const proposal = ProposalId.parse(randomUUID())
    const steps = {
      steps: ['Set the title to "Beete planen"'],
      pages: [{ url: 'https://garten.example/beete' }],
    }
    assert.equal(
      await work((tx) => agents.propose(tx, maker, id, proposal, 'New title', steps, now)),
      'ready',
    )
    assert.equal(
      await work((tx) => agents.propose(tx, maker, id, proposal, 'New title', steps, now)),
      'same',
    )
    assert.equal(
      await work((tx) => agents.settleRun(tx, maker, { state: 'completed', chargedCents: 0 }, now)),
      'settled',
    )
    const approval = await site(t, owner, a, 'start', async (tx, s) => {
      const request = { proposalId: proposal, briefVersion: 2, revision: s.revision }
      const review = await agents.reviewTask(tx, s, id, request)
      assert.equal(review.status, 'review')
      return { ...request, target: 'result' as const, key: review.key, expiresAt: review.expiresAt }
    })
    const anotherSession = { ...owner, sessionId: randomUUID() }
    await t.admin.query(
      `INSERT INTO auth.session(id,token,"userId","expiresAt","createdAt","updatedAt")
       VALUES($1,$2,$3,now()+interval '1 hour',now(),now())`,
      [anotherSession.sessionId, randomUUID(), owner.subject],
    )
    assert.equal(
      (await site(t, anotherSession, a, 'start', (tx, s) => agents.approveTask(tx, s, id, approval)))
        .status,
      'conflict',
    )
    assert.equal(
      (await site(t, owner, b, 'start', (tx, s) => agents.approveTask(tx, s, id, approval))).status,
      'not_found',
    )
    for (const statement of [
      sql`SELECT data.task_approve(${a},${id},'result')`,
      sql`SELECT data.apply_task_approval(${a},${id},'result')`,
    ])
      await assert.rejects(
        site(t, owner, a, 'start', (tx) => tx.execute(statement)),
        { code: 'forbidden' },
      )
    await t.admin.query('UPDATE data.change_proposal SET summary=$1 WHERE id=$2', ['New text', proposal])
    assert.equal(
      (await site(t, owner, a, 'start', (tx, s) => agents.approveTask(tx, s, id, approval))).status,
      'conflict',
    )
    await t.admin.query('UPDATE data.change_proposal SET summary=$1 WHERE id=$2', [
      'New title',
      proposal,
    ])
    await assert.rejects(
      site(t, editor, a, 'start', (tx, s) => agents.approveTask(tx, s, id, approval)),
      { code: 'forbidden' },
    )
    assert.equal(
      (await site(t, owner, a, 'start', (tx, s) => agents.approveTask(tx, s, id, approval))).status,
      'approved',
    )
    assert.equal(
      (await site(t, owner, a, 'start', (tx, s) => agents.approveTask(tx, s, id, approval))).status,
      'same',
    )
    assert.equal(
      (
        await site(t, owner, a, 'start', (tx, s) =>
          agents.approveTask(tx, s, id, { target: 'start', key: randomUUID() }),
        )
      ).status,
      'approved',
    )
    const record = await site(t, owner, a, 'read', (tx, s) => agents.taskRecord(tx, s, id))
    assert.deepEqual(
      record?.steps.map((x) => x.kind),
      ['planned', 'decided', 'decided'],
    )
    assert.equal(record?.proposal?.state, 'approved')
    assert.equal(record?.brief?.agentId, writer.agentId)
    const card = (await site(t, owner, a, 'read', (tx, s) => agents.taskOverlay(tx, s))).find(
      (x) => x.packageId === id,
    )
    assert.deepEqual(
      [card?.requester, card?.assignment?.chosenBy, card?.briefVersion],
      ['user:' + owner.subject, 'strategist', 2],
    )

    // The rest of the way to the result is in impact.test.ts.
    const live = now - 29 * day
    await t.admin.query(
      `UPDATE data.work_package SET decision='applied',decided_at=$2,decided_by=$3 WHERE id=$1`,
      [id, live, owner.subject],
    )
    const impact = await site(t, owner, a, 'read', (tx, s) => agents.impact(tx, s))
    assert.deepEqual(
      impact.map((x) => [x.packageId, x.state, x.liveAt, x.agentId, x.chargedCents]),
      [[id, 'measuring', live, writer.agentId, 0]],
    )
    const planned = await work((tx) => agents.schedule(tx))
    assert.ok(planned.some((x) => x.agentId === siteLead.agentId && x.workspaceId === a))
    // Organization-wide agents serve only their own organization's websites.
    assert.ok(planned.some((x) => x.agentId === lead.agentId && x.workspaceId === b))
    assert.ok(!planned.some((x) => x.agentId === lead.agentId && x.workspaceId === c))
    await work((tx) => agents.maintain(tx, now))
  })

  await suite.test('admission stops at the agent budget, the website cap and the balance', async () => {
    await t.admin.query('UPDATE billing.wallet SET balance=10000 WHERE organization_id=$1', [team])
    const first = admission(writer, a, 200)
    assert.equal(await work((tx) => agents.admitRun(tx, first)), 'admitted')
    assert.equal(await work((tx) => agents.admitRun(tx, admission(writer, a, 200))), 'agent_budget')
    assert.equal(
      (await site(t, owner, a, 'start', (tx, s) => agents.setSiteCap(tx, s, 250))).status,
      'changed',
    )
    assert.equal(await work((tx) => agents.admitRun(tx, admission(writer, a, 100))), 'site_cap')
    await site(t, owner, a, 'start', (tx, s) => agents.setSiteCap(tx, s, null))
    const wallet = await t.admin.query<{ reserved: number }>(
      'SELECT reserved FROM billing.wallet WHERE organization_id=$1',
      [team],
    )
    await t.admin.query('UPDATE billing.wallet SET balance=$2 WHERE organization_id=$1', [
      team,
      Number(wallet.rows[0]?.reserved) + 50,
    ])
    assert.equal(await work((tx) => agents.admitRun(tx, admission(writer, a, 100))), 'balance')
    await t.admin.query('UPDATE billing.wallet SET balance=10000 WHERE organization_id=$1', [team])

    const generation = await work((tx) => agents.claimRun(tx, first.runId, Date.now()))
    assert.equal(generation, 1)
    assert.equal(await work((tx) => agents.claimRun(tx, first.runId, Date.now())), null)
    const lease = { runId: first.runId, generation: 1 }
    const stale = { runId: first.runId, generation: 0 }
    assert.equal(
      await work((tx) =>
        agents.settleRun(tx, stale, { state: 'completed', chargedCents: 150 }, Date.now()),
      ),
      'conflict',
    )
    assert.equal(
      await work((tx) =>
        agents.settleRun(tx, lease, { state: 'completed', chargedCents: 201 }, Date.now()),
      ),
      'invalid',
    )
    assert.equal(
      await work((tx) =>
        agents.settleRun(tx, lease, { state: 'completed', chargedCents: 150 }, Date.now()),
      ),
      'settled',
    )
    assert.equal(
      await work((tx) =>
        agents.settleRun(tx, lease, { state: 'completed', chargedCents: 150 }, Date.now()),
      ),
      'same',
    )
    const second = admission(writer, b, 150)
    assert.equal(await work((tx) => agents.admitRun(tx, second)), 'admitted')
    await work((tx) => agents.claimRun(tx, second.runId, Date.now()))
    assert.equal(
      await work((tx) =>
        agents.settleRun(
          tx,
          { runId: second.runId, generation: 1 },
          { state: 'completed', chargedCents: 150 },
          Date.now(),
        ),
      ),
      'settled',
    )
    const view = await org(t, owner, (tx) => agents.overview(tx, team))
    const used = view.agents.find((x) => x.agentId === writer.agentId)
    assert.deepEqual([used?.state, used?.pausedBy, used?.monthUsedCents], ['paused', 'budget', 300])
    assert.equal(await work((tx) => agents.admitRun(tx, admission(writer, a, 0))), 'paused')
    const runs = await site(t, owner, a, 'read', (tx, s) => agents.runs(tx, s))
    const charged = runs.runs.find((x) => x.runId === first.runId)
    assert.deepEqual([charged?.state, charged?.chargedCents], ['completed', 150])
    const hidden = await site(t, editor, a, 'read', (tx, s) => agents.runs(tx, s))
    assert.equal(hidden.costs, true)
    const now = new Date()
    assert.equal(used?.budgetPauseUntil, Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
    await work(agents.expireStarts)
    const read = () => org(t, owner, (tx) => agents.overview(tx, team))
    assert.equal((await read()).agents.find((x) => x.agentId === writer.agentId)?.state, 'paused')

    const manual = { ...agent('watcher', 500, a), state: 'paused' as const }
    await org(t, owner, (tx) => agents.configureAgent(tx, team, manual))
    await t.admin.query(
      'UPDATE app.agent SET budget_pause_until=app.utc_month_start($1) WHERE id=$2 AND organization_id=$3',
      [Date.now(), writer.agentId, team],
    )
    const beside = await t.worker()
    stack.defer(() => beside.close())
    // Keep the first sweep's transaction open while the other worker scans the same month.
    await work(async (tx) => {
      await agents.expireStarts(tx)
      await beside.process(async (otherTx) => {
        await otherTx.execute(sql`SET LOCAL lock_timeout='2s'`)
        await agents.plannedAgents(otherTx, true)
      })
    })
    assert.equal((await read()).agents.find((x) => x.agentId === writer.agentId)?.state, 'active')
    await work(agents.expireStarts)
    const after = await read()
    const active = after.agents.find((x) => x.agentId === writer.agentId)
    assert.partialDeepStrictEqual(active, {
      state: 'active',
      pausedBy: null,
      budgetPauseUntil: null,
      revision: used.revision + 1,
    })
    assert.partialDeepStrictEqual(
      after.agents.find((x) => x.agentId === manual.agentId),
      {
        state: 'paused',
        pausedBy: 'user',
        budgetPauseUntil: null,
      },
    )
    await assert.rejects(
      org(t, other, (tx) => agents.overview(tx, team)),
      { code: 'forbidden' },
    )
  })

  await suite.test('restoring a site or organization never resumes a budget pause', async () => {
    for (const [kind, target, id] of [
      ['site', a, siteLead.agentId],
      ['organization', team, writer.agentId],
    ] as const) {
      await t.admin.query(
        `UPDATE app.agent SET state='paused',paused_by='budget',budget_pause_until=app.utc_month_start($1)
         WHERE id=$2 AND organization_id=$3`,
        [Date.now(), id, team],
      )
      const read = async () =>
        (
          await t.admin.query<{
            state: string
            paused_by: string | null
            budget_pause_until: string | null
          }>(
            'SELECT state,paused_by,budget_pause_until FROM app.agent WHERE id=$1 AND organization_id=$2',
            [id, team],
          )
        ).rows[0]
      assert.equal((await read())?.paused_by, 'budget')
      const archive = await change(t, owner, team, { kind, target, action: 'archive' })
      assert.partialDeepStrictEqual(archive, { action: 'archive' })
      const paused = { state: 'paused', paused_by: 'user', budget_pause_until: null }
      assert.deepEqual(await read(), paused)
      await work(agents.expireStarts)
      const restore = await change(t, owner, team, { kind, target, action: 'restore' })
      assert.partialDeepStrictEqual(restore, { action: 'restore' })
      await work(agents.expireStarts)
      assert.deepEqual(await read(), paused)
    }
  })
})
