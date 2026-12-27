// What a connection sees of bought findings behind tasks and how far it changes agents.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TaskBrief, TaskList } from '@crawlfoundry/contracts/agent/actions'
import { AgentSchedule, RunsView } from '@crawlfoundry/contracts/agents'
import { AgentStartReason } from '@crawlfoundry/contracts/reasons'
import { digest, exportService, exportSources, runService, updateService } from '@crawlfoundry/core'
import { listTasks } from '@crawlfoundry/core/task-work'
import { agents, listScopes, organizations } from '@crawlfoundry/database'
import type { z } from 'zod'
import { agentServer, everyRight, without } from '../agent.ts'
import { setup } from '../setup.ts'
import { agent, task } from './action-agent-fixture.ts'

const day = 86_400_000

await test('only an operator session reads the original failures in runs', async () => {
  await using t = await setup()
  const { a, customerA, org, owner, reader } = t.fixture
  const lead = agent('strategist', 500, a)
  await t.app.write(owner, (tx) => agents.configureAgent(tx, org, lead))
  const failures = [
    'provider_access',
    'provider_balance',
    'provider_limit',
    'provider_quota',
    'key_limit',
  ]
  const reasons = [...failures, 'provider_busy']
  const masked = [...failures.map(() => 'payer'), 'provider_busy']
  await t.admin.query(
    `INSERT INTO jobs.agent_run(id,organization_id,workspace_id,customer_id,agent_id,environment,
       runner,provider,model,chosen_by,state,actor,request,generation,playbook_version,knowledge_version,
       input_digest,maximum_cents,charged_cents,price_version,created_at,finished_at,settled_at,failure)
     SELECT gen_random_uuid(),$1,$2,$3,$4,'crawlfoundry','platform','crawlfoundry','model','user',
       'failed',$5,gen_random_uuid(),1,'1','1',repeat('a',64),9,0,1,$6::bigint-n,$6::bigint-n,$6::bigint-n,why
     FROM unnest($7::text[]) WITH ORDINALITY AS reasons(why,n)`,
    [org, a, customerA, lead.agentId, 'user:' + owner.subject, Date.now() - 60000, reasons],
  )
  await using server = await agentServer(t)
  const api = await server.connect('api')
  const mcp = await server.connect('mcp')
  assert.ok(owner.kind === 'session')
  for (const operator of [reader, owner]) {
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [operator.subject])
    const expected = operator === owner ? reasons : masked
    const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
    const response = await server.request(`/api/v1/workspaces/${a}/runs`, {
      headers: {
        cookie: 'owner',
        'X-Crawl-Session': digest(owner.sessionId),
        'X-Crawl-Access': scope!.stamp,
      },
    })
    assert.equal(response.status, 200)
    const cards = RunsView.parse(await response.json()).runs
    assert.deepEqual(
      cards.map((row) => row.failure),
      expected,
    )
    const runs = await runService(t.app).list(owner, a, { kinds: ['agent'] })
    assert.deepEqual(
      runs.items.map((row) => row.reason),
      expected,
    )
    const updates = await updateService(t.app).events(owner, org, { kinds: ['run'] })
    const events = updates.items.flatMap((item) => (item.kind === 'run' ? [item.run.reason] : []))
    assert.deepEqual(events, expected.toReversed())
    if (operator !== owner) {
      const files = exportService(t.app, exportSources(t.app)).organization
      const { id } = await files.create(owner, org, { kind: 'automation.runs', format: 'json' })
      const parts = []
      for await (const part of (await files.open(owner, org, id)).body) parts.push(part)
      const exported = JSON.parse(Buffer.concat(parts).toString('utf8')) as typeof runs.items
      assert.deepEqual(
        exported.map((row) => row.reason),
        masked,
      )
    }
    for (const reply of [
      await server.rest(api, 'GET', `/api/v1/sites/${a}/runs`),
      await server.call(mcp, 'runs_get', { site: a, view: 'list', kinds: ['agent'] }),
    ]) {
      assert.equal(reply.status, 200, reply.text)
      const { items } = reply.body.data as { items: { reason: string }[] }
      assert.deepEqual(
        items.map((row) => row.reason),
        masked,
      )
      for (const failure of failures) assert.ok(!reply.text.includes(failure))
    }
  }
})

