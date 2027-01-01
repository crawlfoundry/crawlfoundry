import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { TaskAssigned, TaskReview } from '@crawlfoundry/contracts/agents'
import { digest } from '@crawlfoundry/core'
import { agentRows } from '@crawlfoundry/core/agents'
import { claimTask, TaskBoard } from '@crawlfoundry/core/tasks'
import { agents } from '@crawlfoundry/database'
import { freePort } from '../../tools/postgres.ts'
import { setup } from '../setup.ts'
import { admission, agent, org } from './action-agent-fixture.ts'
import { externalAgentLab, launch } from './external-agent-fixture.ts'
import { isolatedAgent } from './sandbox-access-fixture.ts'

for (const host of ['own_computer', 'own_server'] as const) {
  await test(
    host + ' respects platform questions and a manager can reroute an outdated local result',
    async () => {
      await using t = await setup()
      await using stack = new AsyncDisposableStack()
      const { owner, editor, org: team, a, b } = t.fixture
      const worker = await isolatedAgent(t, (error) => assert.fail(error))
      stack.defer(() => worker.close())
      const permissions = await t.admin.query(`
        SELECT r.rolname,p.proname FROM pg_proc p CROSS JOIN pg_roles r
        WHERE r.rolname IN ('cf_app','cf_auth','cf_worker','cf_agent')
          AND p.proname IN ('agent_overview','task_progress','external_assignment','proposer_binding')
          AND has_function_privilege(r.oid,p.oid,'EXECUTE') ORDER BY r.rolname,p.proname`)
      assert.deepEqual(permissions.rows, [
        { rolname: 'cf_app', proname: 'agent_overview' },
        { rolname: 'cf_app', proname: 'external_assignment' },
      ])
      const model = 'local/lead'
      const writerModel = 'local/writer'
      const port = await freePort()
      const calls: string[] = []
      const inference = createServer((request, response) => {
        let text = ''
        request.on('data', (data: Buffer) => {
          text += data.toString()
        })
        request.on('end', () => {
          calls.push(text)
          const content = JSON.stringify({
            summary: 'Title ' + calls.length,
            instruction: { steps: ['Edit'], pages: [] },
          })
          response.end(
            JSON.stringify({
              model: calls.length === 1 ? model : writerModel,
              choices: [{ message: { content } }],
            }),
          )
        })
      })
      inference.listen(port, '127.0.0.1')
      await once(inference, 'listening')
      stack.defer(() => {
        inference.close()
      })
      const lab = await externalAgentLab(t, stack, port, randomUUID(), model)
      const maker = agent('content_maker', 0, a)
      await org(t, owner, (tx) => agents.configureAgent(tx, team, maker))
      const id = await lab.work()
      const path = '/tasks/' + id
      const run = admission(lab.lead, a, 0, { packageId: id, model, priceVersion: null })
      await worker.process(async (tx) => {
        assert.equal(await agents.admitRun(tx, run), 'admitted')
        const generation = await agents.claimRun(tx, run.runId, Date.now())
        assert.ok(generation)
        const lease = { runId: run.runId, generation }
        await agents.writeStep(
          tx,
          lease,
          id,
          { kind: 'waitingForUser', summary: 'Which brand?' },
          Date.now(),
        )
        for (let i = 0; i < 21; i++)
          await agents.writeStep(tx, lease, id, { kind: 'checked', summary: 'Check ' + i }, Date.now())
        await agents.settleRun(tx, lease, { state: 'completed', chargedCents: 0 }, Date.now())
      })
      const rows = async () =>
        agentRows(await org(t, owner, (tx) => agents.overview(tx, team)), Date.now(), 'selfhost').agents
      assert.ok((await rows()).every((row) => row.nextStartAt))
      await lab.environment(host, 0)
      const grant = await lab.issue('first-host')
      const second = await lab.issue('second-host')
      const original = lab.config(grant, host)
      const other = lab.config(second, host)
      const writer = { ...other, CF_AGENT_ID: maker.agentId, CF_AGENT_MODEL: writerModel }
      const manual = () =>
        claimTask(
          t.app,
          {
            kind: 'mcp',
            client: grant.client,
            resource: grant.resource,
            digest: digest(grant.token),
          },
          a,
          { packageId: id, requestId: randomUUID(), model, provider: 'crawlfoundry' },
        )
      const assign = (body: object, user = owner, site = a) =>
        lab.api(path + '/assignment', body, user, site)
      const request = () => lab.assignment(id, maker.agentId, writerModel, second.grantId)
      const instruct = (text: string) => lab.api(path + '/instructions', { key: randomUUID(), text })
      assert.equal(await launch(original), 'empty')
      await assert.rejects(manual(), { code: 'conflict' })
      assert.equal((await assign(await request())).status, 409)
      assert.equal(calls.length, 0)
      assert.equal((await instruct('Keep Garten.')).status, 200)
      assert.deepEqual((await Promise.all([launch(original), launch(other)])).sort(), ['empty', 'ready'])
      assert.equal(calls.length, 1)
      assert.match(calls[0]!, /Keep Garten/)
      const review = async () => {
        const { revision, briefVersion, proposal } = await lab.current(id)
        assert.ok(proposal && proposal.state === 'ready')
        const input = { revision, briefVersion, proposalId: proposal.proposalId }
        const proof = await lab.api(path + '/review', input)
        assert.equal(proof.status, 200)
        const { key, expiresAt } = TaskReview.parse(await proof.json())
        return { ...input, target: 'result', key, expiresAt }
      }
      const stale = await review()
      const prior = await request()
      assert.equal((await assign(prior)).status, 409)
      assert.equal((await instruct('Mention Berlin too.')).status, 200)
      assert.equal((await lab.api(path + '/approve', stale)).status, 409)
      assert.equal(await launch(original), 'empty')
      await assert.rejects(manual(), { code: 'conflict' })
      assert.equal(calls.length, 1)
      const route = await request()
      assert.equal((await assign(prior)).status, 409)
      assert.equal((await assign(route, editor)).status, 403)
      assert.equal((await assign(route, owner, b)).status, 404)
      assert.equal((await assign({ ...route, grantId: randomUUID() })).status, 409)
      assert.equal((await lab.current(id)).proposal?.state, 'ready')
      assert.equal(TaskAssigned.parse(await (await assign(route)).json()).status, 'assigned')
      assert.equal(TaskAssigned.parse(await (await assign(route)).json()).status, 'same')
      assert.equal((await lab.current(id)).proposal?.state, 'withdrawn')
      assert.deepEqual(
        (await rows()).map((row) => row.nextStartAt),
        [null, null],
      )
      const board = TaskBoard.parse(await (await lab.api('/tasks')).json())
      assert.equal(board.tasks[0]?.plannedAt, undefined)
      assert.equal(board.tasks[0]?.lane, 'review')
      assert.equal((await lab.current(id)).lane, 'review')
      assert.equal(
        await launch({ ...writer, CF_AGENT_KEY: grant.token, CF_AGENT_CLIENT: grant.client }),
        'empty',
      )
      assert.equal(await launch(writer), 'ready')
      assert.equal(calls.length, 2)
      assert.match(calls[1]!, /Mention Berlin too/)
      assert.equal((await lab.api(path + '/approve', stale)).status, 409)
      const current = await review()
      assert.equal((await lab.api(path + '/approve', current)).status, 200)
      assert.equal((await assign(await request())).status, 409)
      assert.equal(await launch(writer), 'empty')
      assert.equal(calls.length, 2)
    },
  )
}
