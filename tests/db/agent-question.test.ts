import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ProposalId, TaskReview } from '@crawlfoundry/contracts/agents'
import { defaultAgentModel, runAgent } from '@crawlfoundry/core/agent-loop'
import { InstructionAdded, TaskBoard } from '@crawlfoundry/core/tasks'
import { agents } from '@crawlfoundry/database'
import { runStore } from '../../apps/worker/src/agent/store.ts'
import { call, fakeModels, reply } from '../fast/agent-loop-fixture.ts'
import { setup } from '../setup.ts'
import { admission, agent, org } from './action-agent-fixture.ts'
import { externalAgentLab } from './external-agent-fixture.ts'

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
    return { ...params, target: 'result', ...TaskReview.parse(await proof.json()) }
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
