import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import { organizations, type Principal } from '@crawlfoundry/database'
import { ComputerCode, ComputerView } from '@crawlfoundry/contracts/computer'
import { digest } from '@crawlfoundry/core'
import type { CatalogChannel } from '@crawlfoundry/core/agent-catalog'
import { computerOptions, issueComputerCode } from '@crawlfoundry/core/computers'
import { computerStore, computerWorker, knowledgePort, runStore } from '@crawlfoundry/worker/agent'
import * as device from '../../apps/external-agent/src/computer/protocol.ts'
import { setup } from '../setup.ts'
import { assertCloud, becomeCloud, openCloud } from './cloud-fixture.ts'
import { externalAgentLab } from './external-agent-fixture.ts'
import { isolatedAgent } from './sandbox-access-fixture.ts'

export const address = 'oci://registry.example/computer-package@sha256:' + 'a'.repeat(64)

export async function lab(t: TestContext, cloud = false) {
  const { subscription } = computerOptions(process.env)
  const sys = await setup()
  const stack = new AsyncDisposableStack()
  stack.use(sys)
  t.after(() => stack.disposeAsync())
  if (cloud) {
    await becomeCloud(sys.admin)
    const app = await openCloud(sys, 'app')
    stack.defer(() => app.close())
    sys.app = app
    await assertCloud(app, sys.fixture.owner)
  }
  const base = await externalAgentLab(sys, stack, 1, 'unused', 'local-model')
  const { origin } = base
  const { owner, org } = sys.fixture
  const fix = (provider: string, model: string) =>
    sys.admin.query('UPDATE app.agent SET fixed_provider=$1,fixed_model=$2', [provider, model])
  await fix('anthropic', 'opus')
  const http = async (user: Principal, path: string, method = 'GET', body?: object) => {
    const info = await sys.app.read(user, (tx) => organizations.info(tx, org))
    return base.dispatch(`${origin}/api/v1/organizations/${org}/computer${path}`, {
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
  const code = async (program = 'claude', allowScheduled?: boolean) => {
    const reply = await http(owner, '/code', 'POST', { program, language: 'de', allowScheduled })
    assert.equal(reply.status, 200)
    const { command } = ComputerCode.parse(await reply.json())
    assert.ok(command.startsWith(`docker compose -f ${address} run --rm start ${origin} `))
    return command.split(' ').at(-1)!
  }
  // Exactly what the bridge sends: no origin and no cookie.
  const send = (path: string, body: object, key?: string) =>
    base.dispatch(origin + '/api/v1/computer' + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key && { authorization: 'Bearer ' + key }),
      },
      body: JSON.stringify(body),
    })
  const pair = (value: string) =>
    send('/pair', { code: value, platform: 'windows', release: device.release })
  const connect = async (program?: string, allowScheduled?: boolean) => {
    const reply = await pair(await code(program, allowScheduled))
    assert.equal(reply.status, 200)
    return device.Paired.parse(await reply.json())
  }
  const connectOther = async () => {
    const { other, foreignOrg } = sys.fixture
    const info = await sys.app.read(other, (tx) => organizations.info(tx, foreignOrg))
    assert.ok(info)
    const { command } = await issueComputerCode(
      sys.app,
      { ...other, expectedAccess: info.accessRevision },
      foreignOrg,
      { program: 'claude', language: 'de' },
      computerOptions(process.env),
      origin,
    )
    return device.Paired.parse(await (await pair(command.split(' ').at(-1)!)).json())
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
  const service = async (catalog?: CatalogChannel) => {
    const db = cloud
      ? await isolatedAgent(sys, (error) => assert.fail(error), 'cloud')
      : await sys.worker()
    const stop = computerWorker(
      {
        store: runStore(db, catalog),
        mail: computerStore(db),
        knowledge: knowledgePort(),
        subscription,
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
    connectOther,
    beat,
    service,
    order,
    runs,
    settled,
  }
}
