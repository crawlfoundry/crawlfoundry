// A person hands a result of the team back: it stays readable, nobody can approve it any more, and
// the next run starts only through a person or the confirmed schedule, with the new words.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { StartQuote, TaskReview } from '@crawlfoundry/contracts/agents'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { platformGateway, runAgent, schedulePass } from '@crawlfoundry/core/agent-loop'
import { startPass } from '@crawlfoundry/core/agent-starts'
import { addInstruction, taskBoard } from '@crawlfoundry/core/tasks'
import { claimWork, createTask, readTask, submitResult } from '@crawlfoundry/core/task-work'
import { agents } from '@crawlfoundry/database'
import { agentMeter, knowledgePort, runStore } from '@crawlfoundry/worker/agent'
import { pricing, schedulerStore, startStore } from '../../apps/worker/src/agent/store.ts'
import { setup } from '../setup.ts'
import { directTaskFixture } from './agent-direct-fixture.ts'

await test('a returned result waits for the next confirmed run', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const t = await directTaskFixture(stack)
  const { a, admin, app, db, org, owner, reader, lead, maker, packageId, path, post } = t
  const asked: string[] = []
  const answers: object[][] = []
  const models = platformGateway(t.hub.profile, ({ body }) => {
    asked.push(body!)
    return Promise.resolve(
      JSON.stringify({
        id: randomUUID(),
        choices: [{ message: { content: 'Done', tool_calls: answers.shift() ?? [] } }],
        usage: { prompt_tokens: 10, completion_tokens: 20, cost: '0.01' },
      }),
    )
  })
  // The service runs whatever somebody approved, and nothing else.
  async function work(...tools: object[]) {
    if (tools.length) answers.push(tools)
    const pass = await schedulePass({
      store: schedulerStore(db, pricing(db, () => 'selfhost').price),
      models,
      knowledgeVersion: 'test',
      clock: Date.now,
    })
    const runs = pass.flatMap((run) => (run.outcome === 'admitted' ? [run.runId] : []))
    for (const runId of runs)
      await runAgent(runId, {
        store: runStore(db),
        models,
        knowledge: knowledgePort(),
        meter: agentMeter(db),
        channel: () => Promise.resolve('selfhost'),
        clock: Date.now,
      })
    return runs.length
  }
  const result = (summary: string) =>
    t.command('propose_instruction', { packageId, summary, steps: ['Add the link'], pages: [] })
  const results = async () => (await t.detail()).results.map(({ summary, state }) => [summary, state])
  const card = async () =>
    (await taskBoard(app, owner, a)).tasks.find((task) => task.packageId === packageId)!
  const review = async () => {
    const { proposal, briefVersion, revision } = await t.detail()
    const choice = { proposalId: proposal!.proposalId, briefVersion, revision }
    const { key, expiresAt } = TaskReview.parse(await post(path + '/review', choice))
    return { target: 'result', ...choice, key, expiresAt }
  }

  await t.start(lead)
  assert.equal(await work(t.plan), 1)
  await t.start(maker)
  assert.equal(await work(result('First')), 1)
  assert.deepEqual(await results(), [['First', 'ready']])
  assert.partialDeepStrictEqual(await card(), { lane: 'review', proposed: true })
  const waiting = await review()

  await suite.test('only people who may work on this website return it', async () => {
    const words = () => ({ key: randomUUID(), text: 'Shorter, please.' })
    await post(path + '/instructions', words(), 403, reader)
    await post(path + '/instructions', words(), 404, owner, t.b)
    assert.deepEqual(await results(), [['First', 'ready']])
  })

  await suite.test('it stays readable, frees the task and starts nothing', async () => {
    const calls = asked.length
    const sent = { key: randomUUID(), text: 'Name the canonical address.' }
    await Promise.all([post(path + '/instructions', sent), post(path + '/instructions', sent)])
    assert.partialDeepStrictEqual(await post(path + '/instructions', sent), { status: 'same' })
    // Somebody else had the same window open.
    await t.instruct('Mention the shop too.')
    const { proposal, summary, lane } = await t.detail()
    assert.partialDeepStrictEqual(proposal, { state: 'returned', summary: 'First' })
    assert.equal(lane, 'review')
    assert.deepEqual(
      summary!.userInstructions.slice(1).map(({ text }) => text),
      ['Name the canonical address.', 'Mention the shop too.'],
    )
    const { returned, proposed } = await card()
    assert.deepEqual([returned, proposed], [true, undefined])
    const { item } = await readTask(app, owner, a, packageId)
    assert.deepEqual([item.free, item.resultWaiting], [true, false])
    await post(path + '/approve', waiting, 409)
    assert.equal((await admin.query("SELECT FROM jobs.task_wake WHERE state='open'")).rowCount, 0)
    assert.deepEqual([await work(), asked.length], [0, calls])
  })

  await suite.test('the started run gets every word and hands in a new result', async () => {
    const quote = StartQuote.parse(await post(path + '/start', { quote: true }))
    assert.deepEqual([quote.agentId, quote.reason], [maker.agentId, undefined])
    await t.start(maker)
    assert.equal((await card()).lane, 'working')
    const before = asked.length
    assert.equal(await work(result('Second')), 1)
    for (const text of ['Name the canonical address.', 'Mention the shop too.'])
      assert.ok(asked[before]!.includes(text))
    assert.deepEqual(await results(), [
      ['Second', 'ready'],
      ['First', 'returned'],
    ])
    const { returned, proposed } = await card()
    assert.deepEqual([returned, proposed], [undefined, true])
  })

  await suite.test('the schedule skips a waiting result and takes a returned one', async () => {
    const view = await app.read(owner, (tx) => agents.scheduleView(tx, org))
    const plan = { active: true, revision: 0, stamp: view.stamp } as const
    assert.equal(await app.write(owner, (tx) => agents.setSchedule(tx, org, plan)), 'changed')
    const due = async () => {
      await admin.query('UPDATE jobs.agent_start SET slot=slot-604800000')
      await startPass({ store: startStore(db), own: false, eurPerUsd: () => '1', clock: Date.now })
      const { rows } = await admin.query<{ package_id: string }>(
        "SELECT package_id FROM jobs.task_wake WHERE state='open' AND reason='schedule'",
      )
      return rows.some((row) => row.package_id === packageId)
    }
    assert.equal(await due(), false)
    await t.instruct('Without the shop.')
    assert.equal(await due(), true)
    await post('/tasks/' + t.unrelated.packageId + '/stop', {})
    assert.equal(await work(result('Third')), 1)
    assert.ok(asked.at(-1)!.includes('Without the shop.'))
    const { rows } = await admin.query<{ maximum: number; charged: number }>(
      `SELECT maximum_cents AS maximum,charged_cents AS charged FROM jobs.agent_run
       WHERE package_id=$1 ORDER BY created_at DESC LIMIT 1`,
      [packageId],
    )
    assert.ok(rows[0]!.maximum <= maker.budgetCents && rows[0]!.charged <= rows[0]!.maximum)
    assert.equal(await due(), false)
  })

  await suite.test('the new result can be approved, the returned ones stay as they are', async () => {
    assert.partialDeepStrictEqual(await post(path + '/approve', await review()), { status: 'approved' })
    assert.deepEqual(await results(), [
      ['Third', 'approved'],
      ['Second', 'returned'],
      ['First', 'returned'],
    ])
  })
})

