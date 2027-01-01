import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { z } from 'zod'
import { ProposalId, TaskAssigned, TaskReview } from '@crawlfoundry/contracts/agents'
import { addInstruction, revokeProposer } from '@crawlfoundry/core/tasks'
import { agents } from '@crawlfoundry/database'
import { freePort } from '../../tools/postgres.ts'
import { setup } from '../setup.ts'
import { agent, org } from './action-agent-fixture.ts'
import { externalAgentLab, launch } from './external-agent-fixture.ts'

await test('independent MCP runners share durable dispatch and approval fences', async (suite) => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { owner, org: team, a } = t.fixture
  const port = await freePort()
  const model = 'local/sample-v1'
  const token = randomUUID()
  let calls = 0
  let beforeReply: (() => Promise<void>) | undefined
  const inference = createServer((req, res) => {
    let body = ''
    req.on('data', (part: Buffer) => {
      body += part.toString()
    })
    req.on('end', () => {
      assert.equal(req.headers.authorization, 'Bearer ' + token)
      const input = z.object({ model: z.string() }).parse(JSON.parse(body))
      const summary = body.includes('Article B') ? 'Title B' : 'Title A'
      const content = JSON.stringify({ summary, instruction: { steps: [summary], pages: [] } })
      calls++
      const reply = () =>
        res.end(JSON.stringify({ model: input.model, choices: [{ message: { content } }] }))
      if (beforeReply) beforeReply().then(reply, () => res.destroy())
      else reply()
    })
  })
  inference.listen(port, '127.0.0.1')
  await once(inference, 'listening')
  stack.defer(() => {
    inference.closeAllConnections()
    inference.close()
  })
  const lost = Promise.withResolvers<void>()
  const reads: string[] = []
  const submissions: string[] = []
  const releases: string[] = []
  let outage = false
  let restart = false
  const lab = await externalAgentLab(t, stack, port, token, model, async (request, send) => {
    const operation = request.headers.get('mcp-name')
    if (operation === 'task_pull' || operation === 'task_propose' || operation === 'task_release') {
      const input = z
        .object({ params: z.object({ arguments: z.record(z.string(), z.unknown()) }) })
        .parse(await request.clone().json())
      const command = JSON.stringify(input.params.arguments)
      if (operation === 'task_pull') {
        reads.push(command)
        if (outage || reads.length === 1) return new Response(null, { status: 503 })
      } else if (operation === 'task_release') {
        releases.push(command)
        if (releases.length === 1) {
          const committed = await send()
          assert.match(await committed.text(), /"status":"released"/)
          return new Response(null, { status: 504 })
        }
      } else {
        submissions.push(command)
        if (restart) {
          restart = false
          const committed = await send()
          assert.match(await committed.text(), /"status":"ready"/)
          lost.resolve()
          return new Response(null, { status: 502 })
        }
      }
    }
    return send()
  })
  const runRows = async () =>
    (
      await t.admin.query<{
        task: string
        grant_id: string
        client: string
        agent: string
        model: string
        price: number
        entered: number
        proposal: string | null
        summary: string | null
        state: string
        brief: number
        approved: string | null
      }>(
        `SELECT r.package_id task,r.grant_id,r.grant_client client,r.agent_id agent,r.model,
       r.charged_cents price, r.state, p.id proposal, p.summary, p.brief_version brief,p.approved_by approved,
       (SELECT count(*)::int FROM jobs.agent_run_event e WHERE e.run_id=r.id AND e.kind='tool'
        AND e.detail->>'tool'='local.inference') entered
     FROM jobs.agent_run r LEFT JOIN data.change_proposal p
       ON p.workspace_id=r.workspace_id AND p.package_id=r.package_id AND p.run_id=r.id
       AND p.actor=r.actor AND p.brief_version=r.brief_version AND p.id=r.id
     WHERE r.workspace_id=$1 AND r.runner='external_mcp' ORDER BY r.created_at`,
        [a],
      )
    ).rows
  await lab.environment('own_computer', 0)
  const first = await lab.issue('computer-one')
  const second = await lab.issue('computer-two')
  const pc = lab.config(first, 'own_computer')
  await suite.test(
    'an occupied task survives an MCP restart and lost proposal and release receipts',
    async () => {
      const task = await lab.work('Article A')
      const started = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      beforeReply = () => {
        started.resolve()
        return resume.promise
      }
      restart = true
      const worker = launch(pc, 0, undefined, true)
      await Promise.race([started.promise, worker])
      assert.equal(calls, 1)
      assert.equal(reads.length, 2)
      assert.equal(reads[0], reads[1])
      beforeReply = undefined
      assert.equal(await launch(lab.config(second, 'own_computer')), 'empty')
      resume.resolve()
      await Promise.race([lost.promise, worker])
      await lab.restart()
      assert.equal(await worker, 'ready')
      assert.equal(submissions.length, 2)
      assert.equal(submissions[0], submissions[1])
      assert.equal(releases.length, 2)
      assert.equal(releases[0], releases[1])
      assert.equal(await launch(pc), 'empty')
      assert.equal(calls, 1)
      const rows = await runRows()
      assert.equal(rows.length, 1)
      assert.equal(rows[0]!.task, task)
      assert.equal(rows[0]!.grant_id, first.grantId)
      assert.equal(rows[0]!.summary, 'Title A')
    },
  )
  await lab.environment('own_server', 1)
  const left = await lab.issue('server-one')
  const right = await lab.issue('server-two')
  const server = lab.config(left, 'own_server')
  const other = lab.config(right, 'own_server')
  await suite.test('two concurrent tasks keep their grants and cannot swap approvals', async () => {
    const [aId, bId] = await lab.auditWork()
    assert.ok(aId && bId)
    const writer = agent('content_maker', 0, a)
    const writerModel = 'local/writer'
    assert.equal(
      (await org(t, owner, (tx) => agents.configureAgent(tx, team, writer))).status,
      'created',
    )
    const { current, assignment: request } = lab
    const assign = (id: string, data: object, user = owner) =>
      lab.api('/tasks/' + id + '/assignment', data, user)
    const lead = await request(aId, lab.lead.agentId, model, left.grantId, 'Article A')
    assert.equal((await assign(aId, lead, t.fixture.editor)).status, 403)
    assert.equal((await lab.api('/tasks/' + aId + '/assignment', lead, owner, t.fixture.b)).status, 404)
    assert.equal((await assign(aId, { ...lead, revision: lead.revision + 1 })).status, 409)
    assert.equal((await assign(aId, { ...lead, model: 'wrong' })).status, 409)
    assert.equal((await assign(aId, { ...lead, grantId: first.grantId })).status, 409)
    assert.equal((await assign(aId, { ...lead, environmentRevision: 1 })).status, 409)
    assert.equal((await assign(aId, { ...lead, agentRevision: 2 })).status, 409)
    assert.equal((await assign(aId, { ...lead, briefVersion: 99 })).status, 409)
    const accepted = await assign(aId, lead)
    assert.equal(accepted.status, 200)
    assert.equal(TaskAssigned.parse(await accepted.json()).status, 'assigned')
    assert.equal(TaskAssigned.parse(await (await assign(aId, lead)).json()).status, 'same')
    assert.equal((await assign(aId, { ...lead, text: 'Changed' })).status, 409)
    const maker = await request(bId, writer.agentId, writerModel, right.grantId, 'Article B')
    assert.equal((await assign(bId, maker)).status, 200)
    assert.equal((await current(bId)).worker?.agentId, writer.agentId)
    assert.equal((await current(aId)).worker?.model, model)
    assert.equal(await launch(other), 'empty')
    assert.equal(calls, 1)
    const assigned = { ...other, CF_AGENT_ID: writer.agentId, CF_AGENT_MODEL: writerModel }
    const both = Promise.withResolvers<void>()
    beforeReply = () => {
      if (calls === 3) both.resolve()
      return both.promise
    }
    assert.deepEqual(await Promise.all([launch(server), launch(assigned)]), ['ready', 'ready'])
    beforeReply = undefined
    assert.equal(calls, 3)
    const rows = await runRows()
    assert.equal(rows.length, 3)
    for (const row of rows) {
      const grant = [first, left, right].find((grant) => grant.grantId === row.grant_id)
      assert.ok(grant && row.proposal)
      assert.equal(row.client, grant.client)
      assert.equal(row.agent, row.task === bId ? writer.agentId : lab.lead.agentId)
      assert.equal(row.model, row.task === bId ? writerModel : model)
      assert.equal(row.price, 0)
      assert.equal(row.entered, 1)
      assert.equal(row.state, 'released')
      assert.equal(row.approved, null)
    }
    const aRun = rows.find((row) => row.task === aId)!
    const bRun = rows.find((row) => row.task === bId)!
    assert.equal(aRun.summary, 'Title A')
    assert.equal(bRun.summary, 'Title B')
    assert.equal(aRun.grant_id, left.grantId)
    assert.equal(bRun.grant_id, right.grantId)
    const review = async (id: string, row: typeof aRun) => {
      const params = {
        revision: (await current(id)).revision,
        proposalId: ProposalId.parse(row.proposal),
        briefVersion: row.brief,
      }
      const proof = await lab.api('/tasks/' + id + '/review', params)
      assert.equal(proof.status, 200)
      const { key, expiresAt } = TaskReview.parse(await proof.json())
      return { ...params, target: 'result' as const, key, expiresAt }
    }
    const approve = (id: string, input: object) => lab.api('/tasks/' + id + '/approve', input)
    const approval = await review(aId, aRun)
    assert.equal(
      (await approve(bId, { ...approval, proposalId: bRun.proposal, briefVersion: bRun.brief })).status,
      409,
    )
    assert.equal((await approve(aId, approval)).status, 200)
    const checked = await runRows()
    assert.equal(checked.find((r) => r.task === aId)?.approved, 'user:' + owner.subject)
    assert.equal(checked.find((r) => r.task === bId)?.approved, null)
    const toWithdraw = await review(bId, bRun)
    const { revision, briefVersion } = await current(bId)
    const withdraw = {
      key: randomUUID(),
      revision,
      briefVersion,
      environmentRevision: 2,
      agentId: null,
      model: null,
    }
    assert.equal((await assign(aId, withdraw)).status, 409)
    assert.equal(TaskAssigned.parse(await (await assign(bId, withdraw)).json()).status, 'withdrawn')
    assert.equal(TaskAssigned.parse(await (await assign(bId, withdraw)).json()).status, 'same')
    assert.equal((await approve(bId, toWithdraw)).status, 409)
    assert.equal((await current(bId)).proposal?.state, 'withdrawn')
    assert.equal(await launch(assigned), 'empty')
    assert.equal(await launch(server), 'empty')
    const again = await request(bId, writer.agentId, writerModel, right.grantId, 'Revise Article B')
    assert.equal((await assign(bId, again)).status, 200)
    beforeReply = async () => {
      const active = await current(bId)
      const response = await assign(bId, {
        ...withdraw,
        key: randomUUID(),
        revision: active.revision,
        briefVersion: active.briefVersion,
      })
      assert.equal(TaskAssigned.parse(await response.json()).status, 'withdrawn')
    }
    assert.equal(await launch(assigned, 1), 'unconfirmed')
    beforeReply = undefined
    const canceled = (await runRows()).filter((row) => row.task === bId).at(-1)
    assert.equal(canceled?.state, 'revoked')
    assert.equal(canceled.proposal, null)
    assert.equal(canceled.price, 0)
    assert.equal(await launch(assigned), 'empty')
    assert.equal(await launch(server), 'empty')
  })
  await suite.test(
    'a model change and a revoked key invalidate in-flight answers across runners',
    async () => {
      const task = await lab.work('Model switch')
      const next = 'local/sample-v2'
      beforeReply = async () => {
        const updated = await org(t, owner, (tx) =>
          agents.configureAgent(tx, team, {
            ...lab.lead,
            revision: 1,
            model: { policy: 'fixed', fixedModel: { provider: 'crawlfoundry', model: next } },
          }),
        )
        assert.equal(updated.status, 'changed')
      }
      assert.equal(await launch(server, 1), 'unconfirmed')
      const updated = { ...server, CF_AGENT_MODEL: next }
      const alternate = { ...other, CF_AGENT_MODEL: next }
      assert.equal(await launch(alternate), 'empty')
      await addInstruction(t.app, owner, a, task, { key: randomUUID(), text: 'Use the new model.' })
      assert.equal(await launch(other), 'empty')
      beforeReply = async () => {
        await revokeProposer(t.app, owner, a, left.grantId)
      }
      assert.equal(await launch(updated, 1), 'unconfirmed')
      const attempts = reads.length
      assert.equal(await launch(updated, 1, undefined, true), 'pickup_failed')
      assert.equal(reads.length, attempts + 1)
      assert.equal(await launch(alternate), 'empty')
      assert.equal(calls, 6)
      assert.deepEqual(
        (await runRows())
          .filter((row) => row.task === task)
          .map((row) => [row.state, row.proposal, row.price]),
        [
          ['failed', null, 0],
          ['revoked', null, 0],
        ],
      )
    },
  )
  await suite.test(
    'a persistent outage exits watch mode after three attempts with one request ID',
    async () => {
      outage = true
      const attempts = reads.length
      assert.equal(await launch(other, 1, undefined, true), 'pickup_failed')
      assert.equal(reads.length - attempts, 3)
      assert.equal(new Set(reads.slice(attempts)).size, 1)
      assert.equal(calls, 6)
    },
  )
})
