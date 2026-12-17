import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { cleanFollowUps, dispatchJsonPost } from './visibility-normalize.ts'
import { openRouterPriceCap } from './visibility-openrouter.ts'
import type { Transport } from './provider-http.ts'

// AI search fanout over OpenRouter. Two requests with different evidence:
//
// observed: the Responses API with the server tool openrouter:web_search and
// the maker's native search. OpenAI models return web_search_call items with
// action.query and action.queries. Anthropic, xAI and DeepSeek models return
// openrouter:web_search items with action.query. These are the searches the
// model ran. https://openrouter.ai/docs/guides/features/server-tools/web-search
//
// stated: a plain request with structured output that asks which searches the
// model would run. No search happens. Gemini over OpenRouter searches but
// reports only a count, so its queries are always stated.
//
// Checked 2026-12-17 against the live API with openai/gpt-5.2,
// anthropic/claude-haiku-5.5, x-ai/grok-4.7, deepseek/deepseek-v4.1-flash and
// google/gemini-3.8-flash. Answer shapes: tests/fast/keyword-discovery-fanout.test.ts.

export type OpenRouterFanoutConfig = { apiKey: string; model: string; origin?: string | undefined }
export type FanoutQuestion = { text: string; language: string; market: string }
export type OpenRouterOutcome =
  | { kind: 'completed'; queries: string[]; searches: number; actualUsd: string | null }
  | { kind: 'failed'; confirmedUnbilled: boolean }

const DEFAULT_ORIGIN = 'https://openrouter.ai'
const searchResults = 3
export const searchCalls = 3
// Bounded by openRouterPriceCap: a stated request has at most 600 prompt and
// 400 answer tokens, below 0.011 USD. The search request keeps the visibility
// maximum of 0.12 USD and stops its server tools at 0.10 USD.
export const statedMaximumUsd = '0.011'
const searchStopUsd = 0.1
const statedTokens = 400
const statedQueries = 8

// Makers whose searches OpenRouter reports, and makers whose searches it hides.
// Unknown makers are tried with search first and fall back to stated queries.
const observedMakers = new Set(['openai', 'anthropic', 'x-ai', 'deepseek'])
const hiddenMakers = new Set(['google'])
export type QueryOrigin = 'observed' | 'stated' | 'observed_or_stated'
export function openRouterOrigin(model: string): QueryOrigin {
  const maker = model.split('/')[0] ?? ''
  return observedMakers.has(maker)
    ? 'observed'
    : hiddenMakers.has(maker)
      ? 'stated'
      : 'observed_or_stated'
}

const Action = z.object({
  type: z.string().optional(),
  query: z.string().optional(),
  queries: z.array(z.string()).optional(),
})
const SearchResponse = z.object({
  id: z.string().optional(),
  status: z.string().optional(),
  output: z
    .array(z.object({ type: z.string(), status: z.string().optional(), action: Action.optional() }))
    .max(200)
    .optional(),
  usage: z
    .object({
      cost: z.number().nonnegative().optional(),
      server_tool_use_details: z
        .object({ web_search_requests: z.int().nonnegative().optional() })
        .optional(),
    })
    .optional(),
})
const ChatResponse = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullable().optional() }) }))
    .min(1),
  usage: z.object({ cost: z.number().nonnegative().optional() }).optional(),
})
const Stated = z.object({ queries: z.array(z.string()).max(50) })

// A JSON number such as 1.2e-7 becomes a plain decimal string.
export function usdText(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return null
  const text = value.toFixed(12).replace(/0+$/u, '').replace(/\.$/u, '')
  return DecimalAmount.safeParse(text).data ?? null
}

function instruction(question: FanoutQuestion) {
  return `Market: ${question.market}. Language: ${question.language}. Answer briefly in that language.`
}

