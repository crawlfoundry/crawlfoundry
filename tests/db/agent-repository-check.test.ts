import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import { StartQuote } from '@crawlfoundry/contracts/agents'
import { type RepositoryPermit } from '@crawlfoundry/contracts/repository-source'
import { policy } from '@crawlfoundry/core'
import { platformGateway, schedulePass, type AgentSandbox } from '@crawlfoundry/core/agent-loop'
import { canonicalProgram } from '@crawlfoundry/core/agent-sandbox'
import { readRepositoryFiles, repositorySource } from '@crawlfoundry/core/repository-read'
import { StartAccepted } from '@crawlfoundry/core/tasks'
import { agents, bind, listScopes, repositoryRead } from '@crawlfoundry/database'
import * as repository from '@crawlfoundry/database/repository'
import { restore } from '@crawlfoundry/database/migrate'
import { agentMeter, agentWorker, knowledgePort } from '@crawlfoundry/worker/agent'
import { configuredSandbox } from '../../apps/worker/src/agent/sandbox.ts'
import { pricing, schedulerStore } from '../../apps/worker/src/agent/store.ts'
import { withRepository } from '../../apps/worker/src/sandboxd/repository.ts'
import { directTaskFixture } from './agent-direct-fixture.ts'
import { localIntegration } from './sandbox-access-fixture.ts'

const lab = process.env.CF_SANDBOX_LAB === '1'
const selection = {
  kind: 'html_canonical',
  repositoryId: 84,
  revision: 1,
  commit: 'a'.repeat(40),
  paths: ['web/index.html', 'web/page.htm'],
} as const
const valid =
  '<html><head><!-- hidden-marker --><LINK REL="CANONICAL" href="https://example.test/"></head></html>'
const invalid = '<html><head><!-- <link rel="canonical" href="https://example.test/"> --></head></html>'

type Fixture = Awaited<ReturnType<typeof directTaskFixture>>
async function connect({ app, owner, org, a }: Fixture) {
  const connection = {
    organizationId: org,
    workspaceId: a,
    installationId: 23,
    repositoryId: 84,
    revision: 1,
    owner: 'studio',
    repo: 'site',
    baseBranch: 'main',
    root: 'web',
    access: 'read' as const,
  }
  await app.write(owner, async (tx) => {
    const [scope] = await listScopes(tx, a)
    await bind(tx, scope!, 'start')
    const { installationId, repositoryId, owner: account, repo, baseBranch } = connection
    const projects = [{ repositoryId, owner: account, repo, baseBranch }]
    await repository.confirmAccount(tx, scope!, {
      installationId,
      account,
      kind: null,
      all: false,
      projects,
    })
    assert.deepEqual((await repository.change(tx, scope!, 0, connection))?.connection, connection)
  })
  return connection
}

async function order({ post, path, maker }: Fixture) {
  const url = path + '/start'
  const { direct, maximumCents, agentId, repositoryCheck } = StartQuote.parse(
    await post(url, { quote: true, repositoryCheck: selection }),
  )
  assert.deepEqual(repositoryCheck, selection)
  assert.ok(direct && maximumCents > 0)
  assert.equal(agentId, maker.agentId)
  const { proof, expiresAt } = direct
  return {
    key: randomUUID(),
    maximumCents,
    direct: { proof, expiresAt },
    repositoryCheck: { ...selection, confirmed: true },
  }
}

async function startCheck(t: Fixture) {
  const body = await order(t)
  const url = t.path + '/start'
  const result = StartAccepted.parse(await t.post(url, body))
  assert.equal(result.status, 'requested')
  assert.ok(result.wakeId)
  assert.deepEqual(await t.post(url, body), { ...result, status: 'same' })
  return result.wakeId
}

async function verifyApproval(t: Fixture) {
  const url = t.path + '/start'
  const body = await order(t)
  await t.post(url, body, 403, t.reader)
  await t.post(url, body, 404, t.owner, t.b)
  await t.post(url, { ...body, repositoryCheck: selection }, 400)
  await t.post(url, { ...body, direct: undefined }, 400)
  await t.post(url, { ...body, repositoryCheck: undefined }, 409)
  for (const paths of [['web/index.css'], ['web/.env'], ['web/x.html', 'web/X.html']])
    await t.post(url, { quote: true, repositoryCheck: { ...selection, paths } }, 400)
  for (const patch of [
    { commit: 'b'.repeat(40) },
    { paths: [...selection.paths].reverse() },
    { paths: ['elsewhere/index.html'] },
    { revision: 2 },
    { repositoryId: 85 },
  ])
    await t.post(url, { ...body, repositoryCheck: { ...body.repositoryCheck, ...patch } }, 409)
  assert.equal((await t.admin.query('SELECT FROM jobs.repository_read')).rowCount, 0)
  assert.equal((await t.admin.query("SELECT FROM jobs.task_wake WHERE state='open'")).rowCount, 0)
}

