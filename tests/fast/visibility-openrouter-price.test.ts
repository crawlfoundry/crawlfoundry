import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Prompt } from '@crawlfoundry/contracts/documents'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'
import { openRouterMaximumUsd } from '../../packages/core/src/providers/visibility-models.ts'
import {
  askOpenRouterVisibility,
  type OpenRouterVisibilityConfig,
} from '../../packages/core/src/providers/visibility-openrouter.ts'
import { createVisibilityRegistry } from '../../packages/core/src/providers/visibility-providers.ts'

const prompt = Prompt.parse({
  kind: 'prompt',
  text: 'Welche Blumen verkauft die Gärtnerei?',
  market: 'DE',
  language: 'de',
  brand: 'Blumen',
  tracked: true,
})
const config = { apiKey: 'fixture-only-123456', model: 'openai/gpt-5.2' }
const answer = {
  id: 'gen-local-123',
  model: config.model,
  provider: 'OpenAI',
  choices: [{ finish_reason: 'stop', message: { content: 'Blumen und Rosen' } }],
  usage: { is_byok: false, prompt_tokens: 80, completion_tokens: 60 },
}
const generation = {
  id: answer.id,
  model: answer.model,
  provider_name: 'OpenAI',
  finish_reason: 'stop',
  cancelled: false,
  is_byok: false,
  num_search_results: 5,
  web_search_engine: 'exa',
  total_cost: 0.00798,
}
const hash = createHash('sha256').update(answer.id).digest('hex')

async function query(
  reply: unknown,
  metadata: unknown = { data: generation },
  overrides: Partial<OpenRouterVisibilityConfig> = {},
  grants: boolean[] = [true, true],
) {
  const calls: ProviderRequest[] = []
  const result = await askOpenRouterVisibility(
    { ...config, ...overrides },
    prompt,
    randomUUID(),
    () => Promise.resolve(grants.shift() ?? false),
    (request) => {
      calls.push(request)
      const fixture = request.method === 'POST' ? reply : metadata
      if (fixture instanceof Error) throw fixture
      return Promise.resolve(typeof fixture === 'string' ? fixture : JSON.stringify(fixture))
    },
  )
  return { calls, result }
}

await test('only reviewed OpenRouter models receive a live offer including the entire context', async () => {
  for (const [model, web, plain] of [
    ['openai/gpt-5.2', '0.735672', '0.701792'],
    ['openai/gpt-5-mini', '0.111096', '0.100256'],
    ['openai/gpt-4o-mini', '0.0274288', '0.0192768'],
  ] as const) {
    assert.equal(openRouterMaximumUsd(model, 2048, true), web)
    assert.equal(openRouterMaximumUsd(model, 128, false), plain)
    const registry = createVisibilityRegistry({ openrouter: { ...config, model } })
    const offer = registry.offersForScope().find((item) => item.provider === 'openrouter')
    assert.equal(offer?.maximumUsd, web)
    assert.ok(Number(offer?.estimatedUsd) <= Number(web))
  }
  for (const model of [
    'openrouter/auto',
    'openai/gpt-5.2:online',
    'anthropic/claude-sonnet-5.5',
    'openai/gpt-5.4',
  ]) {
    assert.equal(openRouterMaximumUsd(model, 2048, true), null)
    const registry = createVisibilityRegistry({ openrouter: { ...config, model } })
    assert.equal(
      registry.offersForScope().some((item) => item.provider === 'openrouter'),
      false,
    )
    const { calls, result } = await query(answer, null, { model })
    assert.equal(result.kind, 'failed')
    assert.equal(result.confirmedUnbilled, true)
    assert.deepEqual(calls, [])
  }
  for (const maxOutputTokens of [0, 127, 2049, 512.5, Number.NaN]) {
    assert.equal(openRouterMaximumUsd(config.model, maxOutputTokens, true), null)
    assert.deepEqual((await query(answer, null, { maxOutputTokens })).calls, [])
  }
})

await test('a missing chat cost can only be resolved by a matching authorized generation GET', async () => {
  const { calls, result } = await query(answer)
  assert.equal(result.kind, 'completed')
  assert.equal(result.actualUsd, '0.00798')
  assert.deepEqual(result.receipt.supplier, { provider: 'openrouter', hash, usd: '0.00798' })
  assert.deepEqual(
    calls.map((request) => request.method),
    ['POST', 'GET'],
  )
  assert.equal(calls[1]?.url, 'https://openrouter.ai/api/v1/generation?id=gen-local-123')
  assert.equal(calls[1]?.headers?.authorization, 'Bearer ' + config.apiKey)
  assert.equal(calls[1]?.body, undefined)
  for (const privateValue of [answer.id, prompt.text, config.apiKey])
    assert.equal(JSON.stringify(result.receipt).includes(privateValue), false)

  const revoked = await query(answer, { data: generation }, {}, [true, false])
  assert.equal(revoked.result.kind, 'failed')
  assert.equal(revoked.result.confirmedUnbilled, false)
  assert.deepEqual(revoked.result.receipt?.supplier, { provider: 'openrouter', hash, usd: null })
  assert.deepEqual(
    revoked.calls.map((request) => request.method),
    ['POST'],
  )
})

