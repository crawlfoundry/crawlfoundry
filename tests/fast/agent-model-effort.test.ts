// How a text without tools is asked through OpenRouter.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ProviderResponse } from '@crawlfoundry/core/providers'
import { buildCatalog, type CatalogData } from '@crawlfoundry/core/agent-model-catalog-source'
import { openRouterChat } from '../../packages/core/src/providers/agent-models.ts'

const file = new URL('./agent-model-catalog-fixture.json', import.meta.url)
const sample = JSON.parse(readFileSync(file, 'utf8')) as CatalogData
const { catalog } = buildCatalog(sample, [], null, Date.UTC(2026, 11, 23), [
  'anthropic/claude-opus-5.5',
])!

await test('a short text is asked without thinking, and another way only after a refusal', async () => {
  const { model, price } = catalog.models[0]!
  const raised = structuredClone(catalog)
  raised.models[0]!.price.inputUsdPer1M = '900'
  for (const [status, list, posts] of [
    [404, catalog, 2],
    [400, catalog, 3],
    [404, raised, 1],
    [429, catalog, 1],
    [500, catalog, 1],
  ] as const) {
    const bodies: { reasoning?: unknown; provider: unknown }[] = []
    let permits = 0
    const client = openRouterChat(
      { price, apiKey: 'fixture', refresh: () => Promise.resolve(list) },
      (input) => {
        bodies.push(JSON.parse(input.body!) as (typeof bodies)[number])
        return bodies.length < Math.max(posts, 2)
          ? Promise.reject(new ProviderResponse(status))
          : Promise.resolve(JSON.stringify({ choices: [{ message: { content: '[]' } }] }))
      },
    )
    const result = await client.chat(
      { model, messages: [{ role: 'user', content: 'Hello' }], tools: [], maxOutputTokens: 10 },
      () => Promise.resolve(++permits === 1),
    )
    assert.equal(result.ok, posts > 1, String(status))
    assert.deepEqual(
      bodies.map((body) => body.reasoning),
      [{ effort: 'none' }, { effort: 'low' }, undefined].slice(0, posts),
    )
    for (const body of bodies) assert.deepEqual(body.provider, bodies[0]!.provider)
    assert.equal(permits, 1)
  }
  // Without the permit nothing leaves, not even the second request.
  const silent = openRouterChat({ price, apiKey: 'fixture' }, () => assert.fail('sent'))
  const held = await silent.chat({ model, messages: [], tools: [], maxOutputTokens: 10 }, () =>
    Promise.resolve(false),
  )
  assert.equal(held.ok, false)
})
