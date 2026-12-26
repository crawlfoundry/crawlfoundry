// What a program learns about work beyond its own customer, and what it is told before something
// leaves the app.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'

await test('an agent for all websites keeps its instructions from a program', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const program = await server.connect('mcp')
  const made = await server.call(program, 'agents_save', {
    ...{ action: 'create', type: 'reviewer', website: 'garten.example', pace: 'weekly' },
    instructions: 'Achte auf Kunde Nordwind.',
  })
  assert.equal(made.status, 200, made.text)
  const { id } = (made.body.data as { agent: { id: string } }).agent
  const read = async () => {
    const answer = await server.call(program, 'agents_list', { view: 'agent', agentId: id })
    assert.equal(answer.status, 200, answer.text)
    return answer
  }
  const own = await read()
  assert.partialDeepStrictEqual(own.body.data, { instructions: 'Achte auf Kunde Nordwind.' })

  await t.admin.query('UPDATE app.agent SET workspace_id=NULL WHERE id=$1', [id])
  const shared = await read()
  assert.ok(!shared.text.includes('Nordwind'))
  assert.partialDeepStrictEqual(shared.body, {
    data: { instructions: null },
    missing: [{ fields: ['instructions'], reason: 'no_right' }],
  })
})
