import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { priceProof } from '@crawlfoundry/core/agent-model-catalog'
import { platformModels, platformPrice } from '@crawlfoundry/core/agent-loop'
import { providerHub } from '@crawlfoundry/core/provider-settings'
import {
  agentModels,
  agents,
  agentQueue,
  impact,
  openDatabase,
  providerSettings,
} from '@crawlfoundry/database'
import { configuration } from '@crawlfoundry/database/runtime'
import { admission, agent, org } from './action-agent-fixture.ts'
import { agentMeter } from '@crawlfoundry/worker/agent'
import { setup } from '../setup.ts'

await test('isolated login requires its own secret, rotates and can only process agent deliveries', async (t) => {
  await using sys = await setup({}, { own: true })
  const dir = await mkdtemp('.agent-work/staging/agent-secret-')
  const env = process.env
  process.env = { ...env, CF_SECRET_DIR: dir, CF_EPOCH: sys.epoch, CF_DB_HOST: 'localhost' }
  t.after(async () => {
    process.env = env
    await rm(dir, { recursive: true })
  })
  await writeFile(join(dir, 'worker'), randomBytes(32).toString('hex'))
  await assert.rejects(configuration('agent'), { code: 'ENOENT' })
  await writeFile(join(dir, 'worker'), 'invalid')
  const startup = spawnSync(process.execPath, ['apps/worker/src/main.ts'], {
    env: { ...process.env, CF_AGENT_KEY_MODE: 'isolated', CF_TASK: 'agent' },
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  })
  assert.equal(startup.status, 1)
  assert.match(startup.stdout + startup.stderr, /worker.start_failed/)
  assert.match(startup.stdout + startup.stderr, /ENOENT/)
  const url = new URL(sys.urls.migrate)
  url.username = 'test_admin'
  url.password = sys.pg.ownerPassword
  const admin = new Client({ connectionString: url.href })
  await admin.connect()
  try {
    await admin.query(await readFile('deploy/agent-role.sql', 'utf8'))
    const rotate = async () => {
      const password = randomBytes(32).toString('hex')
      await admin.query("ALTER ROLE cf_agent LOGIN PASSWORD '" + password + "'")
      await writeFile(join(dir, 'agent'), password)
      const config = await configuration('agent')
      const target = new URL(config.url)
      target.host = url.host
      target.pathname = url.pathname
      return { url: target.href, epoch: config.epoch, policy, role: 'agent' as const }
    }
    const first = await rotate()
    const original = await openDatabase(first)
    await original.close()
    const next = await rotate()
    await assert.rejects(openDatabase(first), { code: '28P01' })
    const db = await openDatabase(next)
    const raw = new Client({ connectionString: next.url })
    try {
      await raw.connect()
      await db.process((tx) => agents.schedule(tx))
      const { owner, org: team, a } = sys.fixture
      assert.equal(await db.process((tx) => agents.agentPrice(tx, a)), null)
      await assert.rejects(impact.take(db, 1))
      const lead = agent('strategist', 500)
      await org(sys, owner, (tx) => agents.configureAgent(tx, team, lead))
      assert.ok(await db.process((tx) => agents.agentPrice(tx, a)))
      // The separate login reads and refreshes the model list as well.
      assert.equal((await db.process((tx) => agentModels.state(tx))).catalog, null)
      assert.equal(await db.process((tx) => agentModels.runDesk(tx, sys.fixture.a, null)), null)
      const listed = priceProof(platformPrice(platformModels[0].model)!)
      assert.equal(
        await db.process((tx) => agentModels.keepPrice(tx, admission(lead, a, 0).runId, listed)),
        false,
      )
      // The agent worker loads its accounts with this login, without the resting one.
      await providerHub(db, { agentKey: randomBytes(32), task: 'agent' }).refresh()
      await sys.admin
        .query(`INSERT INTO app.provider_setting(kind,settings,sealed,version,updated_at,price_version,valid_until)
      VALUES('openrouter','{"monthlyLimitCents":10000}','simulated',1,1,NULL,NULL),
        ('openai','{}','hidden',1,1,NULL,NULL),
        ('dataforseo','{"login":"private"}','hidden',1,1,1,1)`)
      const rows = await providerSettings.runtime(db)
      assert.deepEqual(
        rows.map((r) => r.kind),
        ['dataforseo', 'openrouter'],
      )
      assert.equal(rows[0]?.sealed, 'withheld')
      assert.equal(rows[0]?.settings.login, 'withheld')
      const unrelated = randomUUID()
      assert.equal(
        await providerSettings.reserve(
          sys.app,
          'openrouter',
          unrelated,
          10,
          providerSettings.priceBinding(rows[1]!),
        ),
        'ok',
      )
      assert.equal(await providerSettings.settle(db, unrelated, 1), false)
      const run = admission(lead, a, 0)
      await db.process(async (tx) => {
        assert.equal(await agents.admitRun(tx, run), 'admitted')
        assert.equal(await agents.claimRun(tx, run.runId, run.at), 1)
      })
      const meter = agentMeter(db)
      const ref = randomUUID()
      assert.equal(
        await meter.reserve({
          lease: { runId: run.runId, generation: 1 },
          ref,
          round: 1,
          model: run.model,
          priorCents: 0,
          channel: 'selfhost',
          eurPerUsd: '0.9',
          operatorMaximum: 20,
          maximumCents: 30,
        }),
        'ok',
      )
      const proof = { provider: 'openrouter' as const, hash: 'd'.repeat(64), usd: '0.1' }
      assert.equal(await meter.record({ runId: run.runId, generation: 2 }, ref, proof), false)
      assert.equal(await meter.record({ runId: run.runId, generation: 1 }, ref, proof), true)
      assert.equal(await meter.settle(ref, 9), true)
      assert.equal(await meter.record({ runId: run.runId, generation: 1 }, ref, proof), false)
      for (const query of [
        'SELECT * FROM app.provider_setting',
        'SELECT * FROM billing.agent_dispatch',
        'SELECT * FROM jobs.agent_run',
        'SELECT * FROM app.repository_connection',
        'SELECT * FROM data.change_files',
        "SELECT data.agent_project('{}')",
        "SELECT data.agent_change('{}','{}',gen_random_uuid(),'x','{}','x','[]')",
        'SET ROLE cf_worker',
        "SELECT app.reserve_provider_usage('openrouter',gen_random_uuid(),1)",
        'SELECT app.provider_former()',
      ]) {
        await assert.rejects(raw.query(query), { code: '42501' })
      }
      const foreign = await sys.app.queue.send('audit-v1', { operationId: randomUUID() })
      assert.ok(foreign)
      assert.equal((await raw.query('SELECT FROM pgboss.job_common WHERE id=$1', [foreign])).rowCount, 0)
      assert.equal((await raw.query('DELETE FROM pgboss.job_common WHERE id=$1', [foreign])).rowCount, 0)
      await assert.rejects(db.queue.send('audit-v1', {}), { code: '42501' })
      // The parent table must not open another queue.
      await assert.rejects(raw.query("INSERT INTO pgboss.job(name) VALUES('audit-v1')"), {
        code: '42501',
      })
      await assert.rejects(raw.query('SELECT FROM pgboss.job'), { code: '42501' })
      const id = await db.queue.send(agentQueue, { runId: randomUUID() })
      assert.ok(id)
      const [job] = await db.queue.fetch(agentQueue)
      assert.equal(job?.id, id)
      assert.equal((await db.queue.fail(agentQueue, id)).affected, 1)
      await sys.admin.query('UPDATE pgboss.job SET start_after=now() WHERE id=$1', [id])
      const [again] = await db.queue.fetch(agentQueue)
      assert.equal(again?.id, id)
      await db.queue.complete(agentQueue, id)
    } finally {
      await raw.end()
      await db.close()
    }
  } finally {
    await admin.end()
  }
})
