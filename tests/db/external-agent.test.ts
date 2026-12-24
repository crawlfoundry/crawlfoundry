import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { digest } from '@crawlfoundry/core'
import {
  addInstruction,
  pullTask,
  reportProgress,
  releaseTask,
  revokeProposer,
} from '@crawlfoundry/core/tasks'
import { freePort } from '../../tools/postgres.ts'
import { setup } from '../setup.ts'
import { externalAgentLab, launch, launchResult } from './external-agent-fixture.ts'

// Separate process, real MCP transport, simulated local inference only.
await test('outbound agents on the owner’s computer and server', async (suite) => {
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { owner, a, b } = t.fixture
  const inferencePort = await freePort()
  const secret = randomUUID()
  const model = 'local/chat:8b'
  let reportedModel: string | undefined = model
  const calls: { authorization: string | undefined; text: string }[] = []
  const proposal = {
    summary: 'Shorten the title',
    instruction: { steps: ['Use Beete | Garten'], pages: [{ url: 'https://garten.example/beete' }] },
  }
  let content = JSON.stringify(proposal)
  let beforeReply: (() => Promise<void>) | undefined
  const inference = createServer((req, res) => {
    let text = ''
    req.on('data', (data: Buffer) => {
      text += data.toString()
    })
    req.on('end', () => {
      calls.push({ authorization: req.headers.authorization, text })
      if (!content) return
      const reply = () => {
        res.end(JSON.stringify({ model: reportedModel, choices: [{ message: { content } }] }))
      }
      if (beforeReply) beforeReply().then(reply, () => res.destroy())
      else reply()
    })
  })
  inference.listen(inferencePort, '127.0.0.1')
  await once(inference, 'listening')
  stack.defer(() => {
    inference.close()
  })
  let drop = ''
  let dropped = 0
  const lab = await externalAgentLab(t, stack, inferencePort, secret, model, async (request, send) => {
    // Count on arrival. The client can give up on an attempt before the answer exists.
    const lost = request.headers.get('mcp-name') === drop
    if (lost) dropped++
    const reply = await send()
    if (!lost) return reply
    assert.match(await reply.text(), /"status":"(ready|released|same)"/)
    return new Response(null, { status: 502 })
  })
  const { domain, issue, work, environment, config } = lab
  const old = await issue('old')
  await new Promise((resolve) => setTimeout(resolve, 5))
  await environment('own_computer', 0)
  const local = await issue('computer')
  const pc = config(local, 'own_computer')
  const id = await work()

  await suite.test(
    'no implicit consent, foreign workspace, stale grant or wrong execution target',
    async () => {
      assert.equal(await launch({ ...pc, CF_AGENT_CONSENT: '' }, 2), 'invalid_configuration')
      assert.equal(await launch({ ...pc, CF_AGENT_MODEL_FORMAT: 'unknown' }, 2), 'invalid_configuration')
      assert.equal(
        await launch({ ...pc, CF_AGENT_MODEL_URL: 'http://example.test/ai' }, 2),
        'invalid_configuration',
      )
      assert.equal(
        await launch({ ...pc, CF_AGENT_MODEL_URL: 'https://example.test/ai?token=bad' }, 2),
        'invalid_configuration',
      )
      assert.equal(
        await launch({ ...pc, CF_AGENT_MODEL_TOKEN: pc.CF_AGENT_KEY }, 2),
        'invalid_configuration',
      )
      assert.equal(await launch({ ...pc, CF_AGENT_WORKSPACE: b }, 1), 'pickup_failed')
      assert.equal(await launch({ ...pc, CF_AGENT_DOMAIN: 'foreign.example' }, 1), 'pickup_failed')
      assert.equal(await launch({ ...pc, CF_AGENT_ENVIRONMENT: 'own_server' }, 1), 'pickup_failed')
      assert.equal(await launch({ ...pc, CF_AGENT_MODEL: 'unassigned' }), 'empty')
      assert.equal(
        await launch({ ...pc, CF_AGENT_MODEL_URL: 'https://api.openai.com/v1/chat/completions' }, 2),
        'invalid_configuration',
      )
      assert.equal(
        await launch({ ...pc, CF_AGENT_MODEL_URL: pc.CF_AGENT_MCP + '/model' }, 2),
        'invalid_configuration',
      )
      assert.equal(await launch(config(old, 'own_computer'), 1), 'pickup_failed')
      assert.equal(calls.length, 0)
    },
  )

  await suite.test(
    'two computers make one model call, with no approval, costs or credential crossover',
    async () => {
      const results = await Promise.all([launch(pc), launch(pc)])
      assert.deepEqual(results.sort(), ['empty', 'ready'])
      assert.equal(calls.length, 1)
      const [call] = calls
      assert.ok(call)
      assert.equal(call.authorization, 'Bearer ' + secret)
      assert.equal((JSON.parse(call.text) as { model: string }).model, model)
      assert.equal(Object.hasOwn(JSON.parse(call.text) as object, 'response_format'), false)
      assert.match(call.text, /Shorten the category title/)
      for (const privateValue of [local.token, secret, a, owner.subject, id])
        assert.ok(!call.text.includes(privateValue))
      const saved = await t.admin.query(
        `SELECT r.state,r.environment,r.runner,r.charged_cents,r.model,p.state AS proposal,
         p.instruction,p.approved_by FROM jobs.agent_run r JOIN data.change_proposal p ON p.run_id=r.id
       WHERE r.package_id=$1`,
        [id],
      )
      assert.deepEqual(saved.rows, [
        {
          state: 'released',
          environment: 'own_computer',
          runner: 'external_mcp',
          charged_cents: 0,
          model,
          proposal: 'ready',
          instruction: proposal.instruction,
          approved_by: null,
        },
      ])
      assert.equal(await launch(pc), 'empty')
    },
  )

  await environment('own_server', 1)
  const server = await issue('server')
  const host = config(server, 'own_server')
  await suite.test('a missing or different echoed model cannot submit a proposal', async () => {
    for (const other of [undefined, 'local/other']) {
      const taskId = await work()
      reportedModel = other
      assert.equal(await launch(host, 1), 'failed')
      assert.equal(
        (
          await t.admin.query(
            'SELECT FROM data.change_proposal WHERE workspace_id=$1 AND package_id=$2',
            [a, taskId],
          )
        ).rowCount,
        0,
      )
    }
    reportedModel = model
  })
  await suite.test(
    'a timed-out or malformed answer needs a fresh instruction to run again',
    async () => {
      const taskId = await work()
      content = ''
      assert.equal(await launch({ ...host, CF_AGENT_TIMEOUT_MS: '1000' }, 1), 'stopped')
      assert.equal(await launch(host), 'empty')
      await addInstruction(t.app, owner, a, taskId, { key: randomUUID(), text: 'Try a shorter edit.' })
      content = JSON.stringify({ ...proposal, approve: true })
      assert.equal(await launch({ ...host, CF_AGENT_MODEL_FORMAT: 'json_schema' }, 1), 'failed')
      const request = JSON.parse(calls.at(-1)!.text) as {
        response_format: {
          type: string
          json_schema: { schema: { required: string[]; additionalProperties: boolean } }
        }
      }
      assert.equal(request.response_format.type, 'json_schema')
      assert.deepEqual(request.response_format.json_schema.schema.required, ['summary', 'instruction'])
      assert.equal(request.response_format.json_schema.schema.additionalProperties, false)
      await addInstruction(t.app, owner, a, taskId, { key: randomUUID(), text: 'Use only our domain.' })
      content = JSON.stringify({
        ...proposal,
        instruction: { steps: ['Edit'], pages: [{ url: 'https://foreign.example' }] },
      })
      assert.equal(await launch(host, 1), 'failed')
      await addInstruction(t.app, owner, a, taskId, { key: randomUUID(), text: 'Keep the brand.' })
      content = JSON.stringify(proposal)
      await promisify(execFile)(process.execPath, ['tools/package-external-agent.mjs'], {
        windowsHide: true,
      })
      assert.equal(await launch(host, 0, 'apps/external-agent/dist/main.mjs'), 'ready')
      const runs = await t.admin.query(
        'SELECT state,environment FROM jobs.agent_run WHERE package_id=$1 ORDER BY created_at',
        [taskId],
      )
      assert.deepEqual(
        runs.rows,
        ['failed', 'failed', 'failed', 'released'].map((state) => ({
          state,
          environment: 'own_server',
        })),
      )
    },
  )

  await suite.test('lost receipts never fail a committed proposal or repeat inference', async () => {
    const tasks = await lab.auditWork()
    for (const command of ['task_propose', 'task_release']) {
      const id = tasks.shift()
      assert.ok(id)
      const data = await lab.assignment(id, host.CF_AGENT_ID, model, server.grantId, 'Review the title.')
      assert.equal((await lab.api('/tasks/' + id + '/assignment', data)).status, 200)
      const before = calls.length
      drop = command
      dropped = 0
      const result = await launchResult(host, 1)
      drop = ''
      assert.equal(dropped, 3)
      assert.equal(result.status, command === 'task_propose' ? 'unconfirmed' : 'ready')
      assert.equal(result.released, command !== 'task_release')
      assert.equal(await launch(host), 'empty')
      assert.equal(calls.length, before + 1)
      const task = await lab.current(id)
      assert.deepEqual(
        task.runs.map((r) => r.state),
        ['released'],
      )
      assert.equal(task.proposal?.state, 'ready')
    }
  })

  await suite.test(
    'revocation during inference prevents submission and releases the claim',
    async () => {
      const taskId = await work()
      beforeReply = async () => {
        await revokeProposer(t.app, owner, a, server.grantId)
      }
      assert.equal(await launch(host, 1), 'unconfirmed')
      const runs = await t.admin.query(
        `SELECT r.state,p.id FROM jobs.agent_run r LEFT JOIN data.change_proposal p ON p.run_id=r.id
       WHERE r.package_id=$1`,
        [taskId],
      )
      assert.deepEqual(runs.rows, [{ state: 'revoked', id: null }])
    },
  )

  await suite.test(
    'replayed pickup never hands out inference twice and ordinary readers cannot pick up',
    async () => {
      await work()
      const other = await issue('second-server')
      const actor = {
        kind: 'mcp' as const,
        client: other.client,
        resource: other.resource,
        digest: digest(other.token),
      }
      const args = {
        workspaceId: a,
        domain,
        environment: 'own_server' as const,
        model,
        requestId: randomUUID(),
      }
      await assert.rejects(pullTask(t.app, t.fixture.grant.identity, a, args), { code: 'forbidden' })
      const { task: picked } = await pullTask(t.app, actor, a, args)
      assert.ok(picked)
      const replay = await pullTask(t.app, actor, a, args)
      assert.deepEqual([replay.status, replay.task], ['same', null])
      await assert.rejects(pullTask(t.app, actor, a, { ...args, model: 'other' }), { code: 'conflict' })
      const { runId, generation } = picked
      await environment('own_computer', 2)
      await environment('own_server', 3)
      await assert.rejects(reportProgress(t.app, actor, a, { runId, generation, kind: 'note' }), {
        code: 'conflict',
      })
      await releaseTask(t.app, actor, a, { runId, generation, outcome: 'failed' })
      await assert.rejects(pullTask(t.app, actor, a, { ...args, requestId: randomUUID() }), {
        code: 'forbidden',
      })
    },
  )
})
