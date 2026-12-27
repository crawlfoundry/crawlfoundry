import { z } from 'zod'
import { aiReceipt, providerReceipt, reportedCost, usdText } from './receipt.ts'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import { units } from '../amount.ts'
import {
  type WithTariffs,
  ModelId,
  modelSettings,
  openRouterMaximumUsd,
  openRouterSearchUsd,
  openRouterTariff,
  currentTariff,
} from './visibility-models.ts'
import {
  cleanResponseText,
  dispatchJsonGet,
  dispatchJsonPost,
  extractBrands,
  invalidAnswer,
  normalizeAnswer,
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
// Public ceiling also used by fanout. Visibility pins a stricter per-model price.
export const openRouterPriceCap = { prompt: 5, completion: 20 } as const
const searchResults = 5
const GenerationId = z.string().regex(/^gen-[A-Za-z0-9_-]{1,156}$/)

const Citation = z.object({
  type: z.string(),
  url_citation: z.object({ url: z.string(), title: z.string().optional() }).optional(),
})
const ResponseSchema = z.object({
  id: GenerationId,
  model: ModelId,
  provider: z.string().optional(),
  error: z.null().optional(),
  service_tier: z.literal('default').nullish(),
  choices: z
    .array(
      z.object({
        finish_reason: z.literal('stop'),
        error: z.null().optional(),
        message: z.object({
          content: z.string(),
          refusal: z.null().optional(),
          tool_calls: z.array(z.never()).nullish(),
          function_call: z.null().optional(),
          annotations: z.array(Citation).optional(),
        }),
      }),
    )
    .length(1),
  usage: z
    .object({
      prompt_tokens: z.int().nonnegative().optional(),
      completion_tokens: z.int().nonnegative().optional(),
      is_byok: z.literal(false).optional(),
      // Includes billable tools. Never add the breakdown to this total.
      cost: reportedCost.nullish(),
      cost_details: z.object({ server_tool_cost: reportedCost.nullish() }).nullish(),
      server_tool_use_details: z
        .object({
          tool_calls_requested: z.int().nonnegative().optional(),
          tool_calls_executed: z.int().nonnegative().optional(),
        })
        .nullish(),
    })
    .optional(),
})

type Route = {
  origin: string
  model: string
  tariff: NonNullable<ReturnType<typeof openRouterTariff>>
  outputTokens: number
  webSearch: boolean
  maximumUsd: string
}

function matchesRoute(route: Route, model: string, provider?: string) {
  if (
    provider !== undefined &&
    provider.toLowerCase() !== (route.tariff.host ?? route.tariff.endpoint).toLowerCase()
  )
    return false
  if (route.tariff.release) return model === route.model || model === route.tariff.release
  return model === route.model || model === `${route.model}-${route.tariff.snapshot}`
}

const Generation = z.object({
  error: z.null().optional(),
  data: z.object({
    id: GenerationId,
    model: ModelId,
    total_cost: reportedCost,
    provider_name: z.string().optional(),
    finish_reason: z.literal('stop').optional(),
    is_byok: z.literal(false),
    cancelled: z.literal(false),
    service_tier: z.literal('default').nullish(),
    web_search_engine: z.string().nullish(),
    num_search_results: z.int().nonnegative().nullish(),
    native_tokens_prompt: z.int().nonnegative().nullish(),
    native_tokens_completion: z.int().nonnegative().nullish(),
  }),
})

// Metadata only, at most once, authorized again after the paid request.
async function generationCost(
  route: Route,
  id: string,
  headers: Record<string, string>,
  authorize: () => Promise<boolean>,
  send?: Transport,
) {
  const result = await dispatchJsonGet({
    url: `${route.origin}/api/v1/generation?id=${encodeURIComponent(id)}`,
    headers,
    authorize,
    send,
    timeoutMs: 10_000,
  })
  if (!result.ok) return null
  const entry = Generation.safeParse(result.json).data?.data
  if (!entry || entry.id !== id || !matchesRoute(route, entry.model, entry.provider_name)) return null
  if (
    (entry.native_tokens_prompt ?? 0) > route.tariff.context ||
    (entry.native_tokens_completion ?? 0) > route.outputTokens ||
    (!route.tariff.nativeSearchUsd &&
      ((entry.num_search_results ?? 0) > (route.webSearch ? searchResults : 0) ||
        (entry.web_search_engine && (!route.webSearch || entry.web_search_engine !== 'exa'))))
  )
    return null
  return usdText(entry.total_cost)
}

function withinLimits(route: Route, usage: z.infer<typeof ResponseSchema>['usage'], usd: string) {
  const toolUsd = usdText(usage?.cost_details?.server_tool_cost) ?? '0'
  const searchLimit =
    route.webSearch || route.tariff.nativeSearchUsd
      ? (route.tariff.searchUsd ?? openRouterSearchUsd(route.model))
      : '0'
  const maxCalls = route.webSearch || route.tariff.nativeSearchUsd ? 1 : 0
  return (
    units(usd) <= units(route.maximumUsd) &&
    units(toolUsd) <= units(searchLimit) &&
    units(toolUsd) <= units(usd) &&
    (usage?.prompt_tokens ?? 0) <= route.tariff.context &&
    (usage?.completion_tokens ?? 0) <= route.outputTokens &&
    (usage?.server_tool_use_details?.tool_calls_requested ?? 0) <= maxCalls &&
    (usage?.server_tool_use_details?.tool_calls_executed ?? 0) <= maxCalls
  )
}

export async function askOpenRouterVisibility(
  config: OpenRouterVisibilityConfig & WithTariffs,
  prompt: Prompt,
  requestId: string,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<ProviderOutcome> {
  const { spec, model, webSearch, outputTokens } = modelSettings('openrouter', config)
  const stored = currentTariff(config.tariffs?.[model])
  const tariff = openRouterTariff(model, stored)
  const estimatedUsd = tariff?.estimatedUsd ?? spec.estimatedUsd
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
      actualUsd: estimatedUsd,
      receipt: { provider: 'openrouter', requestId, model, simulated: true, costUsd: estimatedUsd },
    }
  }

  const maximumUsd = openRouterMaximumUsd(model, outputTokens, webSearch, stored)
  if (!tariff || !maximumUsd || (origin !== DEFAULT_ORIGIN && origin !== 'https://eu.openrouter.ai'))
    return { kind: 'failed', issue: 'invalid', confirmedUnbilled: true }
  const route = { origin, tariff, maximumUsd, model, outputTokens, webSearch }
  const headers = { authorization: `Bearer ${config.apiKey}`, 'x-title': 'Crawl Foundry' }
  const body = {
    model,
    messages: [
      { role: 'system', content: safePromptInstruction(prompt) },
      { role: 'user', content: prompt.text },
    ],
    max_tokens: outputTokens,
    stream: false,
    service_tier: 'default',
    provider: {
      only: [tariff.endpoint],
      allow_fallbacks: false,
      require_parameters: true,
      max_price: { prompt: tariff.prompt, completion: tariff.completion, request: 0 },
    },
    // A single plugin invocation, never an agent loop or native web tool.
    // Sonar searches by itself and gets no plugin.
    plugins: [
      webSearch && !tariff.nativeSearchUsd
        ? { id: 'web', engine: 'exa', mode: 'auto', max_results: searchResults }
        : { id: 'web', enabled: false },
    ],
  }

  const res = await dispatchJsonPost({
    directAi: true,
    url: `${origin}/api/v1/chat/completions`,
    headers,
    body,
    authorize,
    send,
    timeoutMs: 60_000,
  })
  if (!res.ok) return { kind: 'failed', ...res }

  let supplier = aiReceipt('openrouter', res.json)
  const unresolved = () => invalidAnswer({ provider: 'openrouter', requestId, supplier })
  const data = ResponseSchema.safeParse(res.json).data
  const choice = data?.choices[0]
  if (!data || !choice || !matchesRoute(route, data.model, data.provider)) return unresolved()
  if (supplier.usd === null || data.usage?.is_byok === undefined) {
    const total = await generationCost(route, data.id, headers, authorize, send)
    if (total === null || (supplier.usd !== null && units(supplier.usd) !== units(total)))
      return unresolved()
    supplier = providerReceipt('openrouter', data.id, total)
  }
  const actualUsd = supplier.usd
  if (actualUsd === null || !withinLimits(route, data.usage, actualUsd)) return unresolved()
  const rawCitations = (choice.message.annotations ?? [])
    .filter((item) => item.type === 'url_citation')
    .map((item) => item.url_citation?.url)
  const answer = normalizeAnswer(prompt.brand, {
    joined: choice.message.content.trim(),
    rawCitations,
  })
  if (!answer) return unresolved()

  return {
    kind: 'completed',
    provider: 'openrouter',
    model,
    ...answer,
    actualUsd,
    receipt: {
      provider: 'openrouter',
      requestId,
      supplier,
      rawModel: data.model,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      costUsd: actualUsd,
    },
  }
}
