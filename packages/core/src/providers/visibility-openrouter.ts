import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import { ModelId, VISIBILITY_MODEL_DEFAULTS } from './visibility-models.ts'
import {
  cleanFollowUps,
  cleanResponseText,
  dispatchJsonPost,
  extractBrands,
  partitionLinks,
  safePromptInstruction,
  type ProviderOutcome,
} from './visibility-normalize.ts'
import type { Transport } from './provider-http.ts'

// OpenRouter routes one OpenAI-compatible request to models of many makers.
// https://openrouter.ai/docs/api/reference/overview
export const OpenRouterVisibilityConfig = z.strictObject({
  apiKey: z.string().min(16).max(512),
  model: ModelId.optional(),
  webSearch: z.boolean().optional(),
  maxOutputTokens: z.int().min(128).max(2048).optional(),
  origin: z.url().optional(),
  eurPerUsd: z.string().optional(),
  simulated: z.boolean().optional(),
})
export type OpenRouterVisibilityConfig = z.infer<typeof OpenRouterVisibilityConfig>

const DEFAULT_ORIGIN = 'https://openrouter.ai'
// Routing only uses endpoints at or below these USD prices per million tokens.
// With at most 2048 answer tokens and one Exa search this keeps a request
// below the offer maximum in visibility-models.ts.
export const openRouterPriceCap = { prompt: 5, completion: 20 } as const
const searchResults = 5

const Citation = z.object({
  type: z.string(),
  url_citation: z.object({ url: z.string(), title: z.string().optional() }).optional(),
})
const ResponseSchema = z.object({
  id: z.string().optional(),
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable().optional(),
        message: z.object({
          content: z.string().nullable().optional(),
          annotations: z.array(Citation).optional(),
        }),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.int().nonnegative().optional(),
      completion_tokens: z.int().nonnegative().optional(),
      // Cost in credits, which are US dollars.
      cost: z.number().nonnegative().optional(),
    })
    .optional(),
})

// A JSON number such as 1.2e-7 becomes a plain decimal string.
function usd(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return null
  const text = value.toFixed(12).replace(/0+$/u, '').replace(/\.$/u, '')
  const parsed = DecimalAmount.safeParse(text)
  return parsed.success ? parsed.data : null
}

export async function askOpenRouterVisibility(
  config: OpenRouterVisibilityConfig,
  prompt: Prompt,
  requestId: string,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<ProviderOutcome> {
  const spec = VISIBILITY_MODEL_DEFAULTS.openrouter
  const model = config.model ?? spec.defaultModel
  const webSearch = config.webSearch ?? spec.webSearch
  const origin = (config.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, '')

  if (config.simulated) {
    const response = cleanResponseText(
      `[Simulated ${model}] ${prompt.brand} findings for ${prompt.market} (${prompt.language}).`,
    )
    return {
      kind: 'completed',
      provider: 'openrouter',
      model,
      response,
      citations: ['https://openrouter.ai/docs'],
      sources: [],
      followUps: [],
      brands: extractBrands(response, prompt.brand),
      actualUsd: spec.estimatedUsd,
      receipt: { provider: 'openrouter', requestId, model, simulated: true, costUsd: spec.estimatedUsd },
    }
  }

  const body = {
    model,
    messages: [
      { role: 'system', content: safePromptInstruction(prompt) },
      { role: 'user', content: prompt.text },
    ],
    max_tokens: config.maxOutputTokens ?? spec.outputTokens,
    stream: false,
    // Never fall back to a dearer endpoint than the offer allows.
    provider: { max_price: openRouterPriceCap },
    ...(webSearch ? { plugins: [{ id: 'web', engine: 'exa', max_results: searchResults }] } : {}),
  }

  const res = await dispatchJsonPost({
    url: `${origin}/api/v1/chat/completions`,
    headers: { authorization: `Bearer ${config.apiKey}`, 'x-title': 'Crawl Foundry' },
    body,
    authorize,
    send,
    timeoutMs: 60_000,
  })
  if (!res.ok) return { kind: 'failed', ...res }

  const parsed = ResponseSchema.safeParse(res.json)
  const choice = parsed.success ? parsed.data.choices[0] : undefined
  const data = parsed.success ? parsed.data : undefined
  let response: string | undefined
  try {
    const text = choice?.message.content?.trim()
    response = text ? cleanResponseText(text) : undefined
  } catch {
    response = undefined
  }
  if (!data || !choice || !response)
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'openrouter', requestId, responseId: data?.id ?? null },
    }

  const links = (choice.message.annotations ?? [])
    .filter((item) => item.type === 'url_citation')
    .map((item) => item.url_citation?.url)
  const { citations, sources } = partitionLinks(links, [])
  // Without a reported cost the reserved maximum counts.
  const actualUsd = usd(data.usage?.cost)

  return {
    kind: 'completed',
    provider: 'openrouter',
    model,
    response,
    citations,
    sources,
    followUps: cleanFollowUps([]),
    brands: extractBrands(response, prompt.brand),
    actualUsd,
    receipt: {
      provider: 'openrouter',
      requestId,
      responseId: data.id ?? null,
      rawModel: data.model ?? model,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      costUsd: actualUsd,
    },
  }
}
