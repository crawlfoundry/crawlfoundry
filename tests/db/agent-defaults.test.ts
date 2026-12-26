// What a program may leave out, and what a refusal or a gap tells it to do next.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Missing } from '@crawlfoundry/contracts/agent/common'
import type { ZodType } from 'zod'
import { capabilities } from '@crawlfoundry/server/capabilities'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'

await test('country and language come from the website where a call names none', async (suite) => {
  await using t = await setup()
  const { a: site, b } = t.fixture
  await t.admin.query("UPDATE app.workspace SET market='AT',language='de' WHERE id=$1", [site])
  await using server = await agentServer(t)
  const mcp = await server.connect('mcp')
  const api = await server.connect('api')
  const phrases = ['rosen pflegen']
  const both = async (body: object) => [
    await server.call(mcp, 'research_metrics', { site, ...body }),
    await server.rest(api, 'POST', `/api/v1/sites/${site}/keyword-metrics/lookup`, body),
  ]

  await suite.test('nothing asks for them any more', () => {
    for (const { id, reach, input } of capabilities.capabilities)
      for (const schema of Object.values(input))
        for (const name of ['market', 'language'] as const)
          if (reach === 'site')
            assert.notEqual(
              (schema.shape as Record<string, ZodType>)[name]?.safeParse(undefined).success,
              false,
              `${id} ${name}`,
            )
  })
  await suite.test('the website fills them on both ways', async () => {
    for (const reply of await both({ phrases })) {
      assert.equal(reply.status, 200, reply.text)
      assert.deepEqual((reply.body.data as { unknown: string[] }).unknown, phrases)
    }
    for (const reply of await both({ phrases, market: 'nirgends' })) {
      assert.equal(reply.status, 400)
      assert.partialDeepStrictEqual(reply.body.fields, [{ path: 'market' }])
    }
  })
  await suite.test('an unknown website and one of somebody else are refused alike', async () => {
    const replies = []
    for (const name of [randomUUID(), b, 'fremd.example']) {
      const reply = await server.call(mcp, 'sites_overview', { site: name })
      assert.equal(reply.status, 404)
      assert.match(reply.text, /sites_list names the websites this connection reaches/)
      assert.ok(!reply.text.includes(name))
      const { requestId, ...body } = reply.body
      assert.ok(requestId)
      replies.push(body)
    }
    assert.deepEqual(replies[1], replies[0])
    assert.deepEqual(replies[2], replies[0])
    assert.deepEqual(replies[0]?.fields, [
      { path: 'site', issue: 'unknown', allowed: ['garten.example'] },
    ])
  })

  await suite.test('a source nobody connected names the next step', async () => {
    const ideas = await server.call(mcp, 'research_ideas', { site, view: 'ideas', search: 'rosen' })
    const search = await server.call(mcp, 'search_performance', { site })
    for (const reply of [ideas, search]) {
      assert.equal(reply.status, 200, reply.text)
      const [gap] = reply.body.missing as Missing[]
      assert.equal(gap?.reason, 'not_connected')
      assert.ok(gap.next)
    }
    // research_start finds no new phrases either without this source.
    assert.match(ideas.text, /only its operator.*View starts/)
    assert.doesNotMatch(ideas.text, /research_start/)
  })
})
