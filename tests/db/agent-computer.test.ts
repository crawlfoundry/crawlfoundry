import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { Client } from 'pg'
import { computers, listScopes, organizations, type Principal } from '@crawlfoundry/database'
import { ComputerCode, ComputerView } from '@crawlfoundry/contracts/computer'
import { DocumentId, type DocumentBody } from '@crawlfoundry/contracts/documents'
import { digest, storeDocument } from '@crawlfoundry/core'
import { agentReadiness } from '@crawlfoundry/core/agents'
import { addInstruction } from '@crawlfoundry/core/tasks'
import { computerStore, computerWorker, knowledgePort, runStore } from '@crawlfoundry/worker/agent'
import * as device from '../../apps/external-agent/src/computer/protocol.ts'
import { setup } from '../setup.ts'
import { externalAgentLab } from './external-agent-fixture.ts'

const minute = 60_000
// Without a package address the installation offers no own computer.
process.env.CF_COMPUTER_PACKAGE = 'oci://registry.example/computer:1.0.0'
async function lab(t: TestContext, options: { subscription?: boolean } = {}) {
  const sys = await setup()
  const stack = new AsyncDisposableStack()
  stack.use(sys)
  t.after(() => stack.disposeAsync())
  let origin = ''
  // The first request tells the address, the shared helper does not return it.
  const base = await externalAgentLab(sys, stack, 1, 'unused', 'local-model', (request, send) => {
    origin = new URL(request.url).origin
    return send()
  })
  const { owner, org } = sys.fixture
  const fix = (provider: string, model: string) =>
    sys.admin.query('UPDATE app.agent SET fixed_provider=$1,fixed_model=$2', [provider, model])
  await fix('anthropic', 'opus')
  const http = async (user: Principal, path: string, method = 'GET', body?: object) => {
    const info = await sys.app.read(user, (tx) => organizations.info(tx, org))
    return fetch(`${origin}/api/v1/organizations/${org}/computer${path}`, {
      method,
      headers: {
        origin,
        'X-Crawl-Session': digest(user.kind === 'session' ? user.sessionId : ''),
        'X-Crawl-Access': info?.accessRevision ?? 'none',
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    })
  }
  const view = async (user: Principal = owner) => ComputerView.parse(await (await http(user, '')).json())
  const code = async (program = 'claude') => {
    const reply = await http(owner, '/code', 'POST', { program, language: 'de' })
    assert.equal(reply.status, 200)
    const { command } = ComputerCode.parse(await reply.json())
    assert.ok(command.includes(` run --rm start ${origin} `))
    return command.split(' ').at(-1)!
  }
  // Exactly what the bridge sends: no origin and no cookie.
  const send = (path: string, body: object, key?: string) =>
    fetch(origin + '/api/v1/computer' + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key && { authorization: 'Bearer ' + key }),
      },
      body: JSON.stringify(body),
    })
  const pair = (value: string) =>
    send('/pair', { code: value, platform: 'windows', release: device.release })
  const connect = async (program?: string) => {
    const reply = await pair(await code(program))
    assert.equal(reply.status, 200)
    return device.Paired.parse(await reply.json())
  }
  const state = {
    release: device.release,
    program: 'claude',
    version: '2.1.354',
    signIn: { state: 'in', method: 'key', until: null } as device.SignIn,
    models: [{ id: 'opus', label: 'Opus' }],
    problem: null as device.Status['problem'],
    run: null as { runId: string; generation: number } | null,
  }
  const beat = async (key: string, change: Partial<typeof state> = {}) => {
    const reply = await send('/beat', { ...state, ...change }, key)
    assert.equal(reply.status, 200)
    return device.Beat.parse(await reply.json())
  }
  const service = async () => {
    const db = await sys.worker()
    const stop = computerWorker(
      {
        store: runStore(db),
        mail: computerStore(db),
        knowledge: knowledgePort(),
        subscription: options.subscription ?? false,
        clock: Date.now,
        limits: { pollMs: 50, closeMs: 1000 },
      },
      200,
    )
    const close = async () => {
      await stop()
      await db.close()
    }
    stack.defer(close)
    return { db, mail: computerStore(db) }
  }
  const order = async (key: string, change?: Partial<typeof state>) => {
    for (let i = 0; i < 100; i++) {
      const { run } = await beat(key, change)
      if (run) return run
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error('No run arrived')
  }
  const runs = async () =>
    (
      await sys.admin.query<{ state: string; failure: string | null; environment: string }>(
        'SELECT state,failure,environment FROM jobs.agent_run ORDER BY created_at,id',
      )
    ).rows
  const settled = async (count: number) => {
    for (let i = 0; i < 100; i++) {
      const rows = await runs()
      if (rows.length >= count && rows.every((r) => r.state !== 'running')) return rows
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error('The run did not settle')
  }
  // The schedule of the owner. confirm() makes it cover the agents of today.
  const schedule = () =>
    sys.admin.query("INSERT INTO app.agent_schedule VALUES($1,1,true,$2,1,'{}'::jsonb)", [
      org,
      owner.subject,
    ])
  const confirm = async () => {
    await sys.admin.query(
      "SELECT set_config('cf.epoch',epoch::text,false),set_config('cf.policy',policy,false) FROM app.installation",
    )
    await sys.admin.query(
      'UPDATE app.agent_schedule SET terms=(SELECT app.schedule_terms(organization_id,approved_by))',
    )
  }
  // What the next planned time of the agent of this task would start.
  const candidate = async (task: string, change = '{}') => {
    const { rows } = await sys.admin.query<{ found: { blocked?: string; packageId?: string } }>(
      `WITH a AS (SELECT x FROM app.agent x JOIN data.work_package p ON p.id=$1
         AND x.id=data.task_target(p.workspace_id,p.id))
       SELECT jobs.start_candidate(jsonb_populate_record(a.x,$3::jsonb),p.workspace_id,$2::bigint) AS found
       FROM a,data.work_package p WHERE p.id=$1`,
      [task, Date.now(), change],
    )
    return rows[0]?.found.packageId ?? rows[0]?.found.blocked
  }
  // A planned start that waits for the computer.
  const wake = async (task: string, person: string) => {
    const id = randomUUID()
    // Both rows appear together, as in jobs.begin_start. The worker runs meanwhile.
    await sys.admin.query(
      `WITH k AS (INSERT INTO jobs.task_wake(id,organization_id,workspace_id,package_id,target_agent,by_actor,reason,requested_at,state)
         SELECT $1,$2,p.workspace_id,p.id,data.task_target(p.workspace_id,p.id),$4,'schedule',1,'open'
         FROM data.work_package p WHERE p.id=$3 RETURNING id,target_agent,workspace_id)
       INSERT INTO jobs.agent_start SELECT target_agent,workspace_id,1,'waiting',1,id FROM k`,
      [id, org, task, 'user:' + person],
    )
  }
  const wakes = async () =>
    (
      await sys.admin.query<{ state: string }>('SELECT state FROM jobs.task_wake ORDER BY state')
    ).rows.map((row) => row.state)
  return {
    ...base,
    sys,
    schedule,
    confirm,
    candidate,
    wake,
    wakes,
    fix,
    http,
    view,
    code,
    send,
    pair,
    connect,
    beat,
    service,
    order,
    runs,
    settled,
  }
}

await test('a one-time code connects one computer of the own organization', async (t) => {
  const l = await lab(t)
  const { reader, editor, other, org } = l.sys.fixture
  assert.equal((await l.view()).computer, null)
  assert.equal((await l.view()).subscription, false)
  // Members see the state. Only managers of all websites connect or remove.
  for (const user of [reader, editor]) {
    assert.equal((await l.view(user)).canManage, false)
    const body = { program: 'claude', language: 'de' }
    assert.equal((await l.http(user, '/code', 'POST', body)).status, 403)
  }
  // A person of another organization learns nothing.
  await assert.rejects(
    l.sys.app.read(other, (tx) => computers.view(tx, org)),
    { code: 'forbidden' },
  )
  assert.equal((await l.pair('AAAA-BBBB-CCCC-DDDD')).status, 403)
  const [oldest, second, third, last] = [await l.code(), await l.code(), await l.code(), await l.code()]
  assert.equal((await l.pair(oldest)).status, 403, 'only three codes stay valid')
  await l.sys.admin.query('UPDATE app.agent_computer_code SET expires_at=1 WHERE code_hash=$1', [
    digest(second.replaceAll('-', '')),
  ])
  assert.equal((await l.pair(second)).status, 403, 'an expired code')
  const paired = device.Paired.parse(await (await l.pair(third)).json())
  assert.equal((await l.pair(third)).status, 403, 'a used code')
  assert.equal((await l.pair(last)).status, 403, 'connecting closes every other code')
  assert.equal((await l.view()).computer?.state, 'loading')
  await l.beat(paired.key)
  const view = await l.view()
  assert.equal(view.computer?.state, 'ready')
  assert.deepEqual(view.computer?.owner, { name: l.sys.fixture.owner.name, me: true })
  assert.equal((await l.view(reader)).computer?.owner?.me, false)
  // Neither the code nor the key is stored, only their hash.
  const stored = await l.sys.admin.query<{ row: string }>(
    'SELECT to_jsonb(c)::text AS row FROM app.agent_computer c',
  )
  assert.ok(stored.rows[0]?.row.includes(digest(paired.key)))
  assert.ok(!stored.rows[0]?.row.includes(paired.key))
  // A second computer replaces the first one.
  const next = await l.connect('codex')
  assert.equal((await l.send('/beat', {}, paired.key)).status, 400)
  assert.equal((await l.view()).computer?.computerId, next.computerId)
})

await test('an installation without a package offers no own computer', async (t) => {
  const address = process.env.CF_COMPUTER_PACKAGE
  delete process.env.CF_COMPUTER_PACKAGE
  try {
    const l = await lab(t)
    const { owner } = l.sys.fixture
    assert.equal((await l.http(owner, '')).status, 404)
    const body = { program: 'claude', language: 'de' }
    assert.equal((await l.http(owner, '/code', 'POST', body)).status, 404)
  } finally {
    process.env.CF_COMPUTER_PACKAGE = address
  }
})

await test('a device key works only for its own computer and never in a browser or API', async (t) => {
  const l = await lab(t)
  const { key, computerId } = await l.connect()
  const body = {
    release: device.release,
    program: 'claude',
    version: null,
    signIn: device.unknownSignIn,
    models: [],
    problem: null,
    run: null,
  }
  assert.equal((await l.send('/beat', body)).status, 403)
  assert.equal((await l.send('/beat', body, 'cfk_' + 'a'.repeat(64))).status, 401)
  assert.equal((await l.send('/beat', body, 'cfc_' + 'a'.repeat(64))).status, 401)
  // Unknown fields such as an account address are refused, not stored.
  assert.equal((await l.send('/beat', { ...body, email: 'a@b.example' }, key)).status, 400)
  const run = `/runs/${randomUUID()}`
  const call = { generation: 1, callId: randomUUID(), name: 'finish', arguments: {} }
  assert.equal((await l.send(run + '/tools', call, key)).status, 409)
  // A key about to end is renewed. The old one works until the new one is used.
  await l.sys.admin.query('UPDATE app.agent_computer SET key_until=$1', [Date.now() + minute])
  const renewed = (await l.beat(key)).key
  assert.ok(renewed)
  const again = (await l.beat(key)).key
  assert.ok(again && again !== renewed)
  assert.equal((await l.beat(again)).key, null)
  assert.equal((await l.send('/beat', body, key)).status, 401)
  assert.equal((await l.send('/beat', body, renewed)).status, 401)
  // A restored installation has a new epoch and no key of the backup works.
  await l.sys.admin.query("UPDATE app.agent_computer SET epoch='restored'")
  assert.equal((await l.send('/beat', body, again)).status, 401)
  assert.equal((await l.view()).computer, null)
  await l.sys.admin.query('UPDATE app.agent_computer SET epoch=$1', [l.sys.epoch])
  const { reader } = l.sys.fixture
  assert.equal((await l.http(reader, '', 'DELETE', { computerId })).status, 403)
  const removed = await l.http(l.sys.fixture.owner, '', 'DELETE', { computerId })
  assert.deepEqual(await removed.json(), { removed: true })
  assert.equal((await l.send('/beat', body, again)).status, 401)
  assert.equal((await l.view()).computer, null)
})

await test('the web and agent roles cannot read the tables or each other’s functions', async (t) => {
  const l = await lab(t)
  for (const [url, own, foreign] of [
    [l.sys.urls.app, 'app.computer_pair', 'jobs.computer_admit'],
    [l.sys.urls.worker, 'jobs.computer_admit', 'app.computer_pair'],
  ] as const) {
    const db = new Client({ connectionString: url })
    await db.connect()
    try {
      for (const table of [
        'app.agent_computer',
        'app.agent_computer_code',
        'jobs.computer_order',
        'jobs.computer_call',
      ])
        await assert.rejects(db.query('SELECT * FROM ' + table), { code: '42501' })
      const rights = await db.query<{ own: boolean; foreign: boolean }>(
        `SELECT bool_or(p.oid::regproc::text=$1 AND has_function_privilege(p.oid,'execute')) AS own,
          bool_or(p.oid::regproc::text=$2 AND has_function_privilege(p.oid,'execute')) AS foreign FROM pg_proc p`,
        [own, foreign],
      )
      assert.deepEqual(rights.rows[0], { own: true, foreign: false })
    } finally {
      await db.end()
    }
  }
})

await test('a run works through the mailbox, answers each call once and forgets its content', async (t) => {
  const l = await lab(t)
  const { key } = await l.connect()
  const id = await l.work('Write a shorter title for the category page.')
  await l.service()
  await l.beat(key)
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal((await l.runs()).length, 0, 'nothing runs before the place is chosen')
  await l.environment('own_computer', 0)
  // A fixed model of another place or program is never replaced silently.
  for (const [provider, model] of [
    ['crawlfoundry', 'opus'],
    ['anthropic', 'other-model'],
  ] as const) {
    await l.fix(provider, model)
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal((await l.beat(key)).run, null)
    assert.equal((await l.view()).computer?.unsuited, 1)
  }
  assert.equal((await l.runs()).length, 0)
  await l.fix('anthropic', 'opus')
  const run = await l.order(key)
  assert.equal(run.model, 'opus')
  assert.equal((await l.view()).computer?.unsuited, 0)
  assert.ok(run.input.includes(id) && run.input.includes('shorter title'))
  assert.ok(run.tools.some((tool) => tool.name === 'finish'))
  for (const hidden of ['create_task', 'wake_agent', 'sandbox_python'])
    assert.ok(!run.tools.some((tool) => tool.name === hidden), hidden)
  const { runId, generation } = run
  const path = `/runs/${runId}`
  const mine = { runId, generation }
  assert.equal((await l.beat(key, { run: mine })).stop, false)
  assert.equal((await l.view()).computer?.state, 'working')
  const call = { generation, callId: randomUUID(), name: 'read_everything', arguments: {} }
  const unknown = device.ToolReply.parse(await (await l.send(path + '/tools', call, key)).json())
  assert.match(unknown.content, /Unknown tool/)
  // The repeated id returns the stored answer, other content is refused.
  assert.deepEqual(await (await l.send(path + '/tools', call, key)).json(), unknown)
  assert.equal((await l.send(path + '/tools', { ...call, name: 'finish' }, key)).status, 409)
  assert.equal((await l.send(path + '/tools', { ...call, generation: 2 }, key)).status, 409)
  const events = await l.sys.admin.query(
    "SELECT 1 FROM jobs.agent_run_event WHERE run_id=$1 AND kind='tool'",
    [runId],
  )
  assert.equal(events.rowCount, 1)
  const finish = {
    generation,
    callId: randomUUID(),
    name: 'finish',
    arguments: { summary: 'Checked the title.' },
  }
  const done = device.ToolReply.parse(await (await l.send(path + '/tools', finish, key)).json())
  assert.equal(done.finish, true, done.content)
  const end = {
    generation,
    outcome: 'completed',
    failure: null,
    summary: 'Checked the title.',
    tokens: { input: 1200, output: 80 },
  }
  assert.equal((await l.send(path + '/end', end, key)).status, 200)
  assert.deepEqual(await l.settled(1), [
    { state: 'completed', failure: null, environment: 'own_computer' },
  ])
  assert.equal((await l.send(path + '/end', end, key)).status, 200, 'a repeated end')
  const row = await l.sys.admin.query(
    `SELECT r.maximum_cents,r.charged_cents,r.tokens_in,r.provider,r.model,o.body,
      (SELECT count(*)::int FROM jobs.computer_call) AS calls,(SELECT count(*)::int FROM app.provider_usage) AS bought
     FROM jobs.agent_run r JOIN jobs.computer_order o ON o.run_id=r.id`,
  )
  assert.deepEqual(row.rows[0], {
    maximum_cents: 0,
    charged_cents: 0,
    tokens_in: 1200,
    provider: 'anthropic',
    model: 'opus',
    body: null,
    calls: 0,
    bought: 0,
  })
  // The finished brief is not repeated.
  await new Promise((resolve) => setTimeout(resolve, 800))
  assert.equal((await l.beat(key)).run, null)
  assert.equal((await l.runs()).length, 1)
})

await test('a lost or removed computer ends its run and a stopped one tells the device', async (t) => {
  const l = await lab(t)
  const { key, computerId } = await l.connect()
  await l.environment('own_computer', 0)
  await l.work()
  await l.service()
  const first = await l.order(key)
  const mine = { runId: first.runId, generation: first.generation }
  await l.beat(key, { run: mine })
  // The package restarted and forgot the run. It is never handed out again.
  assert.equal((await l.beat(key)).run, null)
  assert.equal((await l.settled(1))[0]?.failure, 'device_lost')
  assert.equal((await l.beat(key, { run: mine })).stop, true)
  assert.equal((await l.runs()).length, 1, 'no second attempt right away')
  await l.work('Another task.')
  const second = await l.order(key)
  await l.http(l.sys.fixture.owner, '', 'DELETE', { computerId })
  assert.equal((await l.settled(2))[1]?.failure, 'device_lost')
  const call = { generation: 1, callId: randomUUID(), name: 'finish', arguments: {} }
  assert.equal((await l.send(`/runs/${second.runId}/tools`, call, key)).status, 401)
})

await test('a subscription needs the preview switch and only runs tasks of its own person', async (t) => {
  for (const subscription of [false, true]) {
    const l = await lab(t, { subscription })
    const { key } = await l.connect()
    await l.environment('own_computer', 0)
    const plan = { signIn: { state: 'in' as const, method: 'subscription' as const, until: null } }
    // A colleague gave the last instruction, although the task is the owner's.
    const id = await l.work()
    const text = 'Please also check the second title.'
    const { editor, a } = l.sys.fixture
    await addInstruction(l.sys.app, editor, a, id, { key: randomUUID(), text })
    await l.beat(key, plan)
    await l.service()
    assert.equal((await l.view()).computer?.state, 'preview')
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.equal((await l.beat(key, plan)).run, null)
    assert.equal((await l.runs()).length, 0)
    await l.work('My own task.')
    if (subscription) assert.ok((await l.order(key, plan)).input.includes('My own task.'))
    else {
      await new Promise((resolve) => setTimeout(resolve, 800))
      assert.equal((await l.beat(key, plan)).run, null)
      assert.equal((await l.runs()).length, 0)
    }
  }
})

await test('a person who lost access gets no further run on the computer', async (t) => {
  const l = await lab(t)
  const { key } = await l.connect()
  await l.environment('own_computer', 0)
  await l.work()
  const { owner, a } = l.sys.fixture
  await l.beat(key)
  const [scope] = await l.sys.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  await l.sys.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [owner.subject])
  const { mail } = await l.service()
  const versions = { subscription: false, playbook: 'p', knowledge: 'k' }
  assert.deepEqual(await mail.admit(versions, Date.now()), [])
  // A blocked account loses the connection itself.
  await l.sys.admin.query(
    `UPDATE app.account_state SET blocked_at=1,blocked_by=user_id,reason='test',allowances='{}' WHERE user_id=$1`,
    [owner.subject],
  )
  const body = {
    release: device.release,
    program: 'claude',
    version: null,
    signIn: device.unknownSignIn,
    models: [],
    problem: null,
    run: null,
  }
  assert.equal((await l.send('/beat', body, key)).status, 401)
})

