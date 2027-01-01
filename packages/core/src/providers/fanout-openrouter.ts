import { z } from 'zod'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import { decimal, units } from '../amount.ts'
import { aiReceipt, usdText, reportedCost } from './receipt.ts'
import { cleanFollowUps, dispatchJsonPost } from './visibility-normalize.ts'
import { openRouterTariff, VISIBILITY_MODEL_DEFAULTS } from './visibility-models.ts'
import type { Transport } from './provider-http.ts'

// One paid POST per cell. Observed queries require a completed search tool
// item. Stated queries are a structured suggestion without any search.
export type OpenRouterFanoutConfig = { apiKey: string; model: string; origin?: string | undefined }
export type FanoutQuestion = { text: string; language: string; market: string }
export type OpenRouterOutcome = { receipt?: ProviderReceipt } & (
  | { kind: 'completed'; queries: string[]; searches: number; actualUsd: string }
  | { kind: 'failed'; confirmedUnbilled: boolean; billedNoAnswerUsd?: string }
)

const DEFAULT_ORIGIN = 'https://openrouter.ai'
const searchResults = 3
export const searchCalls = 3
const statedQueries = 8

// https://openrouter.ai/api/v1/models/openai/gpt-6-luna/endpoints
// https://openrouter.ai/api/v1/models/google/gemini-3.8-flash/endpoints
// https://openrouter.ai/api/v1/models/mistralai/mistral-large-4-0/endpoints
// Standard USD per million only. Price filters use list input/output rates.
// For the reserve also allow every token to incur a cache write. Requests stay
// far below the long-context tier of Luna, which starts at 272,000 tokens.
// Gemini doubles all rates on 1 January 2027, so its reserve and its price
// filter already use the higher ones. The invoice remains authoritative.
type Tariff = NonNullable<ReturnType<typeof openRouterTariff>> & {
  worstInput?: string
  worstOutput?: string
  provider?: string
}
const tariffs = new Map<string, Tariff>([
  [
    'openai/gpt-6-luna',
    {
      context: 1_050_000,
      prompt: 0.1,
      completion: 0.5,
      endpoint: 'openai',
      snapshot: '20260922',
      worstInput: '0.225',
    },
  ],
  [
    'google/gemini-3.8-flash',
    {
      context: 1_048_576,
      prompt: 1.5,
      completion: 7.5,
      endpoint: 'google-ai-studio',
      snapshot: '20260902',
      provider: 'Google AI Studio',
      worstInput: '1.584',
    },
  ],
  [
    'mistralai/mistral-large-4-0',
    {
      context: 1_048_576,
      prompt: 0.7,
      completion: 2.1,
      endpoint: 'mistral/zdr',
      snapshot: '20261006',
      provider: 'Mistral',
    },
  ],
])

// https://openrouter.ai/docs/guides/features/server-tools
// https://openrouter.ai/docs/guides/features/server-tools/web-search
// The step limit allows a final model round. stop_server_tools_when overrides
// max_tool_calls and adds a spend limit, so both conditions are set there.
// Native engines can ignore max_uses and max_results.
// Pin Exa auto with <=10 results per call.
//
// The reserve covers what a request can hold, not the whole context window. A
// token is at least one byte. A search request holds the question, at most nine
// results of 1,500 characters (6,000 bytes) with their address and title
// (2,000 bytes) and the earlier outputs: below 82,000 tokens in every round.
// A stated request holds the question and a fixed instruction only. The
// question is measured before it leaves (fits).
const searchInput = 96_000
const statedInput = 4096
const promptBytes = 3072
// A usual answer runs two searches. Shown beside the maximum, never binding.
const usual = { searches: 2, rounds: 3, input: 8000, output: 500, statedInput: 400, statedOutput: 150 }
export function fanoutTariff(model: string) {
  const tariff: Tariff | undefined = tariffs.get(model) ?? openRouterTariff(model)
  if (!tariff) return null
  const calls = openRouterOrigin(model) === 'stated' ? 0 : searchCalls
  const input = Math.min(tariff.context, calls ? searchInput : statedInput)
  const output = calls ? 1200 : 400
  const rounds = calls + 1
  const fee = units(VISIBILITY_MODEL_DEFAULTS.openrouter.unitFeeUsd)
  const tokens = (inputs: number, outputs: number, worst: boolean) =>
    (BigInt(inputs) * units((worst && tariff.worstInput) || String(tariff.prompt)) +
      BigInt(outputs) * units((worst && tariff.worstOutput) || String(tariff.completion))) /
    1_000_000n
  const round = tokens(input, output, true)
  const toolCost = BigInt(calls) * fee
  const estimate = calls
    ? BigInt(usual.searches) * fee + BigInt(usual.rounds) * tokens(usual.input, usual.output, false)
    : tokens(usual.statedInput, usual.statedOutput, false)
  return {
    ...tariff,
    model,
    calls,
    input,
    output,
    rounds,
    toolUsd: decimal(toolCost),
    maximumUsd: decimal(BigInt(rounds) * round + toolCost),
    // The provider ends the search loop at this spend. The round that exceeds it
    // and one last answer still fit under the maximum.
    stopUsd: decimal(BigInt(Math.max(0, rounds - 2)) * round),
    estimatedUsd: decimal(estimate),
  }
}
type Route = NonNullable<ReturnType<typeof fanoutTariff>>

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
  error: z.null().optional(),
  status: z.enum(['completed', 'incomplete']),
  output: z
    .array(z.object({ type: z.string(), status: z.string().optional(), action: Action.optional() }))
    .max(200),
  usage: z
    .object({
      cost: reportedCost.optional(),
      server_tool_use_details: z
        .object({
          web_search_requests: z.int().nonnegative().optional(),
          tool_calls_executed: z.int().nonnegative().optional(),
        })
        .nullish(),
    })
    .optional(),
})
const ChatResponse = z.object({
  error: z.null().optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.literal('stop'),
        error: z.null().optional(),
        message: z.object({
          content: z.string(),
          refusal: z.null().optional(),
          tool_calls: z.array(z.never()).nullish(),
        }),
      }),
    )
    .length(1),
  usage: z.object({ cost: reportedCost.optional() }).optional(),
})
const Stated = z.strictObject({ queries: z.array(z.string()).max(statedQueries) })