type Mode =
  | 'pass'
  | 'fail'
  | 'denied'
  | 'revoked'
  | 'after'
  | 'late'
  | 'expired'
  | 'broken'
  | 'invalid'
  | 'unknown'

async function checkedWorker(t: Fixture, stack: AsyncDisposableStack) {
  const { db, shared, app, admin, model, hub, post, path } = t
  const connection = await connect(t)
  let mode: Mode = 'pass'
  let wake = ''
  let calls = 0
  let fetches = 0
  let proof: RepositoryPermit | undefined
  const revoke = () => post(path + '/repository-read', { action: 'revoke', wakeId: wake })
  const source = repositorySource(db, (permit, signal) =>
    readRepositoryFiles(
      app,
      {
        async readFiles(binding, commit, paths) {
          fetches++
          assert.deepEqual(binding, connection)
          assert.equal(commit, selection.commit)
          assert.deepEqual(paths, selection.paths)
          proof = permit
          assert.equal(await db.process((tx) => repositoryRead.recordCheck(tx, permit, 'pass')), false)
          if (mode === 'revoked') await revoke()
          if (mode === 'broken') throw new Error('Simulated read failure')
          return paths.map((path, i) => ({
            path: mode === 'invalid' ? 'web/substitute.html' : path,
            mode: '100644',
            type: 'blob',
            content: mode === 'fail' && i === 1 ? invalid : valid,
          }))
        },
      },
      permit,
      signal,
    ),
  )
  const peer = lab ? configuredSandbox(db, source) : undefined
  if (lab) assert.ok(peer)
  const sandbox: AgentSandbox = {
    authorize: (lease) => db.process((tx) => agents.authorizeSandbox(tx, lease)),
    async execute(lease, program, signal, check) {
      assert.equal(program, canonicalProgram)
      assert.equal(check, 'html_canonical')
      assert.equal(
        await db.process((tx) =>
          agents.reserveCall(tx, {
            lease,
            ref: randomUUID(),
            round: 1,
            model,
            channel: 'selfhost',
            eurPerUsd: '1',
            priorCents: 0,
            maximumCents: 1,
            operatorMaximum: 1,
          }),
        ),
        'stopped',
      )
      const permit = await source.authorize(lease, signal)
      assert.ok(permit)
      await assert.rejects(
        db.process((tx) =>
          agents.writeStep(
            tx,
            lease,
            t.packageId,
            {
              kind: 'checked',
              summary: 'Premature result',
            },
            Date.now(),
          ),
        ),
        { code: 'forbidden' },
      )
      await assert.rejects(
        shared.process((tx) => repositoryRead.recordCheck(tx, permit, 'pass')),
        { code: 'forbidden' },
      )
      assert.equal(await db.process((tx) => repositoryRead.recordCheck(tx, permit, 'pass')), false)
      if (mode === 'expired')
        await admin.query(
          'UPDATE jobs.repository_read SET granted_at=granted_at-300000,expires_at=expires_at-300000 WHERE wake_id=$1',
          [wake],
        )
      const result =
        peer && mode !== 'denied'
          ? await peer.execute(lease, program, signal, check)
          : await withRepository(
              mode === 'denied' ? undefined : source,
              lease,
              signal,
              (snapshot) => {
                assert.ok(snapshot)
                return Promise.resolve({ status: 'ok', output: mode === 'fail' ? 'fail' : 'pass' })
              },
              (approval, verdict) =>
                db.process((tx) => repositoryRead.recordCheck(tx, approval, verdict)),
            )
      if (mode === 'after') await revoke()
      return result
    },
  }
  const input = z.object({
    model: z.literal(model),
    messages: z.array(z.object({ content: z.string() })),
    tools: z.array(z.unknown()).optional(),
  })
  const models = platformGateway(hub.profile, async ({ body }) => {
    const request = input.parse(JSON.parse(body!))
    calls++
    if (calls > 1) {
      assert.equal(request.tools, undefined)
      assert.equal(request.messages.length, 2)
      assert.equal(request.messages[1]?.content, mode === 'fail' ? 'fail' : 'pass')
      assert.doesNotMatch(body!, /hidden-marker|web\/|example\.test|Findings per URL/)
      assert.ok(proof)
      const row = await admin.query<{ check_result: string | null; checked_at: string | null }>(
        'SELECT check_result, checked_at FROM jobs.repository_read WHERE wake_id=$1',
        [wake],
      )
      assert.equal(row.rows[0]?.check_result, request.messages[1]?.content)
      assert.ok(row.rows[0]?.checked_at)
      if (mode === 'late') await revoke()
    }
    return JSON.stringify({
      id: randomUUID(),
      choices: [
        { message: { content: 'Inspect the rendered head.', tool_calls: calls === 1 ? [t.plan] : [] } },
      ],
      ...(mode !== 'unknown' && { usage: { prompt_tokens: 10, completion_tokens: 20, cost: '0.01' } }),
    })
  })
  const first = await t.start(t.lead)
  const knowledge = knowledgePort()
  const stop = await agentWorker(
    db,
    { models, knowledge, meter: agentMeter(db), channelOf: () => 'selfhost', sandbox },
    { slots: 1, every: 300000 },
  )
  stack.defer(stop)
  await t.settled(first, 'completed', 1)
  const store = schedulerStore(db, pricing(db, () => 'selfhost').price)
  return {
    calls: () => calls,
    fetches: () => fetches,
    async admit(selected: Mode, id: string) {
      mode = selected
      wake = id
      proof = undefined
      const pass = await schedulePass({
        store,
        models,
        knowledgeVersion: knowledge.version,
        clock: Date.now,
      })
      assert.equal(pass.length, 1)
      return pass[0]!
    },
  }
}

