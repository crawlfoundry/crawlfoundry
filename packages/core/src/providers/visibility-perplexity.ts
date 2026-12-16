import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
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

export const PerplexityVisibilityConfig = z.strictObject({
  apiKey: z.string().min(16).max(512),
  model: ModelId.optional(),
  preset: z.enum(['fast', 'low', 'medium', 'high', 'xhigh', 'ultra']).optional(),
  webSearch: z.boolean().optional(),
  maxOutputTokens: z.int().min(128).max(8192).optional(),
  origin: z.url().optional(),
  eurPerUsd: z.string().optional(),
  simulated: z.boolean().optional(),
})
export type PerplexityVisibilityConfig = z.infer<typeof PerplexityVisibilityConfig>

const DEFAULT_ORIGIN = 'https://api.perplexity.ai'

const SearchResult = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  url: z.string(),
  title: z.string().optional(),
})

const ResponseSchema = z.object({
  id: z.string().optional(),
  model: z.string().optional(),
  status: z.string().optional(),
  output_text: z.string().optional(),
  citations: z.array(z.string()).optional(),
  search_results: z.array(SearchResult).optional(),
  output: z
    .array(
      z.object({
        type: z.string(),
        results: z.array(SearchResult).optional(),
        content: z
          .array(
            z.object({
              type: z.string(),
              text: z.string().optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
  usage: z
    .object({
      input_tokens: z.int().nonnegative().optional(),
      output_tokens: z.int().nonnegative().optional(),
      cost: z
        .object({
          currency: z.string().optional(),
          total_cost: z.union([z.number(), z.string()]).optional(),
        })
        .optional(),
    })
    .optional(),
})

export async function askPerplexityVisibility(
  config: PerplexityVisibilityConfig,
  prompt: Prompt,
  requestId: string,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<ProviderOutcome> {
  const spec = VISIBILITY_MODEL_DEFAULTS.perplexity
  const model = config.model ?? spec.defaultModel
  const webSearch = config.webSearch ?? spec.webSearch
  const maxOutputTokens = config.maxOutputTokens ?? spec.outputTokens
  const origin = (config.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, '')

  if (config.simulated) {
    const response = cleanResponseText(
      `[Simulated ${model}] ${prompt.brand} findings for ${prompt.market} (${prompt.language}) [1].`,
    )
    return {
      kind: 'completed',
      provider: 'perplexity',
      model,
      response,
      citations: ['https://docs.perplexity.ai/docs/agent-api'],
      sources: [],
      followUps: [],
      brands: extractBrands(response, prompt.brand),
      actualUsd: spec.estimatedUsd,
      receipt: { provider: 'perplexity', requestId, model, simulated: true, costUsd: spec.estimatedUsd },
    }
  }

  const body = {
    model,
    ...(config.preset ? { preset: config.preset } : {}),
    instructions: safePromptInstruction(prompt),
    input: prompt.text,
    max_output_tokens: maxOutputTokens,
    ...(webSearch ? { tools: [{ type: 'web_search' }] } : {}),
  }

  const res = await dispatchJsonPost({
    url: `${origin}/v1/agent`,
    headers: {
      authorization: `Bearer ${config.apiKey}`,
      'x-client-request-id': requestId,
    },
    body,
    authorize,
    send,
    timeoutMs: 60_000,
  })
  if (!res.ok) return { kind: 'failed', ...res }

  const parsed = ResponseSchema.safeParse(res.json)
  if (!parsed.success) {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'perplexity', requestId },
    }
  }
  const data = parsed.data
  if (data.status && data.status !== 'completed') {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'perplexity', requestId, responseId: data.id, status: data.status },
    }
  }

  const textParts: string[] = []
  const searchEntries: z.infer<typeof SearchResult>[] = [...(data.search_results ?? [])]
  let searchInvocations = 0

  for (const item of data.output ?? []) {
    if (item.type === 'search_results') {
      searchInvocations++
      for (const r of item.results ?? []) searchEntries.push(r)
    } else if (item.type === 'message') {
      for (const c of item.content ?? []) {
        if (typeof c.text === 'string' && c.text) textParts.push(c.text)
      }
    }
  }

  const joined = textParts.join('\n').trim() || data.output_text?.trim() || ''
  if (!joined) {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'perplexity', requestId, responseId: data.id },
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
      receipt: { provider: 'perplexity', requestId, responseId: data.id },
    }
  }

  // Perplexity marks citations inline with [1], [2], ... referencing search result IDs/indices.
  const citedIds = new Set(Array.from(response.matchAll(/\[(\d{1,2})\]/gu)).map((m) => m[1]))
  const rawCitations: string[] = [...(data.citations ?? [])]
  const rawSources: string[] = []
  searchEntries.forEach((entry, index) => {
    const id = entry.id !== undefined ? String(entry.id) : String(index + 1)
    if (citedIds.size === 0 || citedIds.has(id)) rawCitations.push(entry.url)
    else rawSources.push(entry.url)
  })
  const { citations, sources } = partitionLinks(rawCitations, rawSources)

  let actualUsd: string
  const metered =
    data.usage?.cost?.total_cost !== undefined
      ? DecimalAmount.safeParse(String(data.usage.cost.total_cost))
      : null
  if (metered?.success) {
    actualUsd = metered.data
  } else {
    actualUsd = computeUsageUsd('perplexity', data.model ?? model, {
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
      searchCalls: Math.max(webSearch ? 1 : 0, searchInvocations),
    })
  }

  return {
    kind: 'completed',
    provider: 'perplexity',
    model,
    response,
    citations,
    sources,
    followUps: cleanFollowUps([]),
    brands: extractBrands(response, prompt.brand),
    actualUsd,
    receipt: {
      provider: 'perplexity',
      requestId,
      responseId: data.id ?? null,
      rawModel: data.model ?? model,
      searchInvocations,
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
      costUsd: actualUsd,
    },
  }
}
