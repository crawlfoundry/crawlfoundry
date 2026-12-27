import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { Prompt } from '@crawlfoundry/contracts/documents'
import { askAnthropicVisibility } from '../../packages/core/src/providers/visibility-anthropic.ts'
import { askGeminiVisibility } from '../../packages/core/src/providers/visibility-gemini.ts'
import { askPerplexityVisibility } from '../../packages/core/src/providers/visibility-perplexity.ts'
import { createVisibilityRegistry } from '../../packages/core/src/providers/visibility.ts'
import {
  flashLite,
  geminiUsageUsd,
  hydra,
  visibilityMaximumUsd,
} from '../../packages/core/src/providers/visibility-limits.ts'

const prompt = Prompt.parse({
  kind: 'prompt',
  text: 'Welche Schreibtische sind höhenverstellbar?',
  market: 'DE',
  language: 'de',
  brand: 'Tisch',
  tracked: false,
})
const apiKey = 'inert-test-credential'
const sonnet = 'claude-sonnet-5-6'
const flash = 'gemini-3.8-flash'
const allow = () => Promise.resolve(true)
const send = (data: unknown) => () => Promise.resolve(JSON.stringify(data))
const never = () => assert.fail('an unbounded request must not reach authorization or transport')

await test('direct ceilings include the full context, paid continuations, cache writes and tools', () => {
  assert.equal(visibilityMaximumUsd('anthropic', sonnet, 2048, true), '27.75528')
  assert.equal(visibilityMaximumUsd('anthropic', sonnet, 2048, true, { maxSearchUses: 1 }), '27.73528')
  assert.equal(visibilityMaximumUsd('anthropic', sonnet, 2048, false), '2.02048')
  // Settings from before keep their model at the same rates.
  assert.equal(visibilityMaximumUsd('anthropic', 'claude-sonnet-5-5', 2048, false), '2.02048')
  for (const opus of ['claude-opus-5-5', 'claude-opus-5-6'])
    assert.equal(visibilityMaximumUsd('anthropic', opus, 2048, false), '4.04096')
  assert.equal(visibilityMaximumUsd('gemini', flashLite, 2048, true), '0.1406768')
  assert.equal(visibilityMaximumUsd('gemini', flash, 2048, false), '2.064384')
  assert.equal(visibilityMaximumUsd('perplexity', hydra, 2048, false), '0.1583104')
  assert.equal(visibilityMaximumUsd('anthropic', sonnet, 2048, true, { maxSearchUses: 11 }), null)
  assert.equal(visibilityMaximumUsd('anthropic', 'claude-haiku-5-5', 2048, true), null)
  assert.equal(visibilityMaximumUsd('gemini', 'gemini-2.5-flash', 2048, true), null)
  assert.equal(visibilityMaximumUsd('perplexity', 'perplexity/sonar', 2048, false), null)
})

await test('unsupported tools, parallel search and presets have no live quote or outgoing request', async () => {
  const config = {
    gemini: { apiKey, model: flash },
    perplexity: { apiKey, model: hydra },
    anthropic: { apiKey, model: sonnet, webSearchToolType: 'web_search_20260209' as const },
  }
  const scope = {
    site: WorkspaceId.parse(randomUUID()),
    org: OrganizationId.parse(randomUUID()),
    customer: randomUUID(),
  }
  assert.deepEqual(createVisibilityRegistry(config).offersForScope(scope, 1), [])
  const blocked = await Promise.all([
    askGeminiVisibility(config.gemini, prompt, randomUUID(), never, never),
    askPerplexityVisibility(config.perplexity, prompt, randomUUID(), never, never),
    askPerplexityVisibility(
      { ...config.perplexity, webSearch: false, preset: 'fast' },
      prompt,
      randomUUID(),
      never,
      never,
    ),
    askAnthropicVisibility(config.anthropic, prompt, randomUUID(), never, never),
  ])
  for (const outcome of blocked)
    assert.deepEqual(outcome, { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true })
})

await test('Claude disjoint cache categories and supplier search usage are an estimate, never a USD receipt', async () => {
  const input = { apiKey, model: sonnet, maxSearchUses: 1 }
  const content = [
    { type: 'server_tool_use', name: 'web_search', input: { query: 'Stehtische' } },
    { type: 'text', text: 'Ein Tisch.' },
  ]
  const report = {
    input_tokens: 1000,
    cache_read_input_tokens: 500,
    cache_creation_input_tokens: 200,
    output_tokens: 200,
  }
  const ask = (usage: unknown) =>
    askAnthropicVisibility(
      input,
      prompt,
      randomUUID(),
      allow,
      send({ id: 'msg_test', model: sonnet, content, usage }),
    )
  const billed = await ask({ ...report, server_tool_use: { web_search_requests: 1 } })
  assert.equal(billed.kind, 'completed')
  assert.equal(billed.actualUsd, '0.01455')
  assert.equal(billed.receipt.inputTokens, 1700)
  assert.equal(billed.receipt.costBasis, 'estimate')
  assert.equal(billed.receipt.supplier?.usd, null)
  const continuation = await ask({
    ...report,
    output_tokens: 2049,
    server_tool_use: { web_search_requests: 1 },
  })
  assert.equal(continuation.kind, 'completed')
  assert.equal(continuation.actualUsd, '0.03304')
  const missing = await ask(report)
  assert.equal(missing.kind, 'completed')
  assert.equal(missing.actualUsd, null)
  assert.equal(missing.receipt.costBasis, 'unknown')
  for (const change of [
    { server_tool_use: { web_search_requests: 2 } },
    { cache_creation: { ephemeral_1h_input_tokens: 200 } },
    { service_tier: 'priority' },
    { output_tokens: 11 * 2048 + 1 },
  ]) {
    const outcome = await ask({ ...report, ...change })
    assert.equal(outcome.kind, 'failed')
    assert.equal(outcome.confirmedUnbilled, false)
    assert.ok(outcome.receipt?.supplier?.hash)
  }
})