await test(`one approved HTML check gates one model call (${lab ? 'Firecracker' : 'simulated VM'})`, async () => {
  await using stack = new AsyncDisposableStack()
  const t = await directTaskFixture(stack, localIntegration())
  await using workers = new AsyncDisposableStack()
  const worker = await checkedWorker(t, workers)
  await verifyApproval(t)
  for (const expected of ['pass', 'fail'] as const) {
    const wake = await startCheck(t)
    const admission = await worker.admit(expected, wake)
    assert.equal(admission.outcome, 'admitted')
    const run = await t.settled(wake, 'completed', 1)
    assert.equal(run, admission.runId)
    const detail = await t.detail()
    const step = detail.steps.find((entry) => entry.runId === run)
    assert.equal(step?.summary, 'HTML canonical: ' + expected)
    assert.equal(step.result, 'Inspect the rendered head.')
    assert.doesNotMatch(JSON.stringify(detail), /hidden-marker|web\/index.html|web\/page.htm/)
    assert.deepEqual(
      (
        await t.admin.query(
          'SELECT kind,summary,result,cost_cents FROM data.task_step WHERE run_id=$1',
          [run],
        )
      ).rows,
      [
        {
          kind: 'checked',
          summary: 'HTML canonical: ' + expected,
          result: 'Inspect the rendered head.',
          cost_cents: 1,
        },
      ],
    )
    await assert.rejects(
      t.db.process((tx) =>
        agents.settleRun(
          tx,
          { runId: run, generation: 1 },
          {
            state: 'completed',
            chargedCents: 1,
            repositoryExplanation: 'Duplicate',
          },
          Date.now(),
        ),
      ),
      { code: 'forbidden' },
    )
  }
  assert.equal(worker.fetches(), 2)
  assert.equal(worker.calls(), 3)

  // A missing grant must cancel admission even though the direct approval remains.
  const missing = await startCheck(t)
  await t.admin.query('DELETE FROM jobs.repository_read WHERE wake_id=$1', [missing])
  assert.equal((await worker.admit('pass', missing)).outcome, 'disabled')
  assert.deepEqual(
    (await t.admin.query('SELECT state,run_id FROM jobs.task_wake WHERE id=$1', [missing])).rows,
    [{ state: 'cancelled', run_id: null }],
  )

  for (const [mode, state, charge] of [
    ['denied', 'cancelled', 0],
    ['expired', 'cancelled', 0],
    ['revoked', 'failed', 0],
    ['broken', 'failed', 0],
    ['invalid', 'failed', 0],
    ['after', 'cancelled', 0],
    ['late', 'cancelled', 1],
  ] as const) {
    const wake = await startCheck(t)
    const { runId, outcome } = await worker.admit(mode, wake)
    assert.equal(outcome, 'admitted')
    assert.equal(await t.settled(wake, state, charge), runId)
    assert.equal(
      (await t.admin.query('SELECT FROM data.task_step WHERE run_id=$1', [runId])).rowCount,
      0,
    )
    assert.equal(
      (await t.admin.query('SELECT FROM billing.agent_dispatch WHERE run_id=$1', [runId])).rowCount,
      charge,
    )
    assert.equal(worker.calls(), 3 + charge)
  }
  assert.deepEqual(
    (await t.admin.query('SELECT reserved,consumed FROM billing.counter WHERE budget=$1', [t.budget]))
      .rows,
    [{ reserved: 0, consumed: 4 }],
  )

  // An unconfirmed model response remains held across duplicate delivery and
  // restore. Its held maximum also blocks another approval.
  const pending = await startCheck(t)
  const { runId } = await worker.admit('unknown', pending)
  const held = async () =>
    (
      await t.admin.query<{ generation: number; failure: string | null; charged_cents: number | null }>(
        'SELECT generation, failure, charged_cents FROM jobs.agent_run WHERE id=$1',
        [runId],
      )
    ).rows
  const until = Date.now() + 30000
  while (!(await held())[0]?.failure && Date.now() < until) await wait(50)
  await workers.disposeAsync()
  const expected = [{ generation: 2, failure: 'acceptance_unknown', charged_cents: null }]
  assert.deepEqual(await held(), expected)
  assert.equal(await t.db.process((tx) => agents.claimRun(tx, runId, Date.now())), null)
  assert.equal(await t.db.process((tx) => agents.recoverRuns(tx, Date.now() + 900000)), 0)
  assert.equal(worker.calls(), 5)
  await t.post(t.path + '/start', { quote: true, repositoryCheck: selection }, 409)
  await t.closeServer()
  await restore(t.urls.migrate, policy)
  assert.deepEqual(await held(), expected)
  assert.equal(
    (await t.admin.query('SELECT FROM jobs.repository_read WHERE revoked_at IS NULL')).rowCount,
    0,
  )
})