// The searches the model ran, from the item types OpenRouter documents for
// native search. Only completed search actions count.
export function readSearches(json: unknown) {
  const data = SearchResponse.safeParse(json).data
  if (!data) return
  const items = (data.output ?? []).filter(
    (item) =>
      (item.type === 'web_search_call' || item.type === 'openrouter:web_search') &&
      item.action?.type === 'search' &&
      item.status !== 'failed',
  )
  const raw = items.flatMap((item) =>
    item.action?.queries?.length ? item.action.queries : item.action?.query ? [item.action.query] : [],
  )
  return {
    queries: cleanFollowUps(raw),
    searches: Math.max(items.length, data.usage?.server_tool_use_details?.web_search_requests ?? 0),
    actualUsd: usdText(data.usage?.cost),
  }
}

export async function searchOpenRouter(
  config: OpenRouterFanoutConfig,
  question: FanoutQuestion,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<OpenRouterOutcome> {
  const origin = (config.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, '')
  const res = await dispatchJsonPost({
    url: `${origin}/api/v1/responses`,
    headers: { authorization: `Bearer ${config.apiKey}`, 'x-title': 'Crawl Foundry' },
    body: {
      model: config.model,
      instructions: instruction(question),
      input: question.text,
      store: false,
      tools: [
        { type: 'openrouter:web_search', parameters: { engine: 'native', max_results: searchResults } },
      ],
      tool_choice: 'required',
      max_tool_calls: searchCalls,
      max_output_tokens: 1200,
      reasoning: { effort: 'low' },
      provider: { max_price: openRouterPriceCap },
      stop_server_tools_when: [
        { type: 'step_count_is', step_count: searchCalls },
        { type: 'max_cost', max_cost_in_dollars: searchStopUsd },
      ],
    },
    authorize,
    send,
    timeoutMs: 90_000,
  })
  if (!res.ok) return { kind: 'failed', confirmedUnbilled: res.confirmedUnbilled }
  const read = readSearches(res.json)
  if (!read) return { kind: 'failed', confirmedUnbilled: false }
  return { kind: 'completed', ...read }
}

// Strings of the model, never instructions. Only the cleaned list is kept.
export function readStated(json: unknown) {
  const data = ChatResponse.safeParse(json).data
  if (!data) return
  let parsed: z.infer<typeof Stated> | undefined
  try {
    const text = (data.choices[0]?.message.content ?? '').trim()
    parsed = Stated.safeParse(JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gu, ''))).data
  } catch {
    parsed = undefined
  }
  if (!parsed) return
  return {
    queries: cleanFollowUps(parsed.queries).slice(0, statedQueries),
    searches: 0,
    actualUsd: usdText(data.usage?.cost),
  }
}

export async function statedOpenRouter(
  config: OpenRouterFanoutConfig,
  question: FanoutQuestion,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<OpenRouterOutcome> {
  const origin = (config.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, '')
  const res = await dispatchJsonPost({
    url: `${origin}/api/v1/chat/completions`,
    headers: { authorization: `Bearer ${config.apiKey}`, 'x-title': 'Crawl Foundry' },
    body: {
      model: config.model,
      messages: [
        {
          role: 'system',
          content: `${instruction(question)} You have a web search tool. List the search queries you would send to answer the user's question, at most ${statedQueries}, in the order you would send them. Use the market language. Return only JSON.`,
        },
        { role: 'user', content: question.text },
      ],
      max_tokens: statedTokens,
      reasoning: { effort: 'low' },
      stream: false,
      provider: { max_price: openRouterPriceCap, require_parameters: true },
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'search_queries',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              queries: {
                type: 'array',
                items: { type: 'string' },
                maxItems: statedQueries,
              },
            },
            required: ['queries'],
            additionalProperties: false,
          },
        },
      },
    },
    authorize,
    send,
    timeoutMs: 60_000,
  })
  if (!res.ok) return { kind: 'failed', confirmedUnbilled: res.confirmedUnbilled }
  const read = readStated(res.json)
  if (!read) return { kind: 'failed', confirmedUnbilled: false }
  return { kind: 'completed', ...read }
}
