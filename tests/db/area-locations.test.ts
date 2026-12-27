import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AreaLocations } from '@crawlfoundry/contracts/documents'
import { searchAreaLocations } from '@crawlfoundry/core/local-businesses'
import { agentServer, without } from '../agent.ts'
import { setup } from '../setup.ts'

await test('location lookup uses the same scoped read for the app, REST and MCP', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, b, owner, other } = t.fixture
  const q = '40822 Mettmann'
  const expected = await searchAreaLocations(t.app, owner, a, q)
  assert.equal(expected.items[0]?.name, 'Mettmann')
  await assert.rejects(searchAreaLocations(t.app, other, a, q))
  const path = (site: string) => `/api/v1/sites/${site}/local/locations?q=${encodeURIComponent(q)}`
  const api = await server.connect('api')
  const rest = await server.rest(api, 'GET', path(a))
  assert.equal(rest.status, 200, rest.text)
  assert.deepEqual(AreaLocations.parse(rest.body.data), expected)
  assert.equal((await server.rest(api, 'GET', path(b))).status, 404)
  const mcp = await server.connect('mcp')
  const reply = await server.call(mcp, 'local_businesses', { site: a, view: 'locations', q })
  assert.equal(reply.status, 200, reply.text)
  assert.deepEqual(AreaLocations.parse(reply.body.data), expected)
  const denied = await server.connect('api', { rights: without('local', 'read') })
  assert.equal((await server.rest(denied, 'GET', path(a))).status, 403)
})
