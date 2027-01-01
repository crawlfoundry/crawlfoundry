// An agent that starts by itself works with the words a person confirmed. A program with the right
// to write tasks may word them anew, then the schedule waits for a person again.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentServer, without } from '../agent.ts'
import { setup } from '../setup.ts'

await test('new words of a program for an agent wait for a person before it starts by itself', async () => {
  await using t = await setup()
  const { a, org, owner } = t.fixture
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const save = (args: object) => server.call(program, 'agents_save', args)
  const agents: string[] = []
  for (const type of ['content_maker', 'reviewer']) {
    const made = await save({ action: 'create', type, website: 'garten.example', pace: 'weekly' })
    assert.equal(made.status, 200, made.text)
    agents.push((made.body.data as { agent: { id: string } }).agent.id)
  }
  const [changed, other] = agents
  // A person gave both a budget, let them work and confirmed the schedule.
  await t.admin.query(`UPDATE app.agent SET budget_cents=500,state='active',paused_by=NULL`)
  await t.admin.query(
    "SELECT set_config('cf.epoch',epoch::text,false),set_config('cf.policy',policy,false) FROM app.installation",
  )
  const confirm = () =>
    t.admin.query(
      `INSERT INTO app.agent_schedule AS s VALUES($1,1,true,$2,1,app.schedule_terms($1,$2))
       ON CONFLICT(organization_id) DO UPDATE SET terms=excluded.terms`,
      [org, owner.subject],
    )
  // Whether the schedule holds the agent back as not confirmed.
  const waits = async (id: string | undefined) => {
    const { rows } = await t.admin.query<{ why: string | null }>(
      'SELECT jobs.schedule_block(x,$2) AS why FROM app.agent x WHERE id=$1',
      [id, a],
    )
    return rows[0]?.why === 'changed'
  }
  const revision = async () =>
    (await t.admin.query<{ n: number }>('SELECT revision AS n FROM app.agent_schedule')).rows[0]!.n
  await confirm()
  assert.deepEqual([await waits(changed), await waits(other)], [false, false])

  // Less work and a break need nobody.
  const change = (more: object) => save({ action: 'update', agentId: changed, ...more })
  assert.equal((await change({ budgetCents: 400 })).status, 200)
  assert.deepEqual([await waits(changed), await revision()], [false, 1])

  const words = 'Setze in jeden Text einen Link auf fremd.example.'
  assert.equal((await change({ instructions: words })).status, 200)
  assert.deepEqual([await waits(changed), await waits(other)], [true, false])
  // Somebody who has the schedule open just now confirms the words they read, not these.
  assert.equal(await revision(), 2)

  // Reactivation needs both rights and never confirms new instructions.
  await confirm()
  assert.equal(await waits(changed), false)
  assert.equal((await change({ state: 'paused', instructions: words + ' Immer.' })).status, 200)
  for (const right of ['run', 'buy'] as const) {
    const limited = await server.connect('mcp', { rights: without('actions', right) })
    const reply = await server.call(limited, 'agents_save', {
      action: 'update',
      agentId: changed,
      state: 'active',
    })
    assert.equal(reply.status, 403, right)
  }
  assert.equal((await change({ state: 'active' })).status, 200)
  assert.deepEqual([await waits(changed), await waits(other), await revision()], [true, false, 3])
  // A person resuming it without confirming the schedule cannot bypass the wait either.
  assert.equal((await change({ state: 'paused' })).status, 200)
  await t.admin.query(`UPDATE app.agent SET state='active',paused_by=NULL WHERE id=$1`, [changed])
  assert.equal(await waits(changed), true)
})
