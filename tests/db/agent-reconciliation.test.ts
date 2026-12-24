import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { agentReceipt, matchAgentReceipt } from '../../deploy/agent-receipt.ts'
import { test } from 'node:test'
import { digest, policy } from '@crawlfoundry/core'
import { operatorCents, runCents } from '@crawlfoundry/core/agent-loop'
import { agents } from '@crawlfoundry/database'
import { restore } from '@crawlfoundry/database/migrate'
import { maintain, Maintenance } from '@crawlfoundry/database/operator'
import { agentMeter } from '@crawlfoundry/worker/agent'
import { setup } from '../setup.ts'
import { admission, agent, org } from './action-agent-fixture.ts'

await test('the CLI binds one original document and never forwards its contents', () => {
  const file = fileURLToPath(import.meta.url)
  const evidenceSha256 = createHash('sha256').update(readFileSync(file)).digest('hex')
  assert.deepEqual(agentReceipt([file], '{"amountUsd":"0.13"}'), { amountUsd: '0.13', evidenceSha256 })
  assert.throws(() => agentReceipt([], '{}'))
  assert.throws(() => agentReceipt([file, file], '{}'))
  assert.throws(() => agentReceipt([file], '{"evidenceSha256":"invented"}'))
})

await test('a verified operator receipt closes only its own held call and wallet reservation', async () => {
  await using t = await setup()
  const { owner, org: team, a, b, foreignOrg } = t.fixture
  const worker = await t.worker()
  await using stack = new AsyncDisposableStack()
  stack.defer(() => worker.close())
  const lead = agent('strategist', 500)
  await org(t, owner, (tx) => agents.configureAgent(tx, team, lead))
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await t.admin.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [team])
  await t.admin.query(`INSERT INTO app.provider_setting(kind,settings,sealed,version,updated_at)
    VALUES('openrouter','{"monthlyLimitCents":10000}','simulated',1,1)`)
  const meter = agentMeter(worker)
  const scope = { email: 'owner@demo.example', organization: team, workspace: a }
  const exec = (command: unknown, epoch: string = t.epoch) =>
    maintain(t.urls.migrate, epoch, Maintenance.parse(command), { operatorCents, runCents })
  const begin = async (cap: number) => {
    const run = admission(lead, a, cap)
    const { runId, at } = run
    await worker.process(async (tx) => {
      assert.equal(await agents.admitRun(tx, run), 'admitted')
      assert.equal(await agents.claimRun(tx, runId, at), 1)
    })
    const lease = { runId, generation: 1 }
    const reserve = async (round: number, priorCents: number) => {
      const ref = randomUUID()
      assert.equal(
        await meter.reserve({
          lease,
          ref,
          round,
          model: run.model,
          priorCents,
          channel: cap ? 'cloud' : 'selfhost',
          eurPerUsd: '0.9',
          operatorMaximum: 20,
          maximumCents: 30,
        }),
        'ok',
      )
      return ref
    }
    return { lease, reserve, at }
  }
  const { lease, reserve } = await begin(100)
  const first = await reserve(1, 0)
  const proof = (id: string) => ({ provider: 'openrouter' as const, hash: digest(id), usd: '0.1' })
  const firstId = 'generation-first-round'
  assert.equal(await meter.record(lease, first, proof(firstId)), true)
  assert.equal(await meter.settle(first, 9), true)
  const ref = await reserve(2, 14)
  const receipt = {
    ref,
    runId: lease.runId,
    externalId: 'generation-test-1',
    evidenceSha256: createHash('sha256').update('receipt one').digest('hex'),
    outcome: 'charged',
    amountUsd: '0.1',
  }
  const cmd = { action: 'reconcile-agent', ...scope, confirmed: true, receipt }
  const review = { action: 'agent-receipts', ...scope }
  await assert.rejects(exec(cmd))
  await worker.process((tx) => agents.holdRun(tx, lease))
  // The same amount on two rounds is not evidence that the first invoice paid for both.
  await assert.rejects(exec({ ...cmd, receipt: { ...receipt, externalId: firstId } }), {
    code: '23505',
  })
  await assert.rejects(meter.settle(ref, 0), { code: 'forbidden' })
  await assert.rejects(
    worker.process((tx) =>
      agents.settleRun(
        tx,
        { ...lease, generation: 2 },
        { state: 'failed', chargedCents: 0 },
        Date.now(),
      ),
    ),
  )
  const pending = await exec(review)
  assert.ok('pending' in pending && typeof pending.pending !== 'number')
  assert.equal(pending.pending[0]?.ref, ref)
  assert.deepEqual(await exec({ ...review, workspace: b }), { pending: [] })
  await assert.rejects(
    maintain(t.urls.app, t.epoch, Maintenance.parse(cmd), { operatorCents, runCents }),
  )
  for (const changes of [
    { workspace: b },
    { organization: foreignOrg },
    { email: 'guest@studio.example' },
  ])
    await assert.rejects(exec({ ...cmd, ...changes }))
  assert.throws(() => Maintenance.parse({ ...cmd, confirmed: false }))
  for (const changes of [
    { externalId: '' },
    { amountUsd: '0' },
    { outcome: 'not_charged' },
    { evidenceSha256: '' },
    { chargedCents: 0 },
  ])
    assert.throws(() => Maintenance.parse({ ...cmd, receipt: { ...receipt, ...changes } }))
  for (const changes of [
    { ref: first },
    { ref: randomUUID() },
    { runId: randomUUID() },
    { amountUsd: '1' },
  ])
    await assert.rejects(exec({ ...cmd, receipt: { ...receipt, ...changes } }))
  using folder = mkdtempDisposableSync(join(tmpdir(), 'cf-agent-'))
  const file = join(folder.path, 'original.json')
  const statement = {
    organization: team,
    workspace: a,
    accountId: pending.pending[0]?.accountId,
    model: pending.pending[0]?.model,
    ref,
    currency: 'USD',
    externalId: receipt.externalId,
    amountUsd: receipt.amountUsd,
    outcome: receipt.outcome,
  }
  const autoMatch = (reviewResult: unknown = pending) =>
    matchAgentReceipt([file], true, scope, reviewResult)
  for (const change of [
    { organization: foreignOrg },
    { workspace: b },
    { accountId: randomUUID() },
    { model: 'other' },
    { ref: first },
    { externalId: undefined },
    { amountUsd: null },
    { amountUsd: '0' },
    { currency: 'EUR' },
    { outcome: 'not_charged' },
  ]) {
    writeFileSync(file, JSON.stringify({ ...statement, ...change }))
    assert.equal(autoMatch(), null)
  }
  const source = JSON.stringify(statement)
  writeFileSync(file, '{"amountUsd":"0.02",' + source.slice(1))
  assert.equal(autoMatch(), null)
  writeFileSync(file, source)
  assert.throws(() => matchAgentReceipt([file], false, scope, pending))
  assert.equal(autoMatch({ pending: [...pending.pending, ...pending.pending] }), null)
  receipt.evidenceSha256 = createHash('sha256').update(source).digest('hex')
  assert.deepEqual(autoMatch(), receipt)
  const balances = async (call = receipt) =>
    (
      await t.admin.query<Record<string, unknown>>(
        `SELECT r.state,r.charged_cents,u.cost_cents,w.reserved::int,w.balance::int,
      (SELECT count(*)::int FROM billing.agent_receipt) AS receipts
     FROM jobs.agent_run r JOIN billing.wallet w USING(organization_id)
     JOIN app.provider_usage u ON u.id=$2 WHERE r.id=$1`,
        [call.runId, call.ref],
      )
    ).rows[0]
  // Fail after the receipt and operator charge. Both must roll back.
  await t.admin.query(`CREATE TRIGGER reject_test_settlement BEFORE UPDATE ON jobs.agent_run
    FOR EACH ROW EXECUTE FUNCTION billing.immutable_posting()`)
  await assert.rejects(exec(cmd), { code: '55000' })
  await t.admin.query('DROP TRIGGER reject_test_settlement ON jobs.agent_run')
  assert.deepEqual(await balances(), {
    state: 'running',
    charged_cents: null,
    cost_cents: null,
    reserved: 100,
    balance: 1000,
    receipts: 0,
  })
  const result = await Promise.all([
    exec({ ...cmd, receipt: autoMatch() }),
    exec({ ...cmd, receipt: autoMatch() }),
  ])
  assert.equal(autoMatch(await exec(review)), null)
  assert.deepEqual(result.map((x) => 'status' in x && x.status).sort(), ['reconciled', 'same'])
  assert.deepEqual(await balances(), {
    state: 'failed',
    charged_cents: 28,
    cost_cents: 9,
    reserved: 0,
    balance: 972,
    receipts: 1,
  })
  assert.deepEqual(await exec(review), { pending: [] })
  const counters = await t.admin.query(
    `SELECT c.reserved,c.consumed,h.settled FROM billing.counter c JOIN billing.budget b ON b.id=c.budget
     JOIN billing.agent_hold h ON h.budget=c.budget AND h."window"=c."window"
     WHERE h.run_id=$1 AND b.kind='organization' AND b.unit='cents' AND b.period='monthly'`,
    [lease.runId],
  )
  assert.deepEqual(counters.rows, [{ reserved: 0, consumed: 28, settled: true }])
  await assert.rejects(exec({ ...cmd, receipt: { ...receipt, amountUsd: '0.08' } }))
  await assert.rejects(t.admin.query('DELETE FROM billing.agent_receipt'), { code: '55000' })
  assert.equal(await meter.settle(ref, 0), false)
  assert.equal(await worker.process((tx) => agents.claimRun(tx, lease.runId, Date.now())), null)
  const second = await begin(100)
  const noCharge = {
    ...receipt,
    ref: await second.reserve(1, 0),
    runId: second.lease.runId,
    amountUsd: '0',
    outcome: 'not_charged',
  }
  await worker.process((tx) => agents.holdRun(tx, second.lease))
  await assert.rejects(exec({ ...cmd, receipt: noCharge }), { code: '23505' })
  noCharge.externalId = 'generation-test-2'
  await assert.rejects(exec({ ...cmd, receipt: noCharge }), { code: '23505' })
  noCharge.evidenceSha256 = createHash('sha256').update('receipt two').digest('hex')
  assert.deepEqual(await exec({ ...cmd, receipt: noCharge }), {
    status: 'reconciled',
    chargedCents: 0,
    operatorCents: 0,
  })
  const third = await begin(0)
  const operatorOnly = {
    ...receipt,
    ref: await third.reserve(1, 0),
    runId: third.lease.runId,
    externalId: 'generation-test-3',
    evidenceSha256: createHash('sha256').update('receipt three').digest('hex'),
  }
  assert.equal(await worker.process((tx) => agents.recoverRuns(tx, third.at + 700_000)), 0)
  const late = proof(operatorOnly.externalId)
  const open = async () => {
    const report = await exec(review)
    assert.ok('pending' in report && Array.isArray(report.pending))
    return report.pending.find((row) => row.ref === operatorOnly.ref)
  }
  // Recovery fenced the first worker. No other generation, run or previous invoice can bind here.
  assert.equal(await meter.record({ ...third.lease, generation: 2 }, operatorOnly.ref, late), false)
  assert.equal(await meter.record(lease, operatorOnly.ref, late), false)
  await assert.rejects(meter.record(third.lease, operatorOnly.ref, proof(receipt.externalId)))
  assert.equal((await open())?.externalIdSha256, null)
  assert.equal(await meter.record(third.lease, operatorOnly.ref, late), false)
  assert.equal(await meter.record(third.lease, operatorOnly.ref, proof('another-call')), false)
  const held = await open()
  assert.equal(held?.externalIdSha256, late.hash)
  assert.equal(held?.reportedUsd, late.usd)
  assert.equal(held?.operatorCents, null)
  await assert.rejects(meter.settle(operatorOnly.ref, 9), { code: 'forbidden' })
  for (const change of [{ externalId: 'another-call' }, { amountUsd: '0.09' }])
    await assert.rejects(exec({ ...cmd, receipt: { ...operatorOnly, ...change } }))
  assert.deepEqual(await exec({ ...cmd, receipt: operatorOnly }), {
    status: 'reconciled',
    chargedCents: 0,
    operatorCents: 9,
  })
  assert.deepEqual(await balances(), {
    state: 'failed',
    charged_cents: 28,
    cost_cents: 9,
    reserved: 0,
    balance: 972,
    receipts: 3,
  })

  // Two independent workers must not attach one supplier ID to two different dispatches.
  const peer = await t.worker()
  stack.defer(() => peer.close())
  const parallel = []
  for (const sender of [meter, agentMeter(peer)]) {
    const active = await begin(0)
    parallel.push({ sender, lease: active.lease, ref: await active.reserve(1, 0) })
  }
  const collision = await Promise.allSettled(
    parallel.map((p) => p.sender.record(p.lease, p.ref, proof('one-invoice'))),
  )
  assert.deepEqual(collision.map((r) => r.status).sort(), ['fulfilled', 'rejected'])
  const other = parallel[collision.findIndex((r) => r.status === 'rejected')]!
  assert.equal(await other.sender.record(other.lease, other.ref, proof('separate-invoice')), true)
  for (const p of parallel) assert.equal(await p.sender.settle(p.ref, 9), true)
  assert.equal(await worker.process((tx) => agents.recoverRuns(tx, Date.now() + 700_000)), 2)

  // The backup caught this call before its lease expired or the worker reported a failure.
  const interrupted = await begin(100)
  const match = {
    ...receipt,
    ref: await interrupted.reserve(1, 0),
    runId: interrupted.lease.runId,
    externalId: 'generation-test-4',
    evidenceSha256: createHash('sha256').update('receipt four').digest('hex'),
  }
  await stack.disposeAsync()
  await restore(t.urls.migrate, policy)
  const epoch = await restore(t.urls.migrate, policy)
  const recovered = { ...cmd, receipt: match }
  await assert.rejects(exec(recovered, epoch), /Installation paused/)
  // Simulate explicit operator reauthorization on this disposable database.
  await t.admin.query('UPDATE app.membership SET active=true WHERE user_id=$1 AND organization_id=$2', [
    owner.subject,
    team,
  ])
  await t.admin.query('UPDATE app.installation SET paused=false,operator_id=$1', [owner.subject])
  const restored = await exec(review, epoch)
  assert.ok('pending' in restored && Array.isArray(restored.pending))
  assert.deepEqual(
    restored.pending.map((row) => row.ref),
    [match.ref],
  )
  assert.deepEqual(await balances(match), {
    state: 'running',
    charged_cents: null,
    cost_cents: null,
    reserved: 100,
    balance: 972,
    receipts: 3,
  })
  const amounts = { chargedCents: 14, operatorCents: 9 }
  assert.deepEqual(await exec(recovered, epoch), { status: 'reconciled', ...amounts })
  assert.deepEqual(await exec(recovered, epoch), { status: 'same', ...amounts })
  assert.deepEqual(await balances(match), {
    state: 'failed',
    charged_cents: 14,
    cost_cents: 9,
    reserved: 0,
    balance: 958,
    receipts: 4,
  })
})
