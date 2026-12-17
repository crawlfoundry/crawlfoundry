// OpenRouter in AI visibility with recorded answer shapes of
// POST /api/v1/chat/completions. No request leaves the process.
// https://openrouter.ai/docs/api/reference/overview
// https://openrouter.ai/docs/guides/features/plugins/web-search
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { Prompt } from '@crawlfoundry/contracts/documents'
import {
  createVisibilityRegistry,
  openRouterPriceCap,
  VISIBILITY_MODEL_DEFAULTS,
  type VisibilityMeter,
} from '../../packages/core/src/providers/visibility.ts'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'

const apiKey = 'sk-or-v1-0123456789abcdef0123'
const prompt = Prompt.parse({
  kind: 'prompt',
  text: 'Welche Buchhaltungssoftware eignet sich fuer kleine Unternehmen?',
  market: 'DE',
  language: 'de',
  brand: 'Lexware',
  tracked: true,
})
const scope = {
  site: WorkspaceId.parse(randomUUID()),
  org: OrganizationId.parse(randomUUID()),
  customer: randomUUID(),
}
// Shortened to the fields the adapter reads, as documented for a non-streaming answer.
const recorded = {
  id: 'gen-1795430642-6gWd5yqNOcR4rpmZj49T',
  object: 'chat.completion',
  created: 1795430642,
  model: 'openai/gpt-5.2',
  choices: [
    {
      index: 0,
      finish_reason: 'stop',
      native_finish_reason: 'completed',
      message: {
        role: 'assistant',
        content: 'Lexware und sevDesk werden oft empfohlen [lexware.de](https://lexware.de/).',
        refusal: null,
        annotations: [
          {
            type: 'url_citation',
            url_citation: {
              url: 'https://lexware.de/?utm_source=openrouter',
              title: 'Lexware',
              content: 'Buchhaltung für kleine Unternehmen',
              start_index: 40,
              end_index: 71,
            },
          },
        ],
      },
    },
  ],
  usage: {
    prompt_tokens: 2310,
    completion_tokens: 182,
    total_tokens: 2492,
    cost: 0.0000271,
    is_byok: false,
    cost_details: { upstream_inference_prompt_cost: 0.0000116, server_tool_cost: 0.007 },
  },
}
const Sent = z.looseObject({
  model: z.string(),
  max_tokens: z.int(),
  stream: z.literal(false),
  provider: z.looseObject({ max_price: z.looseObject({ prompt: z.number(), completion: z.number() }) }),
  plugins: z.array(z.looseObject({ id: z.string(), engine: z.string(), max_results: z.int() })),
  messages: z.array(z.looseObject({ role: z.string(), content: z.string() })).length(2),
})

function recorder(reply: unknown) {
  const seen: ProviderRequest[] = []
  const send = (request: ProviderRequest) => {
    seen.push(request)
    return Promise.resolve(JSON.stringify(reply))
  }
  return { seen, send }
}

await test('an OpenRouter answer searches the web within the price cap and keeps its citations and cost', async () => {
  const { seen, send } = recorder(recorded)
  const registry = createVisibilityRegistry({
    openrouter: { apiKey, model: 'openai/gpt-5.2' },
    transports: { openrouter: send },
  })
  const outcome = await registry.ask(
    'openrouter',
    prompt,
    randomUUID(),
    () => Promise.resolve(true),
    scope,
  )
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.url, 'https://openrouter.ai/api/v1/chat/completions')
  assert.equal(seen[0]?.method, 'POST')
  assert.equal(seen[0]?.headers?.authorization, 'Bearer ' + apiKey)
  const body = Sent.parse(JSON.parse(seen[0]?.body ?? '{}'))
  assert.equal(body.model, 'openai/gpt-5.2')
  assert.deepEqual(body.plugins, [{ id: 'web', engine: 'exa', max_results: 5 }])
  assert.deepEqual(body.provider.max_price, openRouterPriceCap)
  assert.equal(body.messages[1]?.content, prompt.text)
  assert.equal(JSON.stringify(body).includes(apiKey), false)
  assert.equal(outcome.kind, 'completed')
  if (outcome.kind !== 'completed') return
  assert.equal(outcome.provider, 'openrouter')
  assert.deepEqual(outcome.citations, ['https://lexware.de/'])
  // A JSON number in exponent form becomes an exact decimal.
  assert.equal(outcome.actualUsd, '0.0000271')
  assert.ok(outcome.brands.includes('Lexware'))

  // The offer maximum covers the dearest endpoint the cap allows: 2048 answer
  // tokens, 10000 prompt tokens with search results and one Exa search.
  const spec = VISIBILITY_MODEL_DEFAULTS.openrouter
  const worst =
    (spec.outputTokens * openRouterPriceCap.completion + 10_000 * openRouterPriceCap.prompt) / 1e6 +
    Number(spec.unitFeeUsd)
  assert.ok(worst <= Number(spec.maximumUsd), String(worst))
})

await test('an operator-paid OpenRouter request reserves the maximum and records the reported cost', async () => {
  const calls: [string, ...unknown[]][] = []
  const meter: VisibilityMeter = {
    reserve: (kind, ref, maximumCents) => {
      calls.push(['reserve', kind, ref, maximumCents])
      return Promise.resolve('ok')
    },
    settle: (ref, costCents) => {
      calls.push(['settle', ref, costCents])
      return Promise.resolve(true)
    },
  }
  const missingCost = { ...recorded, usage: { prompt_tokens: 10, completion_tokens: 5 } }
  for (const [reply, expected] of [
    [recorded, 1],
    [missingCost, undefined],
  ] as const) {
    calls.length = 0
    const { send } = recorder(reply)
    const registry = createVisibilityRegistry({ transports: { openrouter: send } })
    registry.configure(
      { openrouter: { apiKey, model: 'anthropic/claude-sonnet-5.5', eurPerUsd: '0.92' } },
      meter,
    )
    const offer = registry.offersForScope(scope).find((item) => item.provider === 'openrouter')
    assert.equal(offer?.payer, 'operator')
    assert.equal(offer?.maximumCents, 0)
    assert.equal(offer?.model, 'anthropic/claude-sonnet-5.5')
    const cap = offer?.externalMaximumCents
    assert.ok(cap && cap > 0)
    const id = randomUUID()
    const outcome = await registry.ask('openrouter', prompt, id, () => Promise.resolve(true), scope)
    assert.equal(outcome.kind, 'completed')
    // Without a reported cost the reserved maximum counts.
    assert.deepEqual(calls, [
      ['reserve', 'openrouter', id, cap],
      ['settle', id, expected ?? cap],
    ])
  }
})

await test('a refused or malformed OpenRouter answer never counts as a measurement', async () => {
  for (const reply of [{ choices: [] }, { choices: [{ message: { content: '' } }] }, ['unexpected']]) {
    const { send } = recorder(reply)
    const registry = createVisibilityRegistry({
      openrouter: { apiKey },
      transports: { openrouter: send },
    })
    const outcome = await registry.ask(
      'openrouter',
      prompt,
      randomUUID(),
      () => Promise.resolve(true),
      scope,
    )
    assert.equal(outcome.kind, 'failed')
  }
  // Without authorization nothing is sent.
  const { seen, send } = recorder(recorded)
  const registry = createVisibilityRegistry({ openrouter: { apiKey }, transports: { openrouter: send } })
  const outcome = await registry.ask(
    'openrouter',
    prompt,
    randomUUID(),
    () => Promise.resolve(false),
    scope,
  )
  assert.equal(outcome.kind, 'failed')
  assert.equal(seen.length, 0)
})
