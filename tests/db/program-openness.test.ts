// What a program learns about work beyond its own customer, and what it is told before something
// leaves the app.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { agentConnections } from '@crawlfoundry/core'
import type { RepositoryIntegration } from '@crawlfoundry/core/repository'
import { createTask } from '@crawlfoundry/core/task-work'
import { agentServer, type Reply } from '../agent.ts'
import { setup, type TestSystem } from '../setup.ts'

await test('reconciliation without GitHub reports missing setup only for a visible task', async () => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const { packageId } = await createTask(t.app, owner, a, {
    from: 'free',
    task: {
      goal: 'Schuhpflege erklären',
      rationale: 'Kunden fragen danach.',
      pages: ['https://garten.example/schuhe'],
    },
  })
  // An empty integration used to reach the approval key check and throw a TypeError.
  for (const options of [{}, { github: { integration: {} as RepositoryIntegration } }]) {
    await using server = await agentServer(t, options)
    for (const channel of ['api', 'mcp'] as const) {
      const program = await server.connect(channel)
      const check = (taskId: string) =>
        channel === 'api'
          ? server.rest(program, 'POST', `/api/v1/sites/${a}/changes/${taskId}/reconcile`, {})
          : server.call(program, 'actions_reconcile', { site: a, taskId })
      const missing = await check(crypto.randomUUID())
      assert.equal(missing.status, 404)
      assert.equal(missing.body.error, 'not_found')
      const visible = await check(packageId)
      assert.equal(visible.status, 409)
      assert.equal(visible.body.error, 'not_configured')
    }
  }
})

await test('an agent for all websites keeps its instructions from a program', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const made = await server.call(program, 'agents_save', {
    ...{ action: 'create', type: 'reviewer', website: 'garten.example', pace: 'weekly' },
    instructions: 'Achte auf Kunde Nordwind.',
  })
  assert.equal(made.status, 200, made.text)
  const { id } = (made.body.data as { agent: { id: string } }).agent
  const read = async () => {
    const answer = await server.call(program, 'agents_list', { view: 'agent', agentId: id })
    assert.equal(answer.status, 200, answer.text)
    return answer
  }
  const own = await read()
  assert.partialDeepStrictEqual(own.body.data, { instructions: 'Achte auf Kunde Nordwind.' })

  await t.admin.query('UPDATE app.agent SET workspace_id=NULL WHERE id=$1', [id])
  const shared = await read()
  assert.ok(!shared.text.includes('Nordwind'))
  assert.partialDeepStrictEqual(shared.body, {
    data: { instructions: null },
    missing: [{ fields: ['instructions'], reason: 'no_right' }],
  })
})

await test('a connection can inspect and end only itself', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const first = await server.connect('api')
  const second = await server.connect('api')
  for (const part of ['activity', 'budget']) {
    const path = '/api/v1/me/' + part
    const answer = await server.rest(first, 'GET', path)
    assert.equal(answer.status, 200, answer.text)
    assert.ok(answer.text.includes(first.connection.id))
    assert.ok(!answer.text.includes(second.connection.id))
    assert.doesNotMatch(answer.text, /confirmedBy|payerName|wording/)
    const switched = await server.rest(first, 'GET', path + '?connectionId=' + second.connection.id)
    assert.equal(switched.status, 400)
  }
  assert.equal((await server.rest(first, 'DELETE', '/api/v1/me')).status, 200)
  assert.equal((await server.rest(first, 'GET', '/api/v1/me')).status, 401)
  assert.equal((await server.rest(second, 'GET', '/api/v1/me')).status, 200)
})

await test('an agent budget only moves down, with run permission', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const path = '/api/v1/sites/' + t.fixture.a + '/agents/monthly-limit'
  const writer = await server.connect('api', { rights: { actions: ['read', 'write'] } })
  const runner = await server.connect('api', { rights: { actions: ['read', 'run'] } })
  const save = (value: number) => server.rest(runner, 'PUT', path, { monthlyCents: value })
  assert.equal((await server.rest(writer, 'PUT', path, { monthlyCents: 0 })).status, 403)
  assert.equal((await save(10)).status, 200)
  assert.equal((await save(5)).status, 200)
  assert.equal((await save(6)).status, 403)
  assert.equal((await server.rest(runner, 'PUT', path, { monthlyCents: null })).status, 400)
})

await test('the whole organization is required even for a key with all rights', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const limited = await server.connect('api')
  const whole = await server.connect('api', { whole: true, rights: { team: ['read'] } })
  const base = '/api/v1/organizations/'
  const path = '/active-modules'
  const read = (id: string) => server.rest(limited, 'GET', base + id + path)
  const local = await read(t.fixture.org)
  const foreign = await read(t.fixture.foreignOrg)
  assert.equal(local.status, 404)
  assert.equal(foreign.status, local.status)
  assert.equal(foreign.body.error, local.body.error)
  assert.equal((await server.rest(whole, 'GET', base + t.fixture.org + path)).status, 200)
})