await test('only the operator session sees provider details and connections never see spending', async () => {
  await using t = await setup()
  const { a, org, owner, reader } = t.fixture
  const lead = agent('strategist', 500, a)
  await t.app.write(owner, (tx) => agents.configureAgent(tx, org, lead))
  await using server = await agentServer(t)
  const api = await server.connect('api')
  const mcp = await server.connect('mcp')
  const path = `/api/v1/organizations/${org}/agents/schedule`
  assert.ok(owner.kind === 'session')
  const browser = async () => {
    const team = await t.app.read(owner, (tx) => organizations.info(tx, org))
    const response = await server.request(path, {
      headers: {
        cookie: 'owner',
        'X-Crawl-Session': digest(owner.sessionId),
        'X-Crawl-Access': team!.accessRevision,
      },
    })
    assert.equal(response.status, 200)
    const plan = AgentSchedule.parse(await response.json())
    return plan.starts.find((row) => row.agentId === lead.agentId)?.last?.reason
  }
  const privateReasons = new Set<AgentStartReason>([
    'key_missing',
    'key_untested',
    'key_limit',
    'provider_balance',
    'provider_access',
    'provider_limit',
    'operator_only',
    'wallet_in_use',
    'rate_missing',
    'limit_missing',
    'settings_invalid',
    'model_price_changed',
    'service_key',
    'not_bound',
    'not_paired',
    'pairing_expired',
  ])
  const reasons = AgentStartReason.options
  const { rows } = await t.admin.query(
    'SELECT why, jobs.visible_agent_reason(why) AS visible FROM unnest($1::text[]) AS r(why)',
    [reasons],
  )
  assert.deepEqual(
    rows,
    reasons.map((why) => ({ why, visible: privateReasons.has(why) ? 'payer' : why })),
  )
  for (const reason of [...privateReasons, 'spending']) {
    await t.admin.query(
      `INSERT INTO jobs.agent_start(agent_id,workspace_id,slot,checked_at,outcome,start_reason)
       VALUES($1,$2,$3,$3,'spending',$4) ON CONFLICT(agent_id,workspace_id)
       DO UPDATE SET start_reason=excluded.start_reason`,
      [lead.agentId, a, Date.now(), reason],
    )
    for (const operator of [owner, reader]) {
      await t.admin.query('UPDATE app.installation SET operator_id=$1', [operator.subject])
      assert.equal(await browser(), operator === owner || reason === 'spending' ? reason : 'payer')
      for (const response of [
        await server.rest(api, 'GET', path),
        await server.call(mcp, 'agents_list', { view: 'schedule' }),
      ]) {
        assert.equal(response.status, 200, response.text)
        assert.partialDeepStrictEqual(response.body.data, {
          items: [{ agent: lead.agentId, last: { reason: 'payer', outcome: 'payer' } }],
        })
        assert.ok(!response.text.includes(reason))
      }
    }
  }
  // An old outcome without a stored reason must not turn back into key_limit.
  await t.admin.query(
    `UPDATE jobs.agent_start SET outcome='limit',start_reason=NULL
     WHERE agent_id=$1 AND workspace_id=$2`,
    [lead.agentId, a],
  )
  assert.equal(await browser(), 'payer')
})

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
  assert.partialDeepStrictEqual(agent, { pausedBy: 'user', budgetPauseUntil: null })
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
  const until = Date.UTC(2030, 0, 1)
  await t.admin.query(
    "UPDATE app.agent SET paused_by='budget',budget_pause_until=$2 WHERE id=$1 AND organization_id=$3",
    [agent.id, until, org],
  )
  await change({ pace: 'weekly' })
  for (const response of [
    await server.rest(api, 'GET', path),
    await server.call(me, 'agents_list', { view: 'agent', agentId: agent.id }),
  ]) {
    assert.equal(response.status, 200, response.text)
    assert.partialDeepStrictEqual(response.body.data, {
      agent: { pausedBy: 'budget', budgetPauseUntil: new Date(until).toISOString() },
    })
  }
  assert.partialDeepStrictEqual((await change({ state: 'paused' })).body.data, {
    agent: { pausedBy: 'user', budgetPauseUntil: null },
  })
  assert.equal((await server.rest(api, 'DELETE', path)).status, 200)
  const list = await server.call(me, 'agents_list', {})
  assert.ok(!(list.body.data as { items: { id: string }[] }).items.some(({ id }) => id === agent.id))
})