await test('a removed member loses the run that is still working', async (t) => {
  const l = await lab(t)
  const { key } = await l.connect()
  await l.environment('own_computer', 0)
  await l.work()
  await l.service()
  const { runId, generation } = await l.order(key)
  await l.beat(key, { run: { runId, generation } })
  await l.sys.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [
    l.sys.fixture.owner.subject,
  ])
  assert.deepEqual(
    (await l.settled(1)).map((run) => [run.state, run.failure]),
    [['cancelled', 'stopped']],
  )
})

await test('a task the computer will not take again never holds the next one', async (t) => {
  const l = await lab(t)
  const { owner } = l.sys.fixture
  const { key } = await l.connect()
  await l.environment('own_computer', 0)
  const failed = await l.work('One')
  await l.service()
  const first = await l.order(key)
  await l.beat(key, { run: { runId: first.runId, generation: first.generation } })
  await l.beat(key)
  assert.equal((await l.settled(1))[0]?.state, 'failed')
  await l.sys.admin.query(
    `INSERT INTO jobs.agent_run SELECT (jsonb_populate_record(r,jsonb_build_object('id',gen_random_uuid(),
      'request',gen_random_uuid()))).* FROM jobs.agent_run r,generate_series(1,2)`,
  )
  // A stopped run does not come back on its own, not even after ten minutes.
  const stopped = await l.work('Two')
  const second = await l.order(key)
  await l.sys.admin.query("INSERT INTO jobs.agent_stop VALUES($1,'user:x',1)", [second.runId])
  assert.equal((await l.settled(4)).at(-1)?.state, 'cancelled')
  await l.sys.admin.query('UPDATE jobs.agent_run SET finished_at=finished_at-700000')
  await l.beat(key)
  await new Promise((resolve) => setTimeout(resolve, 1000))
  assert.equal((await l.runs()).length, 4, 'the stopped task waits for a person')
  // The schedule passes over both and a start that already waits gives way.
  await l.schedule()
  await l.confirm()
  const next = await l.work('Three')
  assert.notEqual(failed, stopped)
  assert.equal(await l.candidate(next), next)
  await l.wake(failed, owner.subject)
  await l.beat(key)
  await new Promise((resolve) => setTimeout(resolve, 1000))
  assert.deepEqual(await l.wakes(), ['cancelled'])
  assert.equal((await l.sys.admin.query('SELECT FROM jobs.agent_start')).rowCount, 0)
  assert.equal(await l.candidate(next), next)
})

