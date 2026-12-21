import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { StartQuote } from '@crawlfoundry/contracts/agents'
import { platformGateway, schedulePass } from '@crawlfoundry/core/agent-loop'
import { agents } from '@crawlfoundry/database'
import { agentMeter, agentWorker, knowledgePort } from '@crawlfoundry/worker/agent'
import { configuredSandbox } from '../../apps/worker/src/agent/sandbox.ts'
import { pricing, schedulerStore } from '../../apps/worker/src/agent/store.ts'
import { directTaskFixture } from './agent-direct-fixture.ts'

// The dedicated lab runs the same test with the real Unix peer. There is no
// model connection in either mode and no guest program runs on the test host.
const lab = process.env.CF_SANDBOX_LAB === '1'
await test(`one approved website task reaches the isolated maker (${lab ? 'Firecracker' : 'simulated VM'})`, async () => {
  await using stack = new AsyncDisposableStack()
  const {
    a,
    org,
    admin,
    shared,
    db,
    budget,
    hub,
    model,
    lead,
    maker,
    path,
    post,
    packageId,
    counts,
    goal,
    unrelated,
    command,
    plan,
    start,
    instruct,
    settled,
  } = await directTaskFixture(stack)
  const program = `import os, socket
assert os.geteuid() == 65534
print("Missing canonicals", sum(count > 0 for count in ${JSON.stringify(counts)}))`
  let calls = 0
  let executions = 0
  const request = z.object({
    model: z.literal(model),
    tools: z.array(z.object({ function: z.object({ name: z.string() }) })),
    messages: z.array(z.object({ content: z.string() })),
  })
  const models = platformGateway(hub.profile, async ({ body }) => {
    const input = request.parse(JSON.parse(body!))
    const names = input.tools.map((tool) => tool.function.name)
    assert.ok(!names.includes('wake_agent') && !names.includes('create_task'))
    assert.ok(input.messages.every(({ content }) => !content.includes(unrelated.packageId)))
    calls++
    const results = []
    if (calls === 1) {
      assert.ok(names.includes('plan_task') && !names.includes('sandbox_python'))
      results.push(plan, { ...plan, id: 'later' })
    } else if (calls === 3) {
      assert.match(
        input.messages.at(-1)!.content,
        /<untrusted source="sandbox_python">\n"Missing canonicals 3/,
      )
    } else if (calls === 5) {
      assert.ok(names.includes('hand_back'))
      results.push(command('hand_back', { packageId, summary: 'Stopped', reason: 'New brief' }))
    } else {
      assert.ok(names.includes('sandbox_python'))
      if (calls === 2) assert.ok(input.messages.some(({ content }) => content.includes(goal)))
      if (calls === 4) await instruct('Stop this check.')
      results.push(command('sandbox_python', { program }))
    }
    return JSON.stringify({
      id: randomUUID(),
      choices: [{ message: { content: 'Checked', tool_calls: results } }],
      usage: { prompt_tokens: 10, completion_tokens: 20, cost: '0.01' },
    })
  })
  const peer = lab ? configuredSandbox(db) : undefined
  if (lab) assert.ok(peer)
  const first = await start(lead)
  const knowledge = knowledgePort()
  const stop = await agentWorker(
    db,
    {
      models,
      knowledge,
      meter: agentMeter(db),
      channelOf: () => 'selfhost',
      sandbox: {
        authorize: (lease) =>
          peer ? peer.authorize(lease) : db.process((tx) => agents.authorizeSandbox(tx, lease)),
        async execute(lease, source, signal) {
          executions++
          assert.equal(source, program)
          await assert.rejects(
            shared.process((tx) => agents.authorizeSandbox(tx, lease)),
            { code: 'forbidden' },
          )
          await assert.rejects(
            db.process((tx) => agents.authorizeSandbox(tx, { ...lease, generation: 2 })),
            { code: 'forbidden' },
          )
          return peer
            ? peer.execute(lease, source, signal)
            : { status: 'ok', output: 'Missing canonicals 3\n' }
        },
      },
    },
    { slots: 1, every: 120000 },
  )
  stack.defer(stop)
  await settled(first, 'completed', 1)
  // Restore a pre-upgrade automatic wake. It cannot inherit the operator's approval.
  const stale = await admin.query<{ wake: { created: boolean; wakeId: string } }>(
    "SELECT jobs.request_wake($1,$2,$3,$4,$5,'agent','stale',NULL,$6) AS wake",
    [org, a, packageId, maker.agentId, 'agent:' + lead.agentId, Date.now()],
  )
  assert.equal(stale.rows[0]!.wake.created, true)
  const store = schedulerStore(db, pricing(db, () => 'selfhost').price)
  for (const [state, cost] of [
    ['completed', 2],
    ['cancelled', 1],
    ['completed', 1],
  ] as const) {
    const wake = await start(maker)
    const pass = await schedulePass({
      store,
      models,
      knowledgeVersion: knowledge.version,
      clock: Date.now,
    })
    assert.equal(pass.filter((run) => run.outcome === 'admitted').length, 1)
    await settled(wake, state, cost)
    assert.equal(executions, 1)
  }
  assert.equal(calls, 5)
  assert.equal(StartQuote.parse(await post(path + '/start', { quote: true })).agentId, lead.agentId)
  assert.equal((await admin.query("SELECT FROM jobs.task_wake WHERE state='open'")).rowCount, 0)
  assert.deepEqual(
    (await admin.query('SELECT reserved,consumed FROM billing.counter WHERE budget=$1', [budget])).rows,
    [{ reserved: 0, consumed: 5 }],
  )
  assert.deepEqual(
    (
      await admin.query('SELECT state,run_id FROM jobs.task_wake WHERE id=$1', [
        stale.rows[0]!.wake.wakeId,
      ])
    ).rows,
    [{ state: 'cancelled', run_id: null }],
  )
  assert.equal((await admin.query("SELECT FROM billing.ledger_event WHERE source='agent'")).rowCount, 0)
})