await test('restore cancels an unclaimed check without creating a run or copying approval', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await directTaskFixture(stack, localIntegration())
  await using workers = new AsyncDisposableStack()
  const worker = await checkedWorker(t, workers)
  await workers.disposeAsync()
  const unclaimed = await startCheck(t)
  await t.closeServer()
  await restore(t.urls.migrate, policy)
  assert.deepEqual(
    (await t.admin.query('SELECT state,run_id FROM jobs.task_wake WHERE id=$1', [unclaimed])).rows,
    [{ state: 'cancelled', run_id: null }],
  )
  assert.equal(
    (await t.admin.query('SELECT FROM jobs.repository_read WHERE revoked_at IS NULL')).rowCount,
    0,
  )
  assert.equal(worker.fetches(), 0)
  assert.equal(worker.calls(), 1)
})

await test('if the grant cannot be saved the start, step, price approval and key roll back together', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await directTaskFixture(stack, localIntegration())
  await using workers = new AsyncDisposableStack()
  const worker = await checkedWorker(t, workers)
  await workers.disposeAsync()
  // Only one step remains. The ordinary start would consume it, so there is
  // no room to publish the required result after the wake has been created.
  await t.admin.query(
    `
    SELECT data.write_step($1,$2,'agent:'||$3,'worked','Synthetic history',NULL,NULL,NULL,NULL,NULL,NULL,$4)
      FROM generate_series((SELECT count(*)::int+1 FROM data.task_step WHERE workspace_id=$1 AND package_id=$2),199)
    `,
    [t.a, t.packageId, t.maker.agentId, Date.now()],
  )
  const body = await order(t)
  await t.post(t.path + '/start', body, 409)
  assert.deepEqual(
    (
      await t.admin.query(
        `
    SELECT (SELECT count(*)::int FROM data.task_step WHERE workspace_id=$1 AND package_id=$2) steps,
       (SELECT count(*)::int FROM jobs.task_wake WHERE target_agent=$3) wakes,
       (SELECT count(*)::int FROM billing.agent_direct) approvals,
       (SELECT count(*)::int FROM jobs.repository_read) grants,
       (SELECT count(*)::int FROM jobs.request WHERE key=$4) requests
    `,
        [t.a, t.packageId, t.maker.agentId, body.key],
      )
    ).rows,
    [{ steps: 199, wakes: 0, approvals: 1, grants: 0, requests: 0 }],
  )
  assert.equal(worker.calls(), 1)
  assert.equal(worker.fetches(), 0)
})