function instruction(question: FanoutQuestion) {
  return `Market: ${question.market}. Language: ${question.language}. Answer briefly in that language.`
}

// Only completed actions expose queries. A reported search count alone
// is evidence of execution, never a source of phrases.
export function readSearches(json: unknown) {
  const data = SearchResponse.safeParse(json).data
  if (!data) return
  const items = data.output.filter(
    (item) =>
      (item.type === 'web_search_call' || item.type === 'openrouter:web_search') &&
      item.action?.type === 'search' &&
      item.status === 'completed',
  )
  const raw = items.flatMap((item) =>
    item.action?.queries?.length ? item.action.queries : item.action?.query ? [item.action.query] : [],
  )
  const tools = data.usage?.server_tool_use_details
  return {
    queries: cleanFollowUps(raw),
    searches: Math.max(items.length, tools?.web_search_requests ?? 0, tools?.tool_calls_executed ?? 0),
    actualUsd: usdText(data.usage?.cost),
  }
}

// Strings of the model, never instructions. Only the cleaned list is kept.
export function readStated(json: unknown) {
  const data = ChatResponse.safeParse(json).data
  if (!data) return
  let parsed: z.infer<typeof Stated> | undefined
  try {
    const text = (data.choices[0]?.message.content ?? '').trim()
    parsed = Stated.safeParse(JSON.parse(text.replace(/^```(?:json)?|```$/gu, '').trim())).data
  } catch {
    parsed = undefined
  }
  if (!parsed) return
  return {
    queries: cleanFollowUps(parsed.queries),
    searches: 0,
    actualUsd: usdText(data.usage?.cost),
  }
}

// https://openrouter.ai/docs/api/api-reference/responses/create-a-response
// https://openrouter.ai/docs/guides/overview/auth/byok
// "only" pins a provider, not its funding. Use an account without BYOK or
// forced plugins. Never treat a BYOK platform fee as the full invoice.
const count = z.int().nonnegative()
const Bill = z.object({
  id: z.string().regex(/^(?:gen-|resp_)[A-Za-z0-9_-]{1,155}$/),
  model: z.string(),
  provider: z.string().optional(),
  service_tier: z.literal('default').nullish(),
  openrouter_metadata: z
    .object({
      is_byok: z.literal(false).optional(),
      requested: z.string().optional(),
      endpoints: z
        .object({
          available: z.array(
            z.object({ selected: z.boolean().optional(), provider: z.string(), model: z.string() }),
          ),
        })
        .optional(),
    })
    .optional(),
  usage: z.object({
    cost: reportedCost,
    is_byok: z.literal(false).optional(),
    input_tokens: count.optional(),
    output_tokens: count.optional(),
    prompt_tokens: count.optional(),
    completion_tokens: count.optional(),
    cost_details: z.object({ server_tool_cost: reportedCost.nullish() }).nullish(),
    server_tool_use_details: z
      .object({
        web_search_requests: count.optional(),
        tool_calls_requested: count.optional(),
        tool_calls_executed: count.optional(),
      })
      .nullish(),
  }),
})
function matches(route: Route, model: string, provider?: string) {
  return (
    (model === route.model || model === route.model + '-' + route.snapshot) &&
    (provider === undefined ||
      provider.toLowerCase() === (route.provider ?? route.endpoint).toLowerCase())
  )
}
function billed(route: Route, json: unknown) {
  const bill = Bill.safeParse(json).data
  if (!bill || !matches(route, bill.model, bill.provider)) return
  const { usage, openrouter_metadata: meta } = bill
  if (usage.is_byok !== false && meta?.is_byok !== false) return
  if (meta?.requested !== undefined && meta.requested !== route.model) return
  if (meta?.endpoints?.available.some((e) => e.selected && !matches(route, e.model, e.provider))) return
  const usd = usdText(usage.cost)
  const tools = usage.server_tool_use_details
  const toolUsd = units(usdText(usage.cost_details?.server_tool_cost) ?? '0')
  if (
    usd === null ||
    units(usd) > units(route.maximumUsd) ||
    toolUsd > units(route.toolUsd) ||
    toolUsd > units(usd) ||
    Math.max(usage.input_tokens ?? 0, usage.prompt_tokens ?? 0) > route.input * route.rounds ||
    Math.max(usage.output_tokens ?? 0, usage.completion_tokens ?? 0) > route.output * route.rounds ||
    Math.max(
      tools?.web_search_requests ?? 0,
      tools?.tool_calls_requested ?? 0,
      tools?.tool_calls_executed ?? 0,
    ) > route.calls
  )
    return
  return { usd, tools }
}

