import { z } from 'zod'
import { aiReceipt } from './receipt.ts'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import { ModelId, VISIBILITY_MODEL_DEFAULTS } from './visibility-models.ts'
import { contextLimit, visibilityMaximumUsd } from './visibility-limits.ts'
import { units } from '../amount.ts'
import {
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
      tool_calls_details: z.record(z.string(), z.never()).nullish(),
      cost: z
        .object({
          currency: z.literal('USD').optional(),
          tool_calls_cost: z.literal(0).nullish(),
          tool_calls_cost_details: z.record(z.string(), z.never()).nullish(),
          total_cost: z.union([z.number(), z.string()]).optional(),
        })
        .optional(),
    })
    .optional(),
})

// Historical search responses may contain multiple result sets for a single
// invocation. They are useful for attribution, never for inferring charges.
export function readPerplexityOutput(data: z.infer<typeof ResponseSchema>) {
  const textParts: string[] = []
  const searchEntries: z.infer<typeof SearchResult>[] = [...(data.search_results ?? [])]

  for (const item of data.output ?? []) {
    if (item.type === 'search_results') {
      for (const r of item.results ?? []) searchEntries.push(r)
    } else if (item.type === 'message') {
      for (const c of item.content ?? []) {
        if (typeof c.text === 'string' && c.text) textParts.push(c.text)
      }
    }
  }

  const joined = textParts.join('\n').trim() || data.output_text?.trim() || ''
  const response = cleanResponseText(joined)
  const citedIds = new Set(Array.from(response.matchAll(/\[(\d{1,2})\]/gu)).map((m) => m[1]))
  const rawCitations: string[] = [...(data.citations ?? [])]
  const rawSources: string[] = []
  searchEntries.forEach((entry, index) => {
    const id = entry.id !== undefined ? String(entry.id) : String(index + 1)
    if (citedIds.size === 0 || citedIds.has(id)) rawCitations.push(entry.url)
    else rawSources.push(entry.url)
  })
  return { response, ...partitionLinks(rawCitations, rawSources) }
}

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

  const maximumUsd = visibilityMaximumUsd('perplexity', model, maxOutputTokens, webSearch, config)
  if (!maximumUsd) return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
  const body = {
    model,
    instructions: safePromptInstruction(prompt),
    input: prompt.text,
    max_output_tokens: maxOutputTokens,
    max_steps: 1,
    service_tier: 'default',
    tools: [],
    tool_choice: 'none',
    multi_agent: { enabled: false },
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

  const supplier = aiReceipt('perplexity', res.json)
  const parsed = ResponseSchema.safeParse(res.json)
  if (!parsed.success) {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'perplexity', requestId, supplier },
    }
  }
  const data = parsed.data
  if (
    data.status !== 'completed' ||
    data.model !== model ||
    !supplier.hash ||
    data.usage?.cost?.currency !== 'USD' ||
    supplier.usd === null ||
    units(supplier.usd) > units(maximumUsd) ||
    (data.usage.input_tokens ?? 0) > contextLimit ||
    (data.usage.output_tokens ?? 0) > maxOutputTokens ||
    data.search_results?.length ||
    data.output?.some((item) => item.type !== 'message' && item.type !== 'reasoning')
  ) {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'perplexity', requestId, supplier, status: data.status },
    }
  }

  let output
  try {
    output = readPerplexityOutput(data)
  } catch {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'perplexity', requestId, supplier },
    }
  }

  return {
    kind: 'completed',
    provider: 'perplexity',
    model,
    ...output,
    followUps: [],
    brands: extractBrands(output.response, prompt.brand),
    actualUsd: supplier.usd,
    receipt: {
      provider: 'perplexity',
      requestId,
      supplier,
      rawModel: model,
      inputTokens: data.usage.input_tokens,
      outputTokens: data.usage.output_tokens,
      costBasis: 'reported',
      costUsd: supplier.usd,
    },
  }
}