await test('the readiness names what the connected computer needs', async (t) => {
  const l = await lab(t)
  const { owner, org } = l.sys.fixture
  const info = await l.sys.app.read(owner, (tx) => organizations.info(tx, org))
  const actor = { ...owner, expectedAccess: info!.accessRevision }
  const place = async (subscription = false) =>
    (await agentReadiness(l.sys.app, actor, org, subscription)).place
  await l.environment('own_computer', 0)
  assert.deepEqual((await place()).blockedBy, ['device_never'])
  const { key } = await l.connect()
  assert.deepEqual((await place()).blockedBy, ['device_signed_out'])
  await l.beat(key)
  assert.deepEqual([(await place()).ready, (await place()).blockedBy], [true, []])
  for (const code of ['limit', 'outdated', 'blocked', 'preview', 'error'] as const) {
    await l.beat(key, { problem: { code, until: null } })
    assert.deepEqual((await place()).blockedBy, ['device_' + code])
  }
  await l.beat(key, { signIn: { state: 'in', method: 'subscription', until: null } })
  assert.deepEqual((await place()).blockedBy, ['device_preview'])
  assert.equal((await place(true)).ready, true)
  await l.sys.admin.query('UPDATE app.agent_computer SET seen_at=1')
  assert.deepEqual((await place()).blockedBy, ['device_lost'])
})