await test('a BYOK status lookup cannot overwrite a conflicting charge, even below one cent', async () => {
  const reply = { ...answer, model: 'openai/gpt-5.2-20251211', usage: { cost: 0.00798 } }
  const matching = await query(reply)
  assert.equal(matching.result.kind, 'completed')
  assert.equal(matching.result.actualUsd, '0.00798')
  const raw = JSON.stringify({ data: generation }).replace('0.00798', '0.007980000000000001')
  const { calls, result } = await query(reply, raw)
  assert.equal(result.kind, 'failed')
  assert.equal(result.confirmedUnbilled, false)
  assert.deepEqual(result.receipt?.supplier, { provider: 'openrouter', hash, usd: '0.00798' })
  assert.deepEqual(
    calls.map((request) => request.method),
    ['POST', 'GET'],
  )
})

await test('ambiguous generation metadata keeps the reservation open without a second purchase', async () => {
  for (const metadata of [
    ...[
      { id: 'gen-different' },
      { provider_name: 'Azure' },
      { finish_reason: 'error' },
      { model: 'openai/gpt-5-mini' },
      { cancelled: true },
      { is_byok: true },
      { total_cost: -1 },
      { total_cost: undefined },
      { web_search_engine: 'native' },
      { num_search_results: 6 },
      { service_tier: 'priority' },
      { native_tokens_completion: 2049 },
    ].map((fields) => ({ data: { ...generation, ...fields } })),
    JSON.stringify({ data: generation }).replace('"total_cost":', '"total_cost":1,"total_cost":'),
    new Error('timeout'),
  ]) {
    const { result, calls } = await query(answer, metadata)
    assert.equal(result.kind, 'failed')
    assert.equal(result.confirmedUnbilled, false)
    assert.deepEqual(result.receipt?.supplier, { provider: 'openrouter', hash, usd: null })
    assert.deepEqual(
      calls.map((request) => request.method),
      ['POST', 'GET'],
    )
  }
})

await test('endpoint, model, tools, termination, provider and exact USD ceiling are enforced', async () => {
  for (const origin of [
    'https://other.invalid',
    'https://openrouter.ai@other.invalid',
    'http://openrouter.ai',
    'https://openrouter.ai/redirect?url=',
  ])
    assert.deepEqual((await query(answer, null, { origin })).calls, [])

  const billed = { ...answer.usage, cost: 0.009 }
  for (const fields of [
    { id: 'gen-id?other=1' },
    { id: null },
    { provider: 'Azure' },
    { model: 'openai/gpt-5-mini' },
    { service_tier: 'priority' },
    { choices: [...answer.choices, ...answer.choices] },
    { choices: [{ message: { content: 'unfinished' }, finish_reason: 'length' }] },
    { choices: [{ message: { content: 'rejected', refusal: 'refused' }, finish_reason: 'stop' }] },
    { choices: [{ message: { content: 'call', tool_calls: [{}] }, finish_reason: 'stop' }] },
    ...[
      { is_byok: true },
      { completion_tokens: 2049 },
      { prompt_tokens: 400_001 },
      { cost: -1 },
      { server_tool_use_details: { tool_calls_requested: 2 } },
      { server_tool_use_details: { tool_calls_executed: 2 } },
      { cost_details: { server_tool_cost: 0.012 } },
      { cost: 0.002, cost_details: { server_tool_cost: 0.007 } },
    ].map((usage) => ({ usage: { ...billed, ...usage } })),
  ]) {
    const { result, calls } = await query({ ...answer, usage: billed, ...fields })
    assert.equal(result.kind, 'failed')
    assert.equal(result.confirmedUnbilled, false)
    assert.equal(calls.length, 1)
  }

  const raw = JSON.stringify({ ...answer, usage: { ...billed, cost: 0.735672 } })
  assert.equal((await query(raw)).result.kind, 'completed')
  const over = await query(raw.replace('0.735672', '0.735672000000000001'))
  assert.equal(over.result.kind, 'failed')
  assert.equal(over.result.confirmedUnbilled, false)
  assert.deepEqual(over.result.receipt?.supplier, {
    provider: 'openrouter',
    hash,
    usd: '0.735672000000000001',
  })
})

await test('no-search explicitly disables default web plugins and retains tiny exact charges', async () => {
  const model = 'openai/gpt-5-mini'
  const options = { webSearch: false, model, maxOutputTokens: 128 }
  const reply = { ...answer, model, provider: 'Azure', usage: { is_byok: false, cost: 1.2e-7 } }
  const { result, calls } = await query(reply, null, options)
  assert.equal(result.kind, 'completed')
  assert.equal(result.actualUsd, '0.00000012')
  assert.equal(calls.length, 1)
  const body = JSON.parse(calls[0]?.body ?? '{}') as Record<string, unknown>
  assert.deepEqual(body.plugins, [{ id: 'web', enabled: false }])
  assert.deepEqual(body.provider, {
    only: ['azure'],
    allow_fallbacks: false,
    require_parameters: true,
    max_price: { prompt: 0.25, completion: 2, request: 0 },
  })
  assert.equal(body.max_tokens, 128)
  const fee = { ...reply.usage, cost: 0.008, cost_details: { server_tool_cost: 0.007 } }
  assert.equal((await query({ ...reply, usage: fee }, null, options)).result.kind, 'failed')
})