await test('a member returns a result, and a change on its way through GitHub ends there first', async () => {
  await using t = await setup()
  const { a, c, editor, other, owner } = t.fixture
  const handIn = async () => {
    const { packageId } = await createTask(t.app, owner, a, {
      from: 'free',
      task: { goal: 'Team ' + randomUUID(), rationale: 'Show the team size' },
    })
    await claimWork(t.app, owner, a, packageId, { key: randomUUID() })
    const { proposalId } = await submitResult(t.app, owner, a, packageId, {
      kind: 'instruction',
      summary: 'Team size',
      key: randomUUID(),
      briefVersion: 1,
      body: { steps: ['Update the team page'], pages: [] },
    })
    const state = async () => (await readTask(t.app, owner, a, packageId)).detail.proposal?.state
    return { packageId, proposalId, state }
  }
  const words = () => ({ key: randomUUID(), text: 'Name the location.' })
  const first = await handIn()
  await assert.rejects(addInstruction(t.app, other, a, first.packageId, words()), { code: 'not_found' })
  await assert.rejects(addInstruction(t.app, other, WorkspaceId.parse(c), first.packageId, words()), {
    code: 'not_found',
  })
  assert.equal(await first.state(), 'ready')
  assert.equal((await addInstruction(t.app, editor, a, first.packageId, words())).status, 'added')
  assert.equal(await first.state(), 'returned')
  // Free again for whoever takes it next.
  assert.equal(
    (await claimWork(t.app, editor, a, first.packageId, { key: randomUUID() })).status,
    'claimed',
  )

  for (const [phase, state] of [
    ['review', 'returned'],
    ['draft_pending', 'ready'],
  ] as const) {
    const change = await handIn()
    await t.admin.query(
      `INSERT INTO data.repository_publication(operation_key,workspace_id,proposal_id,proposal_digest,
         connection_revision,reviewer,access_stamp,ticket_hash,expires_at,base_sha,head_sha,diff_digest,state)
       VALUES($1,$2,$3,$4,1,$5,'stamp',$4,$6,$7,$8,$4,$9)`,
      [
        ...[randomUUID(), a, change.proposalId, 'a'.repeat(64), owner.subject],
        ...[Date.now() + 600_000, 'b'.repeat(40), 'c'.repeat(40), phase],
      ],
    )
    await addInstruction(t.app, editor, a, change.packageId, words())
    assert.equal(await change.state(), state, phase)
  }
})
