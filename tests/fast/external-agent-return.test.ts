import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { PulledTask } from '@crawlfoundry/contracts/agents'
import { readerKeyPrefix } from '@crawlfoundry/contracts/settings'
import { infer, operations, settings } from '../../apps/external-agent/src/client.ts'

const task = PulledTask.parse({
  runId: randomUUID(),
  packageId: randomUUID(),
  generation: 1,
  leaseUntil: Date.now() + 60_000,
  brief: {
    goal: 'Title',
    rationale: null,
    affected: [],
    acceptance: [],
    userInstructions: [],
    knowledge: [],
    verify: { method: 'none' },
  },
})
const proposal = { summary: 'Title', instruction: { steps: ['Shorten it'], pages: [] } }

function local(environment: string) {
  const config = settings({
    CF_AGENT_CONSENT: 'self-hosted-inference-and-proposals',
    CF_AGENT_CLIENT: 'draft',
    CF_AGENT_KEY: readerKeyPrefix + randomBytes(32).toString('hex'),
    CF_AGENT_ENVIRONMENT: environment,
    CF_AGENT_WORKSPACE: randomUUID(),
    CF_AGENT_DOMAIN: 'garden.example',
    CF_AGENT_MCP: 'https://site.example/mcp',
    CF_AGENT_MODEL_URL: 'https://model.example/chat',
    CF_AGENT_MODEL: 'local/title',
  })
  assert.ok(config)
  return config
}

for (const [environment, command] of [
  ['own_computer', 'task_propose'],
  ['own_server', 'task_release'],
] as const) {
  await test(
    environment + ' repeats the same ' + command + ' after an incomplete success response',
    async (t) => {
      const config = local(environment)
      const workspaceId = config.target.workspaceId
      const client = operations(config, task)
      const submit = command === 'task_propose'
      const requests: string[] = []
      t.mock.method(globalThis, 'fetch', (_url: URL, init: RequestInit) => {
        const { body } = init
        assert.equal(new Headers(init.headers).get('mcp-name'), command)
        assert.ok(typeof body === 'string')
        requests.push(body)
        const { id } = JSON.parse(body) as { id: string }
        const structuredContent = submit
          ? { workspaceId, packageId: task.packageId, proposalId: task.runId, status: 'same' }
          : { workspaceId, runId: task.runId, status: 'same' }
        const reply = JSON.stringify({ jsonrpc: '2.0', id, result: { structuredContent } })
        return Promise.resolve(
          new Response(requests.length === 1 ? (submit ? reply.slice(0, -1) : null) : reply),
        )
      })
      const result = submit
        ? await client.propose(AbortSignal.timeout(5000), proposal)
        : await client.release('released')
      assert.equal(result.status, 'same')
      assert.equal(requests.length, 2)
      assert.equal(requests[0], requests[1])
    },
  )
}

await test('an interrupted dispatch or model and an explicit refusal are never retried', async (t) => {
  const config = local('own_server')
  const client = operations(config, task)
  const signal = AbortSignal.timeout(5000)
  const calls = t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response('{"error":')))
  await assert.rejects(client.report(signal, true))
  await assert.rejects(infer(config, task, signal))
  calls.mock.mockImplementation(() => Promise.resolve(new Response(null, { status: 403 })))
  await assert.rejects(client.propose(signal, proposal))
  assert.equal(calls.mock.callCount(), 3)
})