await test('Gemini Flash-Lite bills at most one grounded prompt for multiple queries and includes tool usage', async () => {
  const input = { apiKey, model: flashLite }
  const candidates = [
    {
      content: { parts: [{ text: 'Tisch' }] },
      groundingMetadata: { webSearchQueries: ['Tisch', 'Schreibtisch'] },
    },
  ]
  const counts = {
    promptTokenCount: 1000,
    cachedContentTokenCount: 500,
    toolUsePromptTokenCount: 100,
    candidatesTokenCount: 200,
    totalTokenCount: 1300,
  }
  const ask = (usageMetadata: unknown, modelVersion = flashLite) =>
    askGeminiVisibility(
      input,
      prompt,
      randomUUID(),
      allow,
      send({ responseId: 'gem_test', modelVersion, candidates, usageMetadata }),
    )
  const result = await ask(counts)
  assert.equal(result.kind, 'completed')
  assert.equal(result.actualUsd, '0.035145')
  assert.equal(result.receipt.observedQueries, 2)
  assert.equal(result.receipt.groundedPrompts, 1)
  assert.equal(result.receipt.supplier?.usd, null)
  assert.equal(result.receipt.costBasis, 'estimate')
  const noUsage = await ask(undefined)
  assert.equal(noUsage.kind, 'completed')
  assert.equal(noUsage.actualUsd, null)
  for (const outcome of [
    await ask({ ...counts, totalTokenCount: 1250 }),
    await ask(counts, flash),
    await ask({ ...counts, serviceTier: 'priority' }),
  ]) {
    assert.equal(outcome.kind, 'failed')
    assert.equal(outcome.confirmedUnbilled, false)
    assert.ok(outcome.receipt?.supplier?.hash)
  }
})

await test('Gemini Flash price change affects only the announced tariff', () => {
  const usage = { inputTokens: 1000, cachedInputTokens: 500, outputTokens: 1000 }
  const change = Date.UTC(2027, 0, 1)
  assert.equal(geminiUsageUsd(flash, usage, change - 1), '0.0041625')
  assert.equal(geminiUsageUsd(flash, usage, change), '0.008325')
  assert.equal(geminiUsageUsd(flashLite, usage, change), '0.000455')
  // An offer created just before midnight must still cover the new rate
  // after confirmation, including the complete hidden-reasoning window.
  assert.equal(
    visibilityMaximumUsd('gemini', flash, 2048, false),
    geminiUsageUsd(flash, { inputTokens: 1048576, outputTokens: 65536 }, change),
  )
})

await test('Gemini text-only counts reasoning and discards private thought parts', async () => {
  const outcome = await askGeminiVisibility(
    { apiKey, model: flash, webSearch: false },
    prompt,
    randomUUID(),
    allow,
    send({
      responseId: 'gem_text',
      modelVersion: flash,
      candidates: [
        { content: { parts: [{ text: 'not part of answer', thought: true }, { text: 'Tisch' }] } },
      ],
      usageMetadata: {
        promptTokenCount: 100,
        candidatesTokenCount: 10,
        thoughtsTokenCount: 200,
        totalTokenCount: 310,
      },
    }),
  )
  assert.equal(outcome.kind, 'completed')
  assert.equal(outcome.response, 'Tisch')
  assert.equal(outcome.receipt.outputTokens, 210)
  assert.equal(outcome.receipt.costBasis, 'estimate')
})

await test('Perplexity refuses ambiguous, over-limit, wrong-model or tool-bearing text receipts without claiming zero', async () => {
  const config = { apiKey, model: hydra, webSearch: false }
  const usage = { cost: { currency: 'USD', total_cost: 0.001 } }
  const envelope = { id: 'pplx_test', model: hydra, status: 'completed', output_text: 'Tisch', usage }
  for (const change of [
    { usage: undefined },
    { usage: { cost: { total_cost: 0.002 } } },
    { usage: { cost: { currency: 'EUR', total_cost: 0.003 } } },
    { usage: { cost: { currency: 'USD', total_cost: 0.16 } } },
    { model: 'perplexity/sonar' },
    { output: [{ type: 'search_results', results: [] }] },
    { usage: { ...usage, tool_calls_details: { search_web: { invocation: 1 } } } },
    { usage: { cost: { ...usage.cost, tool_calls_cost_details: { web_search: 0.001 } } } },
  ]) {
    const outcome = await askPerplexityVisibility(
      config,
      prompt,
      randomUUID(),
      allow,
      send({ ...envelope, ...change }),
    )
    assert.equal(outcome.kind, 'failed')
    assert.equal(outcome.confirmedUnbilled, false)
    assert.ok(outcome.receipt?.supplier?.hash)
  }
})