await test('a run on the computer learns only what people confirmed about the company', async (t) => {
  const l = await lab(t)
  const { a, b, owner } = l.sys.fixture
  const save = (site: typeof a, title: string, body: DocumentBody) =>
    storeDocument(l.sys.app, owner, site, {
      id: DocumentId.parse(randomUUID()),
      version: null,
      title,
      maximumCents: 0,
      body,
    })
  const note = (content: string, reviewed: boolean): DocumentBody => ({
    kind: 'note',
    content,
    origin: null,
    tags: [],
    reviewed,
    category: 'goal',
  })
  const profile = (offer: string): DocumentBody => ({
    kind: 'profile',
    brand: 'Garten',
    audience: 'Home owners',
    offer,
    tone: null,
  })
  await save(a, 'Goal', note('More workshop customers', true))
  await save(a, 'Draft', note('Unchecked claim', false))
  await save(b, 'Profile', profile('Secret of another website'))
  const { key } = await l.connect()
  await l.environment('own_computer', 0)
  await l.service()
  const run = async (count: number) => {
    await l.work()
    const order = await l.order(key)
    const { runId, generation } = order
    const call = { generation, callId: randomUUID(), name: 'company_profile', arguments: {} }
    const reply = await l.send(`/runs/${runId}/tools`, call, key)
    const { content } = device.ToolReply.parse(await reply.json())
    const end = {
      generation,
      outcome: 'completed',
      failure: null,
      summary: 'Read.',
      tokens: { input: 0, output: 0 },
    }
    assert.equal((await l.send(`/runs/${runId}/end`, end, key)).status, 200)
    await l.settled(count)
    for (const text of [order.input, content]) {
      assert.ok(text.includes('More workshop customers'), text)
      for (const hidden of ['Unchecked claim', 'Suggested offer', 'Secret of another website'])
        assert.ok(!text.includes(hidden), hidden)
    }
    return { ...order, content }
  }
  const before = await run(1)
  assert.match(before.input, /not confirmed yet/)
  // A proposal nobody decided about yet.
  await l.sys.admin.query(
    `INSERT INTO data.company_proposal(id,workspace_id,run_id,body,state,created_at)
     VALUES(gen_random_uuid(),$1,$2,'{"statements":[{"text":"Suggested offer"}]}','open',1)`,
    [a, before.runId],
  )
  await save(a, 'Profile', profile('Garden furniture'))
  const after = await run(2)
  assert.match(after.input, /version 1, confirmed by people/)
  assert.ok(after.input.includes('Garden furniture') && after.content.includes('Garden furniture'))
  // The run keeps which version it worked with.
  const { rows } = await l.sys.admin.query<{ run_id: string; version: number }>(
    `SELECT run_id,(detail->>'version')::int AS version FROM jobs.agent_run_event WHERE detail->>'reason'='company_profile'`,
  )
  assert.deepEqual(rows, [{ run_id: after.runId, version: 1 }])
})

