// OpenRouter in AI visibility with recorded answer shapes of
// POST /api/v1/chat/completions. No request leaves the process.
// https://openrouter.ai/docs/api/reference/overview
// https://openrouter.ai/docs/guides/features/plugins/web-search
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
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
import {
  openRouterMaximumUsd,
  openRouterTariff,
} from '../../packages/core/src/providers/visibility-models.ts'
import type { ProviderRequest } from '../../packages/core/src/providers/provider-http.ts'

const apiKey = 'sk-or-v1-' + '0'.repeat(20)
const prompt = Prompt.parse({
  kind: 'prompt',
  text: 'Welche Buchhaltungssoftware eignet sich fuer kleine Unternehmen?',
  market: 'DE',
  language: 'de',
  brand: 'Buchstern',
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
        content:
          'Buchstern und buchWiese werden oft empfohlen [buchstern.example](https://buchstern.example/).',
        refusal: null,
        annotations: [
          {
            type: 'url_citation',
            url_citation: {
              url: 'https://buchstern.example/?utm_source=openrouter',
              title: 'Buchstern',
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
    cost: 0.0135905,
    is_byok: false,
    cost_details: { upstream_inference_prompt_cost: 0.0040425, server_tool_cost: 0.007 },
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
  assert.deepEqual(body.plugins, [{ id: 'web', engine: 'exa', mode: 'auto', max_results: 5 }])
  assert.equal(body.service_tier, 'default')
  assert.equal(body.max_tokens, 2048)
  assert.equal(body.tools, undefined)
  assert.deepEqual(body.provider, {
    only: ['openai'],
    allow_fallbacks: false,
    require_parameters: true,
    max_price: { prompt: 1.75, completion: 14, request: 0 },
  })
  assert.ok(body.provider.max_price.prompt <= openRouterPriceCap.prompt)
  assert.ok(body.provider.max_price.completion <= openRouterPriceCap.completion)
  assert.equal(body.messages[1]?.content, prompt.text)
  assert.equal(JSON.stringify(body).includes(apiKey), false)
  assert.equal(outcome.kind, 'completed')
  if (outcome.kind !== 'completed') return
  assert.equal(outcome.provider, 'openrouter')
  assert.deepEqual(outcome.citations, ['https://buchstern.example/'])
  // usage.cost already includes the search fee.
  assert.equal(outcome.actualUsd, '0.0135905')
  assert.deepEqual(outcome.receipt.supplier, {
    provider: 'openrouter',
    hash: createHash('sha256').update(recorded.id).digest('hex'),
    usd: '0.0135905',
  })
  assert.ok(!JSON.stringify(outcome.receipt).includes(recorded.id))
  assert.ok(outcome.brands.includes('Buchstern'))

  // Cover even the entire model context, 2048 output tokens and Exa.
  const { prompt: input, completion } = body.provider.max_price
  const worst = (2048 * completion + 400_000 * input) / 1e6 + 0.007
  assert.equal(openRouterMaximumUsd('openai/gpt-5.2', 2048, true), '0.735672')
  assert.equal(worst, 0.735672)
})

await test('the maximum of the default model covers its whole context at the highest tier', () => {
  const spec = VISIBILITY_MODEL_DEFAULTS.openrouter
  const tariff = openRouterTariff(spec.defaultModel)
  assert.ok(tariff)
  const input = Number(tariff.worstInput ?? tariff.prompt)
  const output = Number(tariff.worstOutput ?? tariff.completion)
  assert.ok(input >= tariff.prompt && output >= tariff.completion)
  const worst = (tariff.context * input + spec.outputTokens * output) / 1e6 + Number(spec.unitFeeUsd)
  assert.equal(Number(spec.maximumUsd).toFixed(6), worst.toFixed(6))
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
  const missingCost = { ...recorded, usage: { ...recorded.usage, cost: undefined } }
  for (const reply of [recorded, missingCost]) {
    calls.length = 0
    const { send, seen } = recorder(reply)
    const registry = createVisibilityRegistry({ transports: { openrouter: send } })
    registry.configure({ openrouter: { apiKey, model: recorded.model, eurPerUsd: '0.92' } }, meter)
    const offer = registry.offersForScope(scope).find((item) => item.provider === 'openrouter')
    assert.equal(offer?.payer, 'operator')
    assert.equal(offer?.maximumCents, 0)
    assert.equal(offer?.model, recorded.model)
    const cap = offer?.externalMaximumCents
    assert.equal(cap, 68)
    const id = randomUUID()
    const outcome = await registry.ask('openrouter', prompt, id, () => Promise.resolve(true), scope)
    if (reply === missingCost) {
      assert.equal(outcome.kind, 'failed')
      assert.equal(outcome.confirmedUnbilled, false)
      assert.equal(outcome.receipt?.supplier?.usd, null)
      assert.deepEqual(
        seen.map((request) => request.method),
        ['POST', 'GET'],
      )
      assert.deepEqual(calls, [['reserve', 'openrouter', id, cap]])
      continue
    }
    assert.equal(outcome.kind, 'completed')
    assert.equal(outcome.receipt?.supplier?.usd, '0.0135905')
    assert.deepEqual(calls, [
      ['reserve', 'openrouter', id, cap],
      ['settle', id, 2],
    ])
  }
})

await test('a refused or malformed OpenRouter answer never counts as a measurement', async () => {
  const inspect = async (raw: string) => {
    const registry = createVisibilityRegistry({
      openrouter: { apiKey },
      transports: { openrouter: () => Promise.resolve(raw) },
    })
    const failed = await registry.ask(
      'openrouter',
      prompt,
      randomUUID(),
      () => Promise.resolve(true),
      scope,
    )
    assert.equal(failed.kind, 'failed')
    return failed.receipt?.supplier
  }
  const precise = await inspect('{"id":"gen-test","choices":[],"usage":{"cost":0.012345678901234567}}')
  assert.deepEqual(precise, {
    provider: 'openrouter',
    hash: createHash('sha256').update('gen-test').digest('hex'),
    usd: '0.012345678901234567',
  })
  const duplicate = await inspect('{"id":"gen-test","id":"other","usage":{"cost":0.1}}')
  assert.deepEqual(duplicate, { provider: 'openrouter', hash: null, usd: null })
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