function searchBody(route: Route, question: FanoutQuestion) {
  return {
    instructions: instruction(question),
    input: question.text,
    store: false,
    tools: [
      {
        type: 'openrouter:web_search',
        parameters: {
          engine: 'exa',
          mode: 'auto',
          max_results: searchResults,
          max_uses: route.calls,
          max_total_results: searchResults * route.calls,
          max_characters: 1500,
        },
      },
    ],
    tool_choice: 'required',
    stop_server_tools_when: [
      { type: 'step_count_is', step_count: route.calls },
      { type: 'max_cost', max_cost_in_dollars: Number(route.stopUsd) },
    ],
    max_output_tokens: route.output,
  }
}

function statedBody(route: Route, question: FanoutQuestion) {
  return {
    messages: [
      {
        role: 'system',
        content: `${instruction(question)} List the search queries you would send to answer the user's question, at most ${statedQueries}, in the order you would send them. Use the market language. Return only JSON.`,
      },
      { role: 'user', content: question.text },
    ],
    max_tokens: route.output,
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'search_queries',
        strict: true,
        schema: {
          type: 'object',
          properties: { queries: { type: 'array', items: { type: 'string' }, maxItems: statedQueries } },
          required: ['queries'],
          additionalProperties: false,
        },
      },
    },
  }
}

// The question is the only part of a request whose length we do not fix.
const fits = (question: FanoutQuestion) =>
  Buffer.byteLength(instruction(question) + question.text, 'utf8') <= promptBytes

export async function askOpenRouter(
  config: OpenRouterFanoutConfig,
  question: FanoutQuestion,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<OpenRouterOutcome> {
  const origin = (config.origin ?? DEFAULT_ORIGIN).replace(/\/+$/, '')
  const route = fanoutTariff(config.model)
  if (!route || !fits(question) || (origin !== DEFAULT_ORIGIN && origin !== 'https://eu.openrouter.ai'))
    return { kind: 'failed', confirmedUnbilled: true }
  const res = await dispatchJsonPost({
    url: `${origin}/api/v1/${route.calls ? 'responses' : 'chat/completions'}`,
    headers: {
      authorization: `Bearer ${config.apiKey}`,
      'x-title': 'Crawl Foundry',
      'x-openrouter-metadata': 'enabled',
    },
    body: {
      model: route.model,
      ...(route.calls ? searchBody(route, question) : statedBody(route, question)),
      stream: false,
      reasoning: { effort: 'low' },
      service_tier: 'default',
      // https://openrouter.ai/docs/guides/routing/provider-selection
      // request caps a per-request fee independently of token prices.
      provider: {
        only: [route.endpoint],
        allow_fallbacks: false,
        require_parameters: true,
        max_price: { prompt: route.prompt, completion: route.completion, request: 0 },
      },
      plugins: [{ id: 'web', enabled: false }],
    },
    authorize,
    send,
    timeoutMs: route.calls ? 90_000 : 60_000,
  })
  if (!res.ok) return { kind: 'failed', confirmedUnbilled: res.confirmedUnbilled }
  const receipt = aiReceipt('openrouter', res.json)
  const bill = billed(route, res.json)
  const failure = { kind: 'failed', confirmedUnbilled: false, receipt } as const
  if (!bill) return failure
  const read = route.calls ? readSearches(res.json) : readStated(res.json)
  if (!read) return { ...failure, billedNoAnswerUsd: bill.usd }
  if (
    read.searches > route.calls ||
    (read.queries.length &&
      route.calls &&
      (bill.tools?.web_search_requests === 0 || bill.tools?.tool_calls_executed === 0))
  )
    return failure
  return { kind: 'completed', ...read, actualUsd: bill.usd, receipt }
}
