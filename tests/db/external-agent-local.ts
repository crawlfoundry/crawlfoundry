// Explicit opt-in rehearsal. Never include a real inference endpoint in the automated suites.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { Instruction, ModelName, TaskAssigned } from '@crawlfoundry/contracts/agents'
import { digest } from '@crawlfoundry/core'
import { setup } from '../setup.ts'
import { externalAgentLab, launch } from './external-agent-fixture.ts'

await test('local model drafts a scoped proposal on computer and server', async (suite) => {
  assert.equal(process.env.CF_TEST_AGENT_LAB, 'unmetered-loopback')
  const port = Number(process.env.CF_TEST_AGENT_PORT)
  assert.ok(Number.isInteger(port) && port > 1023 && port <= 65535)
  const model = ModelName.parse(process.env.CF_TEST_AGENT_MODEL)
  const secret = process.env.CF_TEST_AGENT_TOKEN
  assert.ok(secret && secret.length >= 8)
  delete process.env.CF_TEST_AGENT_TOKEN
  await promisify(execFile)(process.execPath, ['tools/package-external-agent.mjs'], {
    windowsHide: true,
  })
  const dist = 'apps/external-agent/dist/'
  const image = await readFile(dist + 'Dockerfile', 'utf8')
  assert.match(image, /^FROM node:24\S+@sha256:[a-f0-9]{64}$/m)
  assert.match(image, /^USER 1000:1000$/m)
  assert.match(image, /^ENTRYPOINT \["node", "--permission", "main.mjs"\]$/m)
  assert.match(image, /^CMD \["--watch"\]$/m)
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const { b } = t.fixture
  const lab = await externalAgentLab(t, stack, port, secret, model)
  const tasks = await lab.auditWork()
  const brief =
    'Improve the title "Watering Tips" by including the plant name Basil. Put the final title in a single step and leave pages empty.'
  for (const kind of ['own_computer', 'own_server'] as const) {
    const watch = kind === 'own_server'
    await lab.environment(kind, watch ? 1 : 0)
    const key = await lab.issue(watch ? 'lab-server' : 'lab-computer')
    const entry = watch ? dist + 'main.mjs' : 'apps/external-agent/src/main.ts'
    const client = {
      ...lab.config(key, kind),
      CF_AGENT_TIMEOUT_MS: '120000',
      CF_AGENT_MODEL_FORMAT: 'json_schema',
    }
    const id = tasks.shift()
    assert.ok(id)
    const assignment = await lab.assignment(id, client.CF_AGENT_ID, model, key.grantId, brief)
    const path = '/tasks/' + id + '/assignment'
    assert.equal((await lab.api(path, { ...assignment, model: 'not-selected' })).status, 409)
    assert.equal(TaskAssigned.parse(await (await lab.api(path, assignment)).json()).status, 'assigned')
    await lab.restart()
    assert.equal(TaskAssigned.parse(await (await lab.api(path, assignment)).json()).status, 'same')
    assert.equal((await lab.current(id)).worker?.model, model)
    assert.equal(await launch({ ...client, CF_AGENT_MODEL: 'not-selected' }, 0, entry), 'empty')
    assert.equal(await launch({ ...client, CF_AGENT_WORKSPACE: b }, 1, entry), 'pickup_failed')
    assert.equal(
      await launch({ ...client, CF_AGENT_ENVIRONMENT: watch ? 'own_computer' : 'own_server' }, 1, entry),
      'pickup_failed',
    )
    assert.equal(await launch(client, 0, entry, watch), 'ready')
    assert.equal(await launch(client, 0, entry), 'empty')
    assert.equal((await lab.api('/proposers/revoke', { grantId: key.grantId })).status, 200)
    assert.equal(await launch(client, 1, entry), 'pickup_failed')
    const { rows } = await t.admin.query<{
      run: string
      environment: string
      model: string
      runner: string
      cost: number
      proposal: string
      approved: string | null
      instruction: unknown
    }>(
      `SELECT r.state AS run,r.environment,r.model,r.runner,r.charged_cents AS cost,
        p.state AS proposal,p.approved_by AS approved,p.instruction
       FROM jobs.agent_run r LEFT JOIN data.change_proposal p ON p.run_id=r.id
       WHERE r.package_id=$1`,
      [id],
    )
    assert.equal(rows.length, 1)
    const { instruction, ...state } = rows[0]!
    assert.deepEqual(state, {
      run: 'released',
      environment: kind,
      model,
      runner: 'external_mcp',
      cost: 0,
      proposal: 'ready',
      approved: null,
    })
    const { steps, pages } = Instruction.parse(instruction)
    assert.ok(steps.some((step) => /basil/i.test(step) && /water/i.test(step)))
    assert.equal(pages.length, 0)
    suite.diagnostic(
      JSON.stringify({
        ...state,
        steps: steps.length,
        proposalHash: digest(JSON.stringify(instruction)),
      }),
    )
  }
})
