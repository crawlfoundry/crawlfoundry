import { z } from 'zod'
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

export const GeminiVisibilityConfig = z.strictObject({
  apiKey: z.string().min(16).max(512),
  model: ModelId.optional(),
  webSearch: z.boolean().optional(),
  maxOutputTokens: z.int().min(128).max(8192).optional(),
  origin: z.url().optional(),
  eurPerUsd: z.string().optional(),
  simulated: z.boolean().optional(),
})
export type GeminiVisibilityConfig = z.infer<typeof GeminiVisibilityConfig>

const DEFAULT_ORIGIN = 'https://generativelanguage.googleapis.com'

const ResponseSchema = z.object({
  responseId: z.string().optional(),
  modelVersion: z.string().optional(),
  candidates: z
    .array(
      z.object({
        finishReason: z.string().optional(),
        content: z
          .object({
            parts: z.array(z.object({ text: z.string().optional() })).optional(),
          })
          .optional(),
        groundingMetadata: z
          .object({
            webSearchQueries: z.array(z.string()).optional(),
            groundingChunks: z
              .array(
                z.object({
                  web: z.object({ uri: z.string().optional(), title: z.string().optional() }).optional(),
                }),
              )
              .optional(),
            groundingSupports: z
              .array(
                z.object({
                  groundingChunkIndices: z.array(z.int().nonnegative()).optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  usageMetadata: z
    .object({
      promptTokenCount: z.int().nonnegative().optional(),
      cachedContentTokenCount: z.int().nonnegative().optional(),
      candidatesTokenCount: z.int().nonnegative().optional(),
      toolUsePromptTokenCount: z.int().nonnegative().optional(),
    })
    .optional(),
})

export async function askGeminiVisibility(
  config: GeminiVisibilityConfig,
  prompt: Prompt,
  requestId: string,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<ProviderOutcome> {
  const spec = VISIBILITY_MODEL_DEFAULTS.gemini
  const model = config.model ?? spec.defaultModel
  const webSearch = config.webSearch ?? spec.webSearch
  const maxOutputTokens = config.maxOutputTokens ?? spec.outputTokens
  const origin = (config.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, '')

  if (config.simulated) {
    const response = cleanResponseText(
      `[Simulated ${model}] ${prompt.brand} summary for ${prompt.market} (${prompt.language}).`,
    )
    return {
      kind: 'completed',
      provider: 'gemini',
      model,
      response,
      citations: ['https://ai.google.dev/gemini-api/docs'],
      sources: ['https://blog.google/technology/ai'],
      followUps: [],
      brands: extractBrands(response, prompt.brand),
      actualUsd: spec.estimatedUsd,
      receipt: { provider: 'gemini', requestId, model, simulated: true, costUsd: spec.estimatedUsd },
    }
  }

  const body = {
    systemInstruction: { parts: [{ text: safePromptInstruction(prompt) }] },
    contents: [{ role: 'user', parts: [{ text: prompt.text }] }],
    ...(webSearch ? { tools: [{ google_search: {} }] } : {}),
    generationConfig: { maxOutputTokens },
  }

  const res = await dispatchJsonPost({
    url: `${origin}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: {
      'x-goog-api-key': config.apiKey,
      'x-client-request-id': requestId,
    },
    body,
    authorize,
    send,
    timeoutMs: 60_000,
  })
  if (!res.ok) return { kind: 'failed', ...res }

  const parsed = ResponseSchema.safeParse(res.json)
  const candidate = parsed.success ? parsed.data.candidates?.[0] : undefined
  if (!parsed.success || !candidate) {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'gemini', requestId },
    }
  }

  const joined = (candidate.content?.parts ?? [])
    .map((p) => p.text ?? '')
    .join('\n')
    .trim()
  if (!joined) {
    return {
      kind: 'failed',
      issue: 'invalid',
      confirmedUnbilled: false,
      receipt: { provider: 'gemini', requestId, responseId: parsed.data.responseId },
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
      receipt: { provider: 'gemini', requestId, responseId: parsed.data.responseId },
    }
  }

  const grounding = candidate.groundingMetadata
  const chunks = grounding?.groundingChunks ?? []
  const supportedIndices = new Set<number>()
  for (const support of grounding?.groundingSupports ?? []) {
    for (const idx of support.groundingChunkIndices ?? []) supportedIndices.add(idx)
  }

  const rawCitations: string[] = []
  const rawSources: string[] = []
  chunks.forEach((chunk, index) => {
    const uri = chunk.web?.uri
    if (!uri) return
    if (supportedIndices.size === 0 || supportedIndices.has(index)) rawCitations.push(uri)
    else rawSources.push(uri)
  })
  const { citations, sources } = partitionLinks(rawCitations, rawSources)
  const searchQueries = grounding?.webSearchQueries?.filter((q) => q.trim().length > 0) ?? []

  const usage = parsed.data.usageMetadata
  const actualUsd = computeUsageUsd('gemini', parsed.data.modelVersion ?? model, {
    inputTokens: (usage?.promptTokenCount ?? 0) + (usage?.toolUsePromptTokenCount ?? 0),
    cachedInputTokens: usage?.cachedContentTokenCount ?? 0,
    outputTokens: usage?.candidatesTokenCount ?? 0,
    searchCalls: searchQueries.length,
  })

  return {
    kind: 'completed',
    provider: 'gemini',
    model,
    response,
    citations,
    sources,
    followUps: cleanFollowUps(searchQueries),
    brands: extractBrands(response, prompt.brand),
    actualUsd,
    receipt: {
      provider: 'gemini',
      requestId,
      responseId: parsed.data.responseId ?? null,
      rawModel: parsed.data.modelVersion ?? model,
      searchCalls: searchQueries.length,
      inputTokens: usage?.promptTokenCount ?? 0,
      outputTokens: usage?.candidatesTokenCount ?? 0,
      costUsd: actualUsd,
    },
  }
}