await test('a confirmed schedule decides what is due and a stopped run reaches the computer', async (t) => {
  const l = await lab(t, { subscription: true })
  const signIn = { state: 'in', method: 'subscription', until: null } as const
  const { key } = await l.connect()
  await l.environment('own_computer', 0)
  const id = await l.work()
  const { owner, editor } = l.sys.fixture
  await l.schedule()
  await l.service()
  await l.beat(key, { signIn })
  await new Promise((resolve) => setTimeout(resolve, 1000))
  assert.equal((await l.runs()).length, 0, 'nothing is due')
  // A due start needs no fixed model here, but a fixed one must fit.
  const candidate = (change: string) => l.candidate(id, change)
  const open = { model_policy: 'auto', fixed_provider: null, fixed_model: null }
  const auto = JSON.stringify(open)
  await l.confirm()
  assert.equal(await candidate('{}'), id)
  assert.equal(await candidate(auto), id)
  assert.equal(await candidate('{"fixed_model":"other-model"}'), 'nothing_to_do')
  // Without a connected computer an external client names its own model to an automatic strategist.
  // Every other role still needs a fixed model or an assignment.
  await l.sys.admin.query("UPDATE app.agent_computer SET epoch='gone'")
  assert.equal(await candidate(auto), id)
  const maker = { role: 'maker' }
  assert.equal(await candidate(JSON.stringify({ ...open, ...maker })), 'nothing_to_do')
  assert.equal(await candidate(JSON.stringify(maker)), id)
  assert.equal(await candidate('{"fixed_model":"other-model"}'), id)
  await l.sys.admin.query('UPDATE app.agent_computer SET epoch=$1', [l.sys.epoch])
  await l.wake(id, editor.subject)
  await l.beat(key, { signIn })
  await new Promise((resolve) => setTimeout(resolve, 1000))
  assert.equal((await l.runs()).length, 0, 'a schedule of another person never uses this subscription')
  assert.deepEqual(await l.wakes(), ['cancelled'], 'and it does not hold the agent')
  await l.wake(id, owner.subject)
  const run = await l.order(key, { signIn })
  const left = await l.sys.admin.query(
    'SELECT k.state,k.run_id,s.outcome FROM jobs.task_wake k JOIN jobs.agent_start s ON s.wake_id=k.id',
  )
  assert.deepEqual(left.rows, [{ state: 'done', run_id: run.runId, outcome: 'started' }])
  await l.sys.admin.query("INSERT INTO jobs.agent_stop VALUES($1,'user:x',1)", [run.runId])
  assert.equal((await l.settled(1))[0]?.state, 'cancelled')
  const mine = { runId: run.runId, generation: run.generation }
  assert.equal((await l.beat(key, { signIn, run: mine })).stop, true)
})
