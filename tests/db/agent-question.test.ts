import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ProposalId, TaskReview } from '@crawlfoundry/contracts/agents'
import { dashboard, dashboardStates, ordersPage } from '@crawlfoundry/core'
import { defaultAgentModel, runAgent } from '@crawlfoundry/core/agent-loop'
import { addInstruction, InstructionAdded, TaskBoard } from '@crawlfoundry/core/tasks'
import { agents } from '@crawlfoundry/database'
import { runStore } from '../../apps/worker/src/agent/store.ts'
import { call, fakeModels, reply } from '../fast/agent-loop-fixture.ts'
import { setup } from '../setup.ts'
import { admission, agent, org } from './action-agent-fixture.ts'
import { externalAgentLab } from './external-agent-fixture.ts'

await test('a full task reserves one answer for its open question', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { owner, reader, a } = t.fixture
  const { work, current } = await externalAgentLab(t, stack, 0, 'unused', defaultAgentModel)
  const id = await work()
  const instruction = () => addInstruction(t.app, owner, a, id, { key: randomUUID(), text: 'Keep.' })
  for (let n = 1; n < 50; n++) await instruction()
  await assert.rejects(instruction(), { code: 'limit_reached' })
  await t.admin.query(
    `INSERT INTO data.task_step(workspace_id,package_id,seq,at,actor,kind,summary,brief_version)
     SELECT $1,$2,n,1,'system',CASE WHEN n=200 THEN 'asked' ELSE 'worked' END,'Title?',1
     FROM generate_series((SELECT max(seq)+1 FROM data.task_step WHERE workspace_id=$1 AND package_id=$2),200) n`,
    [a, id],
  )
  const answer = { key: randomUUID(), text: 'Garten', replyTo: 200 }
  await assert.rejects(addInstruction(t.app, reader, a, id, answer), { code: 'forbidden' })
  assert.equal((await addInstruction(t.app, owner, a, id, answer)).status, 'added')
  assert.equal((await addInstruction(t.app, owner, a, id, answer)).status, 'same')
  const task = await current(id)
  assert.partialDeepStrictEqual(task.steps.at(-1), { seq: 201, kind: 'answered', replyTo: 200 })
  assert.equal(task.summary?.userInstructions.length, 51)
  await assert.rejects(instruction(), { code: 'limit_reached' })
  await assert.rejects(addInstruction(t.app, owner, a, id, { ...answer, key: randomUUID() }), {
    code: 'conflict',
  })
})

