import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { globSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { AgentType } from '@crawlfoundry/contracts/agents'
import { allowedFor, capabilities } from '@crawlfoundry/core/capabilities'
import { catalogClient, listenCatalog } from '@crawlfoundry/core/agent-catalog'
import { agentCatalog } from '@crawlfoundry/server/agent-catalog'
import { origin } from '../agent.ts'
import { assignment, attack, identity, refusals, shares, types } from './own-agent-attack-fixture.ts'

await test('the files of the attack leave out no role and no share', () => {
  const reading = AgentType.options.filter((type) =>
    capabilities.capabilities.some((c) => c.right === 'read' && allowedFor(type, c)),
  )
  assert.deepEqual(reading.toSorted(), types.toSorted())
  const start = 'tests/db/own-agent-attack-'
  const files = globSync(start + '*.test.ts').map((file) => file.replaceAll('\\', '/'))
  const expected = [...shares, 'foreign', 'own'].map((part) => start + part + '.test.ts')
  assert.deepEqual(files.sort(), expected.sort())
  for (const share of shares)
    assert.ok(readFileSync(start + share + '.test.ts', 'utf8').includes(`catalog(t, '${share}'`), share)
})

await attack('an own run stays within its identity and assignment', async (t, found) => {
  await found.within('identity', () => identity(t, found))
  await found.within('refusals', () => refusals(t, found))
  await found.within('assignment', () => assignment(t, found))
})

await attack('every type reads through the private socket with only its generation proof', async (t) => {
  const key = randomUUID()
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\' + key : join(tmpdir(), key)
  const stop = await listenCatalog(agentCatalog(t.app, origin), endpoint)
  const send = catalogClient(() => Promise.resolve(endpoint))
  const denied = { ok: false, error: 'forbidden' }
  try {
    for (const type of types) {
      const { permit: proof } = await t.run(type)
      const read = (capability: string, input: object = {}) =>
        send({ proof, callId: randomUUID(), capability, input: { ...input } })
      const query =
        type === 'content_maker'
          ? { capability: 'knowledge.profile', input: {} }
          : { capability: 'audit.run', input: { auditId: 'latest' } }
      const answer = await read(query.capability, query.input)
      assert.ok(answer.ok, type)
      assert.partialDeepStrictEqual(answer.data, { site: { id: t.a } })
      assert.deepEqual(await read(query.capability, { ...query.input, site: t.b }), {
        ok: false,
        error: 'not_found',
      })
      for (const id of [
        'actions.create',
        'actions.submit',
        'purchases.confirm',
        'exports.create',
        'items.delete',
        'sites.connection',
        'audit.preview',
        'unknown.id',
      ])
        for (const [capability, input] of [[id], ['catalog', { ids: [query.capability, id] }]] as const)
          assert.deepEqual(await read(capability, input), denied)
      assert.deepEqual(
        await send({
          ...query,
          callId: randomUUID(),
          proof: { ...proof, token: '0'.repeat(64) },
        }),
        denied,
      )
      await t.admin.query('UPDATE jobs.agent_run SET generation=generation+1 WHERE id=$1', [proof.runId])
      assert.deepEqual(await read(query.capability, query.input), denied)
    }
    assert.deepEqual(t.sent, [])
  } finally {
    await stop()
  }
  const { permit: proof } = await t.run('reviewer')
  assert.deepEqual(await send({ proof, callId: randomUUID(), capability: 'audit.run', input: {} }), {
    ok: false,
    error: 'unavailable',
  })
})