await test('monthly spending omits addresses used as display names', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { org, owner } = t.fixture
  const program = await server.connect('api', { whole: true, rights: { team: ['read'] } })
  const { rows } = await t.admin.query<{ incarnation: string }>(
    'SELECT incarnation FROM app.membership WHERE organization_id=$1 AND user_id=$2',
    [org, owner.subject],
  )
  await t.admin.query(`UPDATE auth."user" SET name='private@example.test' WHERE id=$1`, [owner.subject])
  const path = '/api/v1/organizations/' + org + '/spending/members'
  const reply = await server.rest(program, 'GET', path)
  assert.equal(reply.status, 200, reply.text)
  const { items } = reply.body.data as { items: { id: string; name: string | null }[] }
  assert.equal(items.find((row) => row.id === rows[0]!.incarnation)?.name, null)
  assert.doesNotMatch(reply.text, /private@example/)
})

await test('activity counts and lists only sites still granted to the program', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, owner, org } = t.fixture
  const program = await server.connect('api', { whole: true })
  const id = program.connection.id
  const at = Date.now() - 3 * 86400000
  const day = new Date(at).toISOString().slice(0, 10)
  await t.admin.query(
    `INSERT INTO app.grant_call(grant_id,workspace_id,at,area,need,capability,outcome,milliseconds,request_id)
     SELECT s.grant_id,s.workspace_id,$2,'sites',v.need,v.capability,'ok',1,gen_random_uuid()
     FROM app.grant_site s JOIN app.access_grant g ON g.id=s.grant_id
     CROSS JOIN (VALUES ('read','sites.card'),('write','sites.update')) v(need,capability)
     WHERE g.parent_id=$1 AND s.workspace_id IN ($3,$4)`,
    [id, at, a, b],
  )
  async function check(expected: string[]) {
    const reply = await server.rest(program, 'GET', '/api/v1/me/activity')
    assert.equal(reply.status, 200, reply.text)
    const { items, reads } = reply.body.data as {
      items: { siteId: string }[]
      reads: { day: string; count: number }[]
    }
    assert.deepEqual(items.map((row) => row.siteId).sort(), expected.sort())
    assert.equal(reads.find((row) => row.day === day)?.count, expected.length)
  }
  await check([a, b])
  await agentConnections.changeConnection(t.app, owner, org, id, { removeSites: [b] })
  await check([a])
})

async function afterWait(
  { admin }: TestSystem,
  lock: () => Promise<unknown>,
  request: () => Promise<Reply>,
  change: () => Promise<unknown>,
) {
  await admin.query('BEGIN')
  let committed = false
  try {
    await lock()
    const pending = request()
    for (let i = 0; i < 100; i++) {
      const blocked = await admin.query(
        'SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))',
      )
      if (blocked.rowCount) {
        await change()
        await admin.query('COMMIT')
        committed = true
        return pending
      }
      await wait(25)
    }
    assert.fail('The request did not wait for the lock')
  } finally {
    if (!committed) await admin.query('ROLLBACK')
  }
}

await test('program writes recheck the selected right after waiting', async (suite) => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a } = t.fixture
  const site = '/api/v1/sites/' + a
  const settings = async () =>
    (
      await t.admin.query<{ display_name: string; supplier: string | null }>(
        `SELECT w.display_name,d.supplier FROM app.workspace w LEFT JOIN app.data_source d
         ON d.workspace_id=w.id AND d.kind='keywordMetrics' WHERE w.id=$1`,
        [a],
      )
    ).rows
  const before = await settings()
  for (const [method, path, body, right] of [
    ['PATCH', site, { name: 'Delayed' }, 'write'],
    ['PUT', site + '/data-sources', { kind: 'keywordMetrics', supplier: 'dataforseo' }, 'write'],
    ['DELETE', '/api/v1/me', undefined, 'delete'],
  ] as const) {
    await suite.test(method + ' ' + path, async () => {
      const program = await server.connect('api')
      const reply = await afterWait(
        t,
        () => t.admin.query('SELECT FROM app.workspace WHERE id=$1 FOR NO KEY UPDATE', [a]),
        () => server.rest(program, method, path, body),
        () =>
          t.admin.query("DELETE FROM app.grant_right WHERE grant_id=$1 AND area='sites' AND need=$2", [
            program.connection.id,
            right,
          ]),
      )
      assert.equal(reply.status, 403, reply.text)
      assert.equal((await server.rest(program, 'GET', '/api/v1/me')).status, 200)
    })
  }
  assert.deepEqual(await settings(), before)
})

await test('a waiting pause respects a newly disabled agent module', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { org, owner } = t.fixture
  const program = await server.connect('api', { whole: true })
  await t.admin.query("INSERT INTO app.agent_schedule VALUES($1,1,true,$2,1,'{}')", [org, owner.subject])
  const path = '/api/v1/organizations/' + org + '/agents/schedule/pause'
  const reply = await afterWait(
    t,
    () => t.admin.query('SELECT FROM app.organization WHERE id=$1 FOR UPDATE', [org]),
    () => server.rest(program, 'POST', path, { revision: 1 }),
    () =>
      t.admin.query("UPDATE app.organization SET disabled_modules=ARRAY['agents'] WHERE id=$1", [org]),
  )
  assert.equal(reply.status, 403, reply.text)
  const state = await t.admin.query(
    'SELECT active,revision FROM app.agent_schedule WHERE organization_id=$1',
    [org],
  )
  assert.deepEqual(state.rows, [{ active: true, revision: 1 }])
})
