import { z } from 'zod'
import { aiReceipt } from './receipt.ts'
import {
  basicSearch,
  claudeTokenLimits,
  searchLimit,
  visibilityMaximumUsd,
} from './visibility-limits.ts'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import { ModelId, VISIBILITY_MODEL_DEFAULTS, computeUsageUsd } from './visibility-models.ts'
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

export const AnthropicVisibilityConfig = z.strictObject({
  apiKey: z.string().min(16).max(512),
  model: ModelId.optional(),
  webSearch: z.boolean().optional(),
  webSearchToolType: z.enum(['web_search_20250305', 'web_search_20260209']).optional(),
  maxSearchUses: z.int().min(1).max(10).optional(),
  maxOutputTokens: z.int().min(128).max(8192).optional(),
  origin: z.url().optional(),
  eurPerUsd: z.string().optional(),
  simulated: z.boolean().optional(),
})
export type AnthropicVisibilityConfig = z.infer<typeof AnthropicVisibilityConfig>

const DEFAULT_ORIGIN = 'https://api.anthropic.com'
const ANTHROPIC_VERSION = '2023-06-01'

const CitationSchema = z.object({
  type: z.string(),
  url: z.string().optional(),
})

const ContentBlock = z.object({
  type: z.string(),
  text: z.string().optional(),
  citations: z.array(CitationSchema).optional(),
  name: z.string().optional(),
  input: z.object({ query: z.string().optional() }).optional(),
  content: z
    .union([
      z.array(z.object({ type: z.string().optional(), url: z.string().optional() })),
      z.object({ type: z.string().optional(), error_code: z.string().optional() }),
    ])
    .optional(),
})

const ResponseSchema = z.object({
  id: z.string().optional(),
  model: z.string().optional(),
  stop_reason: z.string().nullable().optional(),
  content: z.array(ContentBlock),
  usage: z
    .object({
      input_tokens: z.int().nonnegative().optional(),
      output_tokens: z.int().nonnegative().optional(),
      cache_read_input_tokens: z.int().nonnegative().optional(),
      cache_creation_input_tokens: z.int().nonnegative().optional(),
      cache_creation: z
        .object({
          ephemeral_5m_input_tokens: z.int().nonnegative().optional(),
          ephemeral_1h_input_tokens: z.literal(0).optional(),
        })
        .nullish(),
      service_tier: z.literal('standard').optional(),
      server_tool_use: z
        .object({
          web_search_requests: z.int().nonnegative().optional(),
          web_fetch_requests: z.literal(0).optional(),
        })
        .nullish(),
    })
    .optional(),
})

function readContent(data: z.infer<typeof ResponseSchema>) {
  const textParts: string[] = []
  const rawCitations: string[] = []
  const rawSources: string[] = []
  const rawQueries: string[] = []
  let searchToolCalls = 0

  for (const block of data.content) {
    if (block.type === 'text' && block.text) {
      textParts.push(block.text)
      for (const c of block.citations ?? []) {
        if (c.url) rawCitations.push(c.url)
      }
    } else if (block.type === 'server_tool_use' && block.name === 'web_search') {
      searchToolCalls++
      if (block.input?.query) rawQueries.push(block.input.query)
    } else if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
      for (const item of block.content) {
        if (item.url) rawSources.push(item.url)
      }
    }
  }

  const joined = textParts.join('\n').trim()
  return { joined, rawCitations, rawSources, rawQueries, searchToolCalls }
}

