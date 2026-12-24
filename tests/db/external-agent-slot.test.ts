import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { freePort } from '../../tools/postgres.ts'
import { setup } from '../setup.ts'
import { externalAgentLab, launch } from './external-agent-fixture.ts'

await test('a shared local slot blocks pickup across keys and is freed by a runner crash', async () => {
  if (!['linux', 'win32'].includes(process.platform)) return
  await using t = await setup()
  await using stack = new AsyncDisposableStack()
  const port = await freePort()
  const model = 'local/writer'
  const started = Promise.withResolvers<void>()
  let calls = 0
  const inference = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      if (++calls === 1) return started.resolve()
      const content = JSON.stringify({ summary: 'Title', instruction: { steps: ['Edit'], pages: [] } })
      res.end(JSON.stringify({ model, choices: [{ message: { content } }] }))
    })
  })
  inference.listen(port, '127.0.0.1')
  await once(inference, 'listening')
  stack.defer(() => {
    inference.closeAllConnections()
    inference.close()
  })
  let pulls = 0
  const lab = await externalAgentLab(t, stack, port, randomUUID(), model, (req, send) => {
    if (req.headers.get('mcp-name') === 'task_pull') pulls++
    return send()
  })
  await lab.environment('own_computer', 0)
  const slot = 'office-' + randomUUID().slice(0, 8)
  const client = async (label: string) => ({
    ...lab.config(await lab.issue(label), 'own_computer'),
    CF_AGENT_LOCAL_SLOT: slot,
  })
  const first = await client('one')
  const next = await client('two')
  const third = await client('three')
  for (const value of ['', '../slot', 'x'.repeat(33)]) {
    assert.equal(await launch({ ...next, CF_AGENT_LOCAL_SLOT: value }, 2), 'invalid_configuration')
  }
  assert.equal(await launch({ ...next, CF_AGENT_MODEL_TOKEN: slot }, 2), 'invalid_configuration')
  assert.equal(pulls, 0)
  await lab.work('First title')
  await lab.work('Second title')
  await lab.work('Third title')
  const holder = spawn(process.execPath, ['apps/external-agent/src/main.ts'], {
    env: { SystemRoot: process.env.SystemRoot, ...first },
    stdio: 'ignore',
    windowsHide: true,
    timeout: 20_000,
  })
  const closed = once(holder, 'close')
  try {
    await Promise.race([started.promise, closed])
    assert.equal(calls, 1)
    assert.deepEqual(await Promise.all([launch(next, 1), launch(third, 1)]), ['slot_busy', 'slot_busy'])
    assert.deepEqual([pulls, calls], [1, 1])
    assert.equal(await launch({ ...third, CF_AGENT_LOCAL_SLOT: slot + '-b' }), 'ready')
  } finally {
    holder.kill('SIGKILL')
    await closed
  }
  assert.equal(await launch(next), 'ready')
  assert.equal(await launch(third), 'empty')
  assert.deepEqual([pulls, calls], [4, 3])
})
