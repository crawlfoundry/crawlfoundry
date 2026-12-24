import assert from 'node:assert/strict'
import { createSecretKey, randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Client } from 'pg'
import { policy } from '@crawlfoundry/core'
import { agents, openDatabase, type Database } from '@crawlfoundry/database'
import { agentPassword, grantAgent } from '../../tools/shared-postgres.ts'
import type { TestSystem } from '../setup.ts'
import { admission, agent, org, site, task } from './action-agent-fixture.ts'

export function localIntegration() {
  const unused = () => assert.fail('Unexpected outbound call')
  return {
    checks: true,
    grants: { begin: unused, redeem: unused, grantInstallation: unused },
    integration: {
      approvalKey: createSecretKey(randomBytes(32)),
      checkSite: unused,
      previewOrigin: unused,
      grantInstallation: unused,
      forge: {
        verifyInstallation: unused,
        readVersion: unused,
        inspectResult: unused,
        readPull: unused,
        readPreview: unused,
        readDeployment: unused,
        applyApproved: unused,
        reconcile: unused,
      },
    },
  }
}

export async function isolatedAgent(
  t: Pick<TestSystem, 'urls' | 'epoch'> & { pg: { ownerPassword: string } },
  onError: (error: Error) => void,
  serviceMode: 'selfhost' | 'cloud' = 'selfhost',
) {
  const url = new URL(t.urls.migrate)
  url.username = 'test_admin'
  url.password = t.pg.ownerPassword
  const admin = new Client({ connectionString: url.href })
  await admin.connect()
  try {
    url.username = 'cf_agent'
    url.password = agentPassword(t.pg.ownerPassword)
    // The shared test server has the role already. Only the rights belong to the database.
    if ((await admin.query("SELECT FROM pg_roles WHERE rolname='cf_agent'")).rowCount)
      await grantAgent(admin)
    else {
      await admin.query(await readFile('deploy/agent-role.sql', 'utf8'))
      await admin.query("ALTER ROLE cf_agent LOGIN PASSWORD '" + url.password + "'")
    }
  } finally {
    await admin.end()
  }
  return openDatabase({ url: url.href, epoch: t.epoch, role: 'agent', policy, onError, serviceMode })
}

export async function manualSandbox(t: TestSystem, db: Database) {
  const { owner, org: team, a } = t.fixture
  const lead = agent('strategist', 500, a)
  const maker = agent('content_maker', 500, a)
  for (const candidate of [lead, maker])
    await org(t, owner, (tx) => agents.configureAgent(tx, team, candidate))
  await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [team])
  const { id } = await task(t, a)
  const instruct = () =>
    site(t, owner, a, 'start', (tx, s) =>
      agents.addInstruction(tx, s, id, 'Check the title lengths.', randomUUID()),
    )
  await instruct()
  const plan = admission(lead, a, 0, { packageId: id })
  const version = await db.process(async (tx) => {
    assert.equal(await agents.admitRun(tx, plan), 'admitted')
    assert.equal(await agents.claimRun(tx, plan.runId, plan.at), 1)
    const lease = { runId: plan.runId, generation: 1 }
    assert.equal(await agents.authorizeSandbox(tx, lease), false)
    const brief = (await agents.agenda(tx, lease)).tasks[0]!.brief!
    const next = await agents.writeBrief(
      tx,
      lease,
      id,
      'assigned',
      { ...brief.body, assignee: maker.agentId },
      brief.version,
      Date.now(),
    )
    assert.equal(
      await agents.settleRun(tx, lease, { state: 'completed', chargedCents: 0 }, Date.now()),
      'settled',
    )
    return next
  })
  const start = await site(t, owner, a, 'start', (tx, s) =>
    agents.startTask(tx, s, id, 100, randomUUID()),
  )
  assert.equal(start.agentId, maker.agentId)
  const run = admission(maker, a, 100, { packageId: id, briefVersion: version, wakeId: start.wakeId! })
  const lease = { runId: run.runId, generation: 1 }
  const claim = async () => {
    await db.process(async (tx) => {
      assert.equal(await agents.admitRun(tx, run), 'admitted')
      assert.equal(await agents.claimRun(tx, run.runId, run.at), 1)
      assert.equal(await agents.authorizeSandbox(tx, lease), true)
    })
  }
  return { id, wakeId: start.wakeId!, lease, claim, instruct }
}
