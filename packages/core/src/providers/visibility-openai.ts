import { z } from 'zod'
import { aiReceipt } from './receipt.ts'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import {
  type StoredTariff,
  type WithTariffs,
  ModelId,
  modelSettings,
  computeUsageUsd,
  openAiInputLimit,
  openAiMaximumUsd,
} from './visibility-models.ts'
import {
  cleanResponseText,
  dispatchJsonPost,
  extractBrands,
  invalidAnswer,
  normalizeAnswer,
  safePromptInstruction,
  type ProviderOutcome,
} from './visibility-normalize.ts'
import type { Transport } from './provider-http.ts'

export const OpenAiVisibilityConfig = z.strictObject({
  apiKey: z.string().min(16).max(512),
  model: ModelId.optional(),
  webSearch: z.boolean().optional(),
  maxOutputTokens: z.int().min(128).max(8192).optional(),
  origin: z.url().optional(),
  eurPerUsd: z.string().optional(),
  simulated: z.boolean().optional(),
  // Keyword discovery needs a search to observe. Visibility checks let the model choose.
  forceSearch: z.boolean().optional(),
})
export type OpenAiVisibilityConfig = z.infer<typeof OpenAiVisibilityConfig>

const DEFAULT_ORIGIN = 'https://api.openai.com'

const ResponseSchema = z.object({
  id: z.string().optional(),
  model: z.string().optional(),
  status: z.string().optional(),
  service_tier: z.string().optional(),
  output_text: z.string().optional(),
  output: z
    .array(
      z.object({
        type: z.string(),
        action: z
          .object({
            type: z.string().optional(),
            query: z.string().optional(),
            queries: z.array(z.string()).optional(),
            sources: z.array(z.object({ url: z.string(), title: z.string().optional() })).optional(),
          })
          .optional(),
        content: z
          .array(
            z.object({
              type: z.string(),
              text: z.string().optional(),
              annotations: z
                .array(
                  z.object({
                    type: z.string(),
                    url: z.string().optional(),
                    url_citation: z.object({ url: z.string() }).optional(),
                  }),
                )
                .optional(),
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
      input_tokens_details: z
        .object({
          cached_tokens: z.int().nonnegative().optional(),
          cache_write_tokens: z.int().nonnegative().optional(),
        })
        .optional(),
    })
    .optional(),
})

function readOutput(data: z.infer<typeof ResponseSchema>) {
  const textParts: string[] = []
  const rawCitations: string[] = []
  const rawSources: string[] = []
  const rawQueries: string[] = []
  let searchCalls = 0

  for (const item of data.output ?? []) {
    if (item.type === 'web_search_call') {
      searchCalls++
      if (item.action?.query) rawQueries.push(item.action.query)
      if (item.action?.queries) rawQueries.push(...item.action.queries)
      for (const s of item.action?.sources ?? []) rawSources.push(s.url)
    } else if (item.type === 'message') {
      for (const c of item.content ?? []) {
        if (typeof c.text === 'string' && c.text) textParts.push(c.text)
        for (const a of c.annotations ?? []) {
          if (a.type === 'url_citation') {
            if (a.url) rawCitations.push(a.url)
            else if (a.url_citation?.url) rawCitations.push(a.url_citation.url)
          }
        }
      }
    }
  }

  const joined = textParts.join('\n').trim() || data.output_text?.trim() || ''
  return { joined, rawCitations, rawSources, rawQueries, searchCalls }
}

function readUsage(
  tariff: StoredTariff | undefined,
  usage: z.infer<typeof ResponseSchema>['usage'] = {},
  model: string,
  maxOutputTokens: number,
  webSearch: boolean,
  searchCalls: number,
) {
  const inputTokens = usage.input_tokens
  const outputTokens = usage.output_tokens
  const cachedInputTokens = usage.input_tokens_details?.cached_tokens ?? 0
  const cacheWriteTokens = usage.input_tokens_details?.cache_write_tokens ?? 0
  if (
    searchCalls > (webSearch ? 1 : 0) ||
    (inputTokens ?? 0) > openAiInputLimit(webSearch) ||
    (outputTokens ?? 0) > maxOutputTokens ||
    cachedInputTokens + cacheWriteTokens > (inputTokens ?? 0)
  )
    return null

  const costUsd =
    inputTokens === undefined || outputTokens === undefined
      ? null
      : computeUsageUsd(
          'openai',
          model,
          {
            inputTokens,
            cachedInputTokens,
            cacheWriteTokens,
            outputTokens,
            searchCalls,
          },
          tariff,
        )
  return { searchCalls, inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens, costUsd }
}

export async function askOpenAiVisibility(
  config: OpenAiVisibilityConfig & WithTariffs,
  prompt: Prompt,
  requestId: string,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<ProviderOutcome> {
  const { spec, model, webSearch, outputTokens: maxOutputTokens } = modelSettings('openai', config)
  const origin = (config.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, '')

  if (config.simulated) {
    const response = cleanResponseText(
      `[Simulated ${model}] ${prompt.brand} overview for ${prompt.market} (${prompt.language}).`,
    )
    return {
      kind: 'completed',
      provider: 'openai',
      model,
      response,
      citations: ['https://openai.com/research'],
      sources: ['https://platform.openai.com/docs'],
      followUps: [],
      brands: extractBrands(response, prompt.brand),
      actualUsd: spec.estimatedUsd,
      receipt: {
        provider: 'openai',
        requestId,
        model,
        simulated: true,
        costUsd: spec.estimatedUsd,
      },
    }
  }

  if (!openAiMaximumUsd(model, maxOutputTokens, webSearch, config.tariffs?.[model])) {
    return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
  }
  const body = {
    model,
    store: false,
    service_tier: 'default',
    instructions: safePromptInstruction(prompt),
    input: prompt.text,
    max_output_tokens: maxOutputTokens,
    ...(webSearch
      ? {
          max_tool_calls: 1,
          tools: [
            {
              type: 'web_search',
              user_location: { type: 'approximate', country: prompt.market },
            },
          ],
          include: ['web_search_call.action.sources'],
          ...(config.forceSearch ? { tool_choice: 'required' } : {}),
        }
      : {}),
  }

  const res = await dispatchJsonPost({
    directAi: true,
    url: `${origin}/v1/responses`,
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

  const receipt = {
    provider: 'openai',
    requestId,
    supplier: aiReceipt('openai', res.json),
  } as const
  const parsed = ResponseSchema.safeParse(res.json)
  if (!parsed.success) return invalidAnswer(receipt)
  const data = parsed.data
  if (data.status && data.status !== 'completed')
    return invalidAnswer({ ...receipt, status: data.status })

  const output = readOutput(data)
  const usedModel = data.model ?? model
  const usage = readUsage(
    config.tariffs?.[model],
    data.usage,
    model,
    maxOutputTokens,
    webSearch,
    output.searchCalls,
  )
  if (
    !usage ||
    (usedModel !== model &&
      !(
        usedModel.startsWith(model + '-') &&
        /^\d{4}-\d{2}-\d{2}$/.test(usedModel.slice(model.length + 1))
      )) ||
    (data.service_tier != null && data.service_tier !== 'default')
  )
    return invalidAnswer(receipt)
  const answer = normalizeAnswer(prompt.brand, output)
  if (!answer) return invalidAnswer(receipt)
  return {
    kind: 'completed',
    provider: receipt.provider,
    model,
    ...answer,
    actualUsd: usage.costUsd,
    receipt: { ...receipt, rawModel: usedModel, ...usage },
  }
}
