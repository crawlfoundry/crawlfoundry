// What a connection sees of bought findings behind tasks and how far it changes agents.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TaskBrief, TaskList } from '@crawlfoundry/contracts/agent/actions'
import { listTasks } from '@crawlfoundry/core/task-work'
import type { z } from 'zod'
import { agentServer, everyRight, without } from '../agent.ts'
import { setup } from '../setup.ts'
import { task } from './action-agent-fixture.ts'

const day = 86_400_000

await test('a finding from bought data stays in the app until its agreement covers programs', async () => {
  await using t = await setup()
  const { a: site, owner } = t.fixture
  const { id } = await task(t, site)
  const phrase = 'geheime suchphrase'
  const at = Date.now() - day
  await t.admin.query(
    `INSERT INTO data.data_evidence(workspace_id,package_id,source,baseline,checked_at,expires_at,outcome,snapshot)
     VALUES($1,$2,'market',true,$3,$4,'baseline',$5)`,
    [
      ...[site, id, at, at + 300 * day],
      { source: 'market', signal: 'striking', keyword: phrase, url: null, position: 7, volume: 4400 },
    ],
  )
  const shown = await listTasks(t.app, owner, site, { limit: 20 })
  assert.equal(shown.items[0]?.subject, phrase)

  await using server = await agentServer(t)
  const mcp = await server.connect('mcp')
  const api = await server.connect('api')
  const path = `/api/v1/sites/${site}/tasks`
  for (const [list, one] of [
    [
      await server.call(mcp, 'actions_list', { site }),
      await server.call(mcp, 'actions_get', { site, taskId: id }),
    ],
    [await server.rest(api, 'GET', path), await server.rest(api, 'GET', `${path}/${id}`)],
  ] as const) {
    assert.deepEqual([list.status, one.status], [200, 200])
    assert.ok(!list.text.includes(phrase) && !one.text.includes(phrase))
    assert.ok(!one.text.includes('4400'))
    const { items } = list.body.data as z.infer<typeof TaskList>
    assert.deepEqual([items[0]?.id, items[0]?.source, items[0]?.title], [id, 'market', null])
    assert.partialDeepStrictEqual(list.body.missing, [{ reason: 'not_shared' }])
    assert.equal((one.body.data as z.infer<typeof TaskBrief>).finding, null)
    assert.partialDeepStrictEqual(one.body.missing, [{ reason: 'not_shared' }])
  }
  const file = await server.rest(api, 'GET', `${path}/export?format=json`)
  assert.equal(file.status, 200, file.text)
  assert.ok(!file.text.includes(phrase), 'nor in a file')
})

await test('a connection sets up agents of its websites and never raises what they may spend', async () => {
  await using t = await setup()
  const { b, org, customerB } = t.fixture
  await using server = await agentServer(t)
  const me = await server.connect('mcp', { rights: without('actions', 'buy') })
  const save = (args: object, program = me) => server.call(program, 'agents_save', args)
  const website = 'garten.example'
  const made = await save({ action: 'create', type: 'content_maker', website, pace: 'weekly' })
  assert.equal(made.status, 200, made.text)
  const { agent } = made.body.data as { agent: { id: string; state: string; budget: { cents: number } } }
  assert.deepEqual([agent.state, agent.budget.cents], ['paused', 0])
  const change = (more: object, program = me) =>
    save({ action: 'update', agentId: agent.id, ...more }, program)
  assert.equal((await change({ pace: 'daily', instructions: 'Kurz schreiben.' })).status, 200)
  assert.equal((await change({ budgetCents: 100 })).status, 400)
  assert.equal((await change({ state: 'active' })).status, 403)
  // Not even with every right and past the checks of the server.
  await t.admin.query('UPDATE app.agent SET budget_cents=500 WHERE id=$1', [agent.id])
  assert.equal((await change({ budgetCents: 600 })).status, 400)
  assert.equal((await change({ budgetCents: 300 })).status, 200)

  const { rows } = await t.admin.query<{ domain: string }>(
    'SELECT domain FROM app.workspace WHERE id=$1',
    [b],
  )
  const elsewhere = { action: 'create', type: 'reviewer', website: rows[0]?.domain }
  assert.equal((await save(elsewhere)).status, 404)
  const other = await server.connect('mcp', { sites: [b], customer: customerB })
  assert.equal((await change({ pace: 'weekly' }, other)).status, 404)
  const eyes = await server.connect('mcp', { rights: { sites: ['read'], actions: ['read'] } })
  assert.equal((await change({ pace: 'weekly' }, eyes)).status, 403)
  assert.ok(everyRight.actions?.includes('write'))

  // Taken away and back it is paused again.
  const api = await server.connect('api')
  const path = `/api/v1/organizations/${org}/agents/${agent.id}`
  assert.equal((await server.rest(api, 'DELETE', path)).status, 200)
  const list = await server.call(me, 'agents_list', {})
  assert.ok(!(list.body.data as { items: { id: string }[] }).items.some(({ id }) => id === agent.id))
})
