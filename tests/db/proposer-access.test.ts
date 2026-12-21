import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { PackageId } from '@crawlfoundry/contracts/access'
import { digest, issueReader, listReaders, revokeReader } from '@crawlfoundry/core'
import {
  claimTask,
  issueProposer,
  proposeTask,
  proposerAccess,
  proposerGrants,
  releaseTask,
  reportProgress,
  revokeProposer,
} from '@crawlfoundry/core/tasks'
import { agents, listScopes } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { agent, fixed, org, task } from './action-agent-fixture.ts'

await test('MCP proposal rights and claims end with their authority', async (suite) => {
  await using t = await setup()
  const { owner, org: team, a, b } = t.fixture
  const origin = 'http://127.0.0.1:3100'
  const request = (client: string) => ({
    requestId: randomUUID(),
    client,
    domain: 'garten.example',
    confirmed: true as const,
  })
  const key = ({ token, client, resource }: { token: string; client: string; resource: string }) =>
    ({ kind: 'mcp', digest: digest(token), client, resource }) as const
  const issue = (client: string) => issueProposer(t.app, owner, a, request(client), origin)
  const listed = async (id: string) =>
    (await proposerGrants(t.app, owner, a)).grants.find((row) => row.grantId === id)
  const take = async (actor: ReturnType<typeof key>, packageId: PackageId) => {
    const requestId = randomUUID()
    const result = await claimTask(t.app, actor, a, { packageId, requestId, ...fixed.fixedModel })
    assert.equal(result.status, 'claimed')
    assert.ok(result.runId && result.generation)
    return {
      requestId,
      lease: { runId: result.runId, generation: result.generation },
      until: result.leaseUntil,
    }
  }
  await org(t, owner, (tx) => agents.configureAgent(tx, team, agent('strategist', 500)))

  await suite.test('a fresh proposal key has a real one-hour end date', async () => {
    const grant = await issue('local')
    const row = await listed(grant.grantId)
    assert.ok(row?.active && grant.expiresAt !== null)
    assert.equal(grant.expiresAt, row.approvedAt + 3_600_000)
    assert.equal(row.expiresAt, grant.expiresAt)
    assert.equal(await proposerAccess(t.app, key(grant), b), false)
    await revokeProposer(t.app, owner, a, grant.grantId)
    assert.equal(await proposerAccess(t.app, key(grant), a), false)
    assert.equal((await t.app.read(key(grant), (tx) => listScopes(tx, a))).length, 1)
  })

  await suite.test('legacy open-ended readers lose only their expired proposal rights', async () => {
    const reader = await issueReader(
      t.app,
      owner,
      a,
      { ...request('legacy'), kind: 'mcp', scope: 'audit:read' },
      origin,
    )
    assert.equal(reader.expires, null)
    await t.admin.query(
      'INSERT INTO app.work_proposer(grant_id,approved_by,approved_at) VALUES ($1,$2,$3)',
      [reader.id, owner.subject, Date.now()],
    )
    const { lease } = await take(key(reader), (await task(t, a)).id)
    // Simulate an outstanding claim made before this upgrade. Re-running
    // the repair must neither grant more time nor duplicate a hand-back.
    const approvedAt = Date.now() - 3_601_000
    await t.admin.query('UPDATE app.work_proposer SET approved_at=$2 WHERE grant_id=$1', [
      reader.id,
      approvedAt,
    ])
    for (let i = 0; i < 2; i++)
      await t.admin.query('SELECT jobs.sync_proposer_claims(g) FROM app.access_grant g WHERE id=$1', [
        reader.id,
      ])
    const steps = await t.admin.query(
      `SELECT r.state,s.kind FROM jobs.agent_run r JOIN data.task_step s ON s.run_id=r.id
       WHERE r.id=$1 AND s.kind='handedBack'`,
      [lease.runId],
    )
    assert.deepEqual(steps.rows, [{ state: 'expired', kind: 'handedBack' }])
    assert.equal(await proposerAccess(t.app, key(reader), a), false)
    const row = await listed(reader.id)
    assert.equal(row?.active, false)
    assert.equal(row?.expiresAt, approvedAt + 3_600_000)
    const readers = await listReaders(t.app, owner, a)
    assert.equal(readers.readers.find((r) => r.id === reader.id)?.expires, null)
    assert.equal((await t.app.read(key(reader), (tx) => listScopes(tx, a))).length, 1)
  })

  await suite.test('claims on a local computer cannot outlast a shortened key', async () => {
    const grant = await issue('brief')
    const actor = key(grant)
    const { id } = await task(t, a)
    const claim = await take(actor, id)
    const until = Date.now() + 300_000
    await t.admin.query('UPDATE app.access_grant SET expires_at=to_timestamp($2/1000.0) WHERE id=$1', [
      grant.grantId,
      until,
    ])
    const replay = await claimTask(t.app, actor, a, {
      packageId: id,
      requestId: claim.requestId,
      ...fixed.fixedModel,
    })
    assert.equal(replay.leaseUntil, until)
    assert.equal((await take(actor, (await task(t, a)).id)).until, until)
    const report = await reportProgress(t.app, actor, a, { ...claim.lease, kind: 'note', note: 'Read' })
    assert.equal(report.leaseUntil, until)
    await proposeTask(t.app, actor, a, {
      ...claim.lease,
      packageId: id,
      requestId: randomUUID(),
      summary: 'A new title',
      instruction: { steps: ['Edit the title'], pages: [] },
    })
    const run = await t.admin.query('SELECT environment,lease_until FROM jobs.agent_run WHERE id=$1', [
      claim.lease.runId,
    ])
    assert.deepEqual(run.rows, [{ environment: 'own_computer', lease_until: String(until) }])
    await releaseTask(t.app, actor, a, { ...claim.lease, outcome: 'released' })
    await assert.rejects(
      claimTask(t.app, actor, a, { packageId: id, requestId: claim.requestId, ...fixed.fixedModel }),
      {
        code: 'conflict',
      },
    )
  })

  await suite.test('simultaneous claims respect the three-task limit', async () => {
    const grant = await issue('parallel')
    const actor = key(grant)
    const tasks: PackageId[] = []
    for (let i = 0; i < 4; i++) tasks.push((await task(t, a)).id)
    const claims = await Promise.all(
      tasks.map((packageId) =>
        claimTask(t.app, actor, a, { packageId, requestId: randomUUID(), ...fixed.fixedModel }),
      ),
    )
    assert.deepEqual(claims.map((c) => c.status).sort(), ['claimed', 'claimed', 'claimed', 'limit'])
    await revokeProposer(t.app, owner, a, grant.grantId)
    const runs = await t.admin.query('SELECT state FROM jobs.agent_run WHERE grant_id=$1', [
      grant.grantId,
    ])
    assert.deepEqual(runs.rows, Array(3).fill({ state: 'revoked' }))
  })

  await suite.test('revoking the reader frees its task immediately and only once', async () => {
    const first = await issue('first')
    const next = await issue('next')
    const { id } = await task(t, a)
    const { lease } = await take(key(first), id)
    await revokeReader(t.app, owner, a, first.grantId)
    await revokeReader(t.app, owner, a, first.grantId)
    await assert.rejects(reportProgress(t.app, key(first), a, { ...lease, kind: 'note' }), {
      code: 'unauthorized',
    })
    const result = await t.admin.query(
      `SELECT r.state,r.charged_cents,r.lease_until,s.kind FROM jobs.agent_run r
       LEFT JOIN data.task_step s ON s.run_id=r.id AND s.kind='handedBack' WHERE r.id=$1`,
      [lease.runId],
    )
    assert.deepEqual(result.rows, [
      { state: 'revoked', charged_cents: 0, lease_until: null, kind: 'handedBack' },
    ])
    const second = await take(key(next), id)
    await t.admin.query(
      'UPDATE app.membership SET active=false WHERE organization_id=$1 AND user_id=$2',
      [team, owner.subject],
    )
    const revoked = await t.admin.query('SELECT state FROM jobs.agent_run WHERE id=$1', [
      second.lease.runId,
    ])
    assert.deepEqual(revoked.rows, [{ state: 'revoked' }])
  })
})