await test('a question survives later checks and only the instructed result can be approved', async () => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { owner, reader, editor, a, b } = t.fixture
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const { lead, api, current, work } = await externalAgentLab(t, stack, 0, 'unused', defaultAgentModel)
  const maker = agent('content_maker', 0, a)
  const watcher = agent('watcher', 0, a)
  for (const member of [maker, watcher]) {
    const saved = await org(t, owner, (tx) => agents.configureAgent(tx, t.fixture.org, member))
    assert.equal(saved.status, 'created')
  }
  const packageId = await work()
  const path = '/tasks/' + packageId
  const store = runStore(worker)
  type Member = Pick<agents.Admission, 'agentId'>
  const admit = async (member: Member, wakeId: agents.Admission['wakeId'] = null) => {
    const run = admission(member, a, 0, {
      packageId,
      briefVersion: (await current(packageId)).briefVersion,
      wakeId,
      model: defaultAgentModel,
      priceVersion: null,
    })
    assert.equal(await worker.process((tx) => agents.admitRun(tx, run)), 'admitted')
    return run.runId
  }
  const claim = async (member: Member) => {
    const runId = await admit(member)
    const generation = await store.claim(runId, Date.now())
    assert.ok(generation)
    return { runId, generation }
  }
  const execute = async (
    member: Member,
    command: ReturnType<typeof call>,
    wakeId: agents.Admission['wakeId'] = null,
  ) => {
    const model = fakeModels(() => reply([command, call('finish', { summary: 'Complete' })]))
    const result = await runAgent(await admit(member, wakeId), { ...model.deps, store, clock: Date.now })
    assert.ok(result.status === 'settled' && result.state === 'completed' && result.chargedCents === 0)
    assert.equal(model.requests.length, 1)
    return model.requests[0]!.messages[1]!.content
  }

  const earlier = await claim(lead)
  const brief = (await store.agenda(earlier)).tasks[0]?.brief
  assert.ok(brief)
  const question = 'Which word must stay in the title?'
  await execute(lead, call('ask_user', { packageId, question }))
  assert.equal((await current(packageId)).steps.at(-1)?.summary, question)
  // The other run saw the same brief before the question was asked.
  assert.equal(
    await store.brief(earlier, packageId, 'replanned', brief.body, brief.version, Date.now()),
    null,
  )
  assert.equal(
    (await store.wake(earlier, packageId, maker.agentId, 'agent', 'Start', Date.now())).status,
    'invalid',
  )
  await store.settle(earlier, { state: 'completed', chargedCents: 0 }, Date.now())
  const lease = await claim(watcher)
  for (let i = 0; i < 21; i++)
    await store.step(lease, packageId, { kind: 'checked', summary: 'Checked page ' + i }, Date.now())
  const board = TaskBoard.parse(await (await api('/tasks')).json())
  assert.deepEqual([board.tasks[0]?.lane, (await current(packageId)).lane], ['review', 'review'])
  const latest = (await store.agenda(lease)).tasks[0]
  assert.equal(latest?.steps.length, 20)
  assert.ok(latest.steps.every((step) => step.kind === 'checked'))
  assert.deepEqual(latest.progress, { handbacks: 0, waitingForUser: true })
  await store.settle(lease, { state: 'completed', chargedCents: 0 }, Date.now())

  const { view } = await dashboard(t.app, owner)
  assert.ok(view)
  const filter = { view, workspaceId: a }
  const { agents: counts, items } = await dashboardStates(t.app, owner, { ...filter, figures: '1' })
  assert.equal(items?.[0]?.agents?.costCents, 0)
  assert.deepEqual(counts, { running: 0, waiting: 1, completed: 2 })
  // The same task succeeded later. What the failed run cost still belongs to the total.
  const book = (state: string, cents: number) =>
    t.admin.query(
      'UPDATE jobs.agent_run SET state=$2,maximum_cents=$3,charged_cents=$3,price_version=NULLIF($3,0) WHERE id=$1',
      [earlier.runId, state, cents],
    )
  await book('failed', 4)
  const paid = await dashboardStates(t.app, owner, { ...filter, figures: '1' })
  assert.equal(paid.items?.[0]?.agents?.costCents, 4)
  assert.ok(!paid.states.some((row) => row.state === 'failed'))
  await book('completed', 0)
  const waiting = await ordersPage(t.app, owner, { ...filter, agentState: 'waiting' })
  assert.equal(waiting.total, 1)
  assert.partialDeepStrictEqual(waiting.rows[0], { kind: 'agent', detail: { agentId: lead.agentId } })
  const live = await dashboardStates(t.app, owner, {
    ...filter,
    from: Date.now() + 1,
    currentAgents: 'yes',
    figures: '1',
  })
  assert.deepEqual(live.agents, { running: 0, waiting: waiting.total, completed: 0 })
  assert.equal(live.items?.[0]?.agents, undefined)
  const span = { ...filter, from: 0, to: 1 }
  assert.equal((await dashboardStates(t.app, owner, span)).agents.completed, 0)
  assert.equal((await ordersPage(t.app, owner, { ...span, agentState: 'completed' })).total, 0)

  const plan = call('plan_task', {
    packageId,
    goal: 'Shorten the title',
    rationale: 'Too long',
    assignee: maker.agentId,
    reason: 'Write the title',
    acceptance: ['Keep the chosen word'],
    knowledge: [],
    verify: { method: 'observe' },
  })
  const wakes = () => worker.process((tx) => agents.openWakes(tx))
  assert.match(await execute(lead, plan), /"waitingForUser":true/)
  assert.equal((await wakes()).length, 0)
  const answer = { key: randomUUID(), text: 'Keep Garten.' }
  const respond = (input: typeof answer, user = owner, site = a) =>
    api(path + '/instructions', input, user, site)
  assert.equal((await respond(answer, owner, b)).status, 404)
  assert.equal((await respond(answer, reader)).status, 403)
  const added = InstructionAdded.parse(await (await respond(answer)).json())
  assert.equal(added.status, 'added')
  await assert.rejects(dashboardStates(t.app, owner, filter), { code: 'conflict' })
  const { view: updated } = await dashboard(t.app, owner)
  assert.ok(updated && updated !== view)
  const refreshed = { ...filter, view: updated }
  assert.deepEqual((await dashboardStates(t.app, owner, refreshed)).agents, {
    running: 0,
    waiting: 0,
    completed: 4,
  })
  assert.equal((await ordersPage(t.app, owner, { ...refreshed, agentState: 'waiting' })).total, 0)
  assert.equal(added.briefVersion, brief.version + 1)
  assert.deepEqual(InstructionAdded.parse(await (await respond(answer)).json()), {
    ...added,
    status: 'same',
  })
  assert.equal((await respond({ ...answer, text: 'Different answer.' })).status, 409)
  assert.equal((await wakes()).length, 0)
  assert.deepEqual(
    (await current(packageId)).summary?.userInstructions.map(({ text }) => text),
    ['Shorten the category title.', answer.text],
  )
  const context = await execute(lead, plan)
  assert.match(context, /"waitingForUser":false/)
  assert.ok(context.includes(answer.text))
  const [wake] = await wakes()
  assert.equal(wake?.targetAgent, maker.agentId)
  const propose = (text: string) =>
    call('propose_instruction', { packageId, summary: text, steps: [text], pages: [] })
  await execute(maker, propose('Use Garten'), wake.wakeId)
  const review = async () => {
    const { revision, briefVersion, proposal } = await current(packageId)
    assert.ok(proposal && proposal.state === 'ready')
    const params = { revision, briefVersion, proposalId: proposal.proposalId }
    const proof = await api(path + '/review', params)
    assert.equal(proof.status, 200)
    const { key, expiresAt } = TaskReview.parse(await proof.json())
    return { ...params, target: 'result', key, expiresAt }
  }
  const stale = await review()
  const writing = await claim(maker)
  assert.equal((await respond({ key: randomUUID(), text: 'Add Berlin too.' })).status, 200)
  assert.equal((await api(path + '/approve', stale)).status, 409)
  // A response generated before the new instruction cannot acquire its version.
  assert.equal(
    await store.propose(
      writing,
      packageId,
      ProposalId.parse(randomUUID()),
      'Old',
      { steps: ['Old'], pages: [] },
      Date.now(),
    ),
    'conflict',
  )
  await store.settle(writing, { state: 'completed', chargedCents: 0 }, Date.now())
  await execute(maker, propose('Use Garten Berlin'))
  const approved = await review()
  assert.equal((await api(path + '/approve', approved, owner, b)).status, 404)
  assert.equal((await api(path + '/approve', approved, editor)).status, 403)
  assert.equal((await api(path + '/approve', approved)).status, 200)
  const done = await current(packageId)
  assert.equal(done.proposal?.state, 'approved')
  assert.equal(done.proposal?.summary, 'Use Garten Berlin')
})