function readUsage(
  usage: z.infer<typeof ResponseSchema>['usage'],
  model: string,
  maxUses: number,
  maxTokens: number,
  searchToolCalls: number,
) {
  const searchRequests = usage?.server_tool_use?.web_search_requests
  const cachedInputTokens = usage?.cache_read_input_tokens ?? 0
  const cacheWriteTokens = usage?.cache_creation_input_tokens ?? 0
  // Anthropic reports ordinary, read and write tokens in disjoint buckets.
  const inputTokens = (usage?.input_tokens ?? 0) + cachedInputTokens + cacheWriteTokens
  const limits = claudeTokenLimits(maxUses > 0, maxTokens)
  if (
    searchToolCalls > maxUses ||
    (searchRequests ?? 0) > maxUses ||
    (usage?.cache_creation?.ephemeral_5m_input_tokens ?? cacheWriteTokens) !== cacheWriteTokens ||
    (!maxUses && cacheWriteTokens > 0) ||
    inputTokens > limits.inputTokens ||
    (usage?.output_tokens ?? 0) > limits.outputTokens
  )
    return null
  const costUsd =
    usage?.input_tokens !== undefined &&
    inputTokens > 0 &&
    usage.output_tokens &&
    (searchRequests !== undefined || searchToolCalls === 0)
      ? computeUsageUsd('anthropic', model, {
          inputTokens,
          cachedInputTokens,
          cacheWriteTokens,
          outputTokens: usage.output_tokens,
          searchCalls: searchRequests ?? 0,
        })
      : null
  return {
    searchRequests,
    inputTokens: usage?.input_tokens === undefined ? null : inputTokens,
    cachedInputTokens,
    cacheWriteTokens,
    outputTokens: usage?.output_tokens,
    costBasis: costUsd === null ? 'unknown' : 'estimate',
    costUsd,
  }
}

export async function askAnthropicVisibility(
  config: AnthropicVisibilityConfig,
  prompt: Prompt,
  requestId: string,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<ProviderOutcome> {
  const spec = VISIBILITY_MODEL_DEFAULTS.anthropic
  const model = config.model ?? spec.defaultModel
  const webSearch = config.webSearch ?? spec.webSearch
  const maxTokens = config.maxOutputTokens ?? spec.outputTokens
  const origin = (config.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, '')

  if (config.simulated) {
    const response = cleanResponseText(
      `[Simulated ${model}] ${prompt.brand} analysis for ${prompt.market} (${prompt.language}).`,
    )
    return {
      kind: 'completed',
      provider: 'anthropic',
      model,
      response,
      citations: ['https://platform.claude.com/docs/en/build-with-claude/web-search'],
      sources: [],
      followUps: [],
      brands: extractBrands(response, prompt.brand),
      actualUsd: spec.estimatedUsd,
      receipt: { provider: 'anthropic', requestId, model, simulated: true, costUsd: spec.estimatedUsd },
    }
  }

  if (!visibilityMaximumUsd('anthropic', model, maxTokens, webSearch, config))
    return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
  const maxUses = webSearch ? (config.maxSearchUses ?? searchLimit) : 0
  const body = {
    model,
    service_tier: 'standard_only',
    max_tokens: maxTokens,
    system: safePromptInstruction(prompt),
    messages: [{ role: 'user', content: prompt.text }],
    ...(webSearch
      ? {
          tools: [
            {
              type: basicSearch,
              name: 'web_search',
              max_uses: maxUses,
              user_location: { type: 'approximate', country: prompt.market },
            },
          ],
        }
      : {}),
  }

  const res = await dispatchJsonPost({
    url: `${origin}/v1/messages`,
    headers: {
      'x-api-key': config.apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'x-client-request-id': requestId,
    },
    body,
    authorize,
    send,
    timeoutMs: 60_000,
  })
  if (!res.ok) return { kind: 'failed', ...res }

  const supplier = aiReceipt('anthropic', res.json)
  const parsed = ResponseSchema.safeParse(res.json)
  if (!parsed.success) {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'anthropic', requestId, supplier },
    }
  }
  const data = parsed.data

  const { joined, rawCitations, rawSources, rawQueries, searchToolCalls } = readContent(data)
  const usage = readUsage(data.usage, model, maxUses, maxTokens, searchToolCalls)
  if (
    !joined ||
    !supplier.hash ||
    data.model !== model ||
    (data.stop_reason && data.stop_reason !== 'end_turn') ||
    data.content.some((block) => block.type === 'server_tool_use' && block.name !== 'web_search') ||
    !usage
  ) {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'anthropic', requestId, supplier },
    }
  }

  let response: string
  try {
    response = cleanResponseText(joined)
  } catch {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'anthropic', requestId, supplier },
    }
  }

  const { citations, sources } = partitionLinks(rawCitations, rawSources)

  return {
    kind: 'completed',
    provider: 'anthropic',
    model,
    response,
    citations,
    sources,
    followUps: cleanFollowUps(rawQueries),
    brands: extractBrands(response, prompt.brand),
    actualUsd: usage.costUsd,
    receipt: {
      provider: 'anthropic',
      requestId,
      supplier,
      rawModel: model,
      ...usage,
    },
  }
}
