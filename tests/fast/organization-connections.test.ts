import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { agentConnections } from '@crawlfoundry/core'

await test('a repeated domain requires a website ID', () => {
  const domain = 'garten.example'
  const first = { domain, id: randomUUID() }
  const second = { domain, id: randomUUID() }
  const sites = [first, second]
  assert.equal(agentConnections.resolveSite(sites, 'GARTEN.example'), 'ambiguous')
  assert.equal(agentConnections.resolveSite(sites, second.id), second)
  assert.equal(agentConnections.resolveSite(sites, 'missing.example'), undefined)
})
