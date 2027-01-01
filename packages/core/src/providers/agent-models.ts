import { z } from 'zod'
import { fallbackPlatformModels } from '@crawlfoundry/contracts/agent-contract'
import type { AgentModelCatalog, AgentModelPrice } from '@crawlfoundry/contracts/agent-model-catalog'
import type {
  AgentId,
  Assignment,
  AvailableModel,
  ChosenBy,
  ModelPolicy,
  ModelProvider,
} from '@crawlfoundry/contracts/agents'
import type { AgentStartReason } from '@crawlfoundry/contracts/reasons'
import { units } from '../amount.ts'
import { ratesAt, usedRequestUsd } from '../agent-model-catalog.ts'
import { quotePrice, usdCostCents } from '../pricing.ts'
import type { InstallationProfile } from '../provider-settings.ts'
import { aiReceipt, reportedCost } from './receipt.ts'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import type { Transport } from './provider-http.ts'
import { computeUsageUsd, hasTokenRates } from './visibility-models.ts'
import { dispatchJsonPost, type AiRefusal } from './visibility-normalize.ts'

// Chat with tools for the Crawl Foundry agent (ADR 0012, decision 6). Our own
// agent calls models through the installation's OpenRouter setting only. The
// operator spend is metered per call like every other AI request. Direct
// Anthropic, Perplexity and Gemini keys are never used here. AI plans of
// users run only inside the vendor CLIs (phase C) and are never reachable.

export { fallbackPlatformModels as platformModels }
export const defaultAgentModel = fallbackPlatformModels[0].model
export const platformProvider = 'crawlfoundry' as const satisfies ModelProvider
const platform = (model: string) => fallbackPlatformModels.find((m) => m.model === model)
export function modelLabel(model: string) {
  return platform(model)?.label ?? model.split('/').pop() ?? model
}

export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> }
export type ToolCall = { id: string; name: string; arguments: string }
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string }
export type ChatRequest = {
  signal?: AbortSignal
  model: string
  verifyModel?: boolean
  messages: readonly ChatMessage[]
  tools: readonly ToolSpec[]
  maxOutputTokens: number
}
export type ChatUsage = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number | undefined
  cacheWriteTokens?: number | undefined
  costUsd: string | null
}
export const refusals = {
  access: 'provider_access',
  balance: 'provider_balance',
  provider_limit: 'provider_limit',
  busy: 'provider_busy',
  price: 'model_price',
  invalid: 'model_unavailable',
  unavailable: 'model_unavailable',
} as const satisfies Record<AiRefusal | 'price' | 'invalid' | 'unavailable', AgentStartReason>
export type ChatRefusal = (typeof refusals)[keyof typeof refusals]
export type ChatOutcome = { receipt?: ProviderReceipt } & (
  | { ok: true; text: string; toolCalls: ToolCall[]; usage: ChatUsage | null }
  // busy: the supplier turned the request away for now and charged nothing.
  | { ok: false; confirmedUnbilled: boolean; busy?: boolean; reason?: ChatRefusal }
)
// authorize runs right before the request leaves. False keeps it unsent.
export type ChatModel = {
  chat(request: ChatRequest, authorize: () => Promise<boolean>): Promise<ChatOutcome>
}

export const modelTimeoutMs = 180_000

const Reply = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string().min(1).max(200),
                function: z.object({ name: z.string().max(200), arguments: z.string().max(200_000) }),
              }),
            )
            .max(32)
            .nullable()
            .optional(),
        }),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.int().nonnegative().optional(),
      completion_tokens: z.int().nonnegative().optional(),
      prompt_tokens_details: z
        .object({
          cached_tokens: z.int().nonnegative().nullish(),
          cache_write_tokens: z.int().nonnegative().nullish(),
        })
        .nullish(),
      cost: reportedCost.optional(),
    })
    .optional(),
})

export function wire(message: ChatMessage) {
  if (message.role === 'tool')
    return { role: 'tool', tool_call_id: message.toolCallId, content: message.content }
  if (message.role === 'assistant')
    return {
      role: 'assistant',
      content: message.content,
      ...(message.toolCalls.length && {
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        })),
      }),
    }
  return message
}

// The answer of the model is foreign text. Only the parsed fields are kept.
export function readChat(json: unknown): ChatOutcome {
  const data = Reply.safeParse(json).data
  const receipt = aiReceipt('openrouter', json)
  if (!data) return { ok: false, confirmedUnbilled: false, receipt }
  const message = data.choices[0]!.message
  const usage = data.usage
  const costUsd = receipt.usd
  const counted = usage?.prompt_tokens !== undefined && usage.completion_tokens !== undefined
  return {
    ok: true,
    receipt,
    text: message.content ?? '',
    toolCalls: (message.tool_calls ?? []).map((call) => ({
      id: call.id,
      name: call.function.name,
      arguments: call.function.arguments,
    })),
    usage:
      usage && (costUsd !== null || counted)
        ? {
            inputTokens: usage.prompt_tokens ?? 0,
            outputTokens: usage.completion_tokens ?? 0,
            cacheReadTokens: usage.prompt_tokens_details?.cached_tokens ?? undefined,
            cacheWriteTokens: usage.prompt_tokens_details?.cache_write_tokens ?? undefined,
            costUsd,
          }
        : null,
  }
}

export type PriceRefresh = () => Promise<AgentModelCatalog | null>

// A slow list can still repair the next preview. It must never hold up settlement for long.
const priceCheckMs = 10_000
export async function endpointRefusal(
  refresh: PriceRefresh | undefined,
  sent: AgentModelPrice,
  inputTokens: number,
): Promise<ChatRefusal> {
  if (!refresh) return refusals.unavailable
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const catalog = await Promise.race([
      refresh(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), priceCheckMs)
      }),
    ])
    const current =
      catalog?.models.find((m) => m.model === sent.model) ??
      catalog?.retired.find((m) => m.model === sent.model && m.state === 'superseded')?.entry
    if (current?.price.model === sent.model && current.price.release === sent.release) {
      const was = ratesAt(sent, inputTokens)
      const now = ratesAt(current.price, inputTokens)
      if (
        units(now.inputUsdPer1M) > units(was.inputUsdPer1M) ||
        units(now.outputUsdPer1M) > units(was.outputUsdPer1M)
      )
        return refusals.price
    }
    return refusals.unavailable
  } catch {
    return refusals.unavailable
  } finally {
    clearTimeout(timer)
  }
}

// One client calls one model at the price its run was ordered at.
export type OpenRouterChatConfig = {
  apiKey: string
  price: AgentModelPrice
  origin?: string | undefined
  refresh?: PriceRefresh | undefined
}
export function openRouterChat(config: OpenRouterChatConfig, send?: Transport): ChatModel {
  const origin = (config.origin ?? 'https://openrouter.ai').replace(/\/+$/, '')
  return {
    async chat(request, authorize) {
      if (request.model !== config.price.model) return { ok: false, confirmedUnbilled: true }
      const messages = request.messages.map(wire)
      const size = JSON.stringify([messages, request.tools]).length
      const inputTokens = estimateTokens(size)
      const rates = ratesAt(config.price, inputTokens)
      const { route } = config.price
      const refusal = async (res: Awaited<ReturnType<typeof dispatchJsonPost>>) => {
        if (res.ok || !res.confirmedUnbilled) return
        return res.receipt?.httpStatus === 404 && refusals[res.issue] === refusals.unavailable
          ? endpointRefusal(config.refresh, config.price, inputTokens)
          : refusals[res.issue]
      }
      // A short text needs no thinking: it counts as output and can use up the whole answer. Some
      // models always think, others know no such field. They refuse it without a charge and are
      // asked the next way, unless the price was the reason.
      const post = (effort: string | undefined, permit: typeof authorize) =>
        dispatchJsonPost({
          directAi: true,
          url: `${origin}/api/v1/chat/completions`,
          // The key travels only in this header, never in a prompt or a log.
          headers: { authorization: `Bearer ${config.apiKey}`, 'x-title': 'Crawl Foundry' },
          body: {
            model: request.model,
            messages,
            ...(request.tools.length && {
              tools: request.tools.map((tool) => ({ type: 'function', function: tool })),
              tool_choice: 'auto',
            }),
            max_tokens: request.maxOutputTokens,
            ...(effort && { reasoning: { effort } }),
            stream: false,
            usage: { include: true },
            // Never a dearer endpoint than the reserved maximum assumes.
            provider: {
              max_price: {
                prompt: Number(rates.inputUsdPer1M),
                completion: Number(rates.outputUsdPer1M),
              },
              require_parameters: true,
              // No operator may train on the input. One that keeps it for some days
              // is reached only when the order says so, and then only by name.
              data_collection: 'deny',
              ...(route?.storage !== 'kept' && { zdr: true }),
              ...(route && { only: route.operators }),
            },
          },
          authorize: permit,
          send,
          timeoutMs: modelTimeoutMs,
          ...(request.signal && { signal: request.signal }),
        })
      const efforts = request.tools.length ? [] : ['none', 'low']
      let res = await post(efforts.shift(), authorize)
      let reason = await refusal(res)
      for (const effort of efforts.length ? [...efforts, undefined] : []) {
        const status = res.ok ? undefined : res.receipt?.httpStatus
        if ((status !== 400 && status !== 404) || reason !== refusals.unavailable) break
        res = await post(effort, () => Promise.resolve(!request.signal?.aborted))
        reason = res.ok || !res.confirmedUnbilled ? undefined : refusals[res.issue]
      }
      if (!res.ok)
        return {
          ok: false,
          confirmedUnbilled: res.confirmedUnbilled,
          busy: res.confirmedUnbilled && res.receipt?.httpStatus === 429,
          ...(reason && { reason }),
        }
      const answer = readChat(res.json)
      if (request.verifyModel) {
        const reported = z.object({ model: z.string().min(1) }).safeParse(res.json).data?.model
        if (!reported || (reported !== request.model && reported !== config.price.release))
          return {
            ok: false,
            confirmedUnbilled: false,
            ...(answer.receipt && { receipt: answer.receipt }),
          }
      }
      return answer
    },
  }
}

// Haiku 5.5 costs more from 100,000 input tokens. The shared table has no steps.
// https://platform.claude.com/docs/en/about-claude/pricing
const steps: Partial<Record<string, AgentModelPrice['steps']>> = {
  'claude-haiku-5-5': [
    {
      fromTokens: 100_000,
      inputUsdPer1M: '0.5',
      outputUsdPer1M: '2.5',
      cacheReadUsdPer1M: '0.05',
      cacheWriteUsdPer1M: '0.625',
    },
  ],
}
// Price of a platform model from the shared table (visibility-models.ts). Null
// for every other model. An unknown price is never replaced by another one.
export function platformPrice(model: string): AgentModelPrice | null {
  const known = platform(model)
  if (!known || !hasTokenRates(known.rate)) return null
  const usd = (counts: Parameters<typeof computeUsageUsd>[2]) =>
    computeUsageUsd('anthropic', known.rate, counts)
  const million = 1_000_000
  return {
    version: 1,
    model,
    release: model,
    route: null,
    inputUsdPer1M: usd({ inputTokens: million }),
    outputUsdPer1M: usd({ outputTokens: million }),
    cacheReadUsdPer1M: usd({ inputTokens: million, cachedInputTokens: million }),
    cacheWriteUsdPer1M: usd({ inputTokens: million, cacheWriteTokens: million }),
    steps: steps[known.rate] ?? [],
  }
}
// Characters per token is never below 3 for prompts of this agent, so the
// estimate bounds the input. The loop still caps every charge at its reserve.
export function estimateTokens(chars: number) {
  return Math.ceil(chars / 3) + 64
}
export function usageUsd(price: AgentModelPrice, usage: ChatUsage) {
  return usage.costUsd ?? usedRequestUsd(price, usage)
}

// What one run pays. Billed runs charge the balance through the shared price
// path with the channel markup (cloud 50 %, connect 40 %). Self-hosted
// installations pay the supplier exposure without markup, as discovery does.
// A direct run accounts for its approved supplier cost without posting to a wallet.
export type RunPrice =
  | {
      billed: true
      channel: 'cloud' | 'connect' | 'selfhost'
      priceVersion: number
      direct?: true
      instruction?: true
    }
  | { billed: false }
export function operatorCents(usd: string, eurPerUsd: string) {
  return usdCostCents(usd, eurPerUsd)
}
export function runCents(usd: string, eurPerUsd: string, price: RunPrice) {
  if (!price.billed || price.channel === 'selfhost') return operatorCents(usd, eurPerUsd)
  return quotePrice({
    currency: 'USD',
    eurPerUnit: eurPerUsd,
    channel: price.channel,
    priceVersion: price.priceVersion,
    lines: [{ id: 'model', quantity: 1, unitPrice: usd }],
  }).maximumCents
}

export type ModelChoice = {
  provider: ModelProvider
  model: string
  chosenBy: ChosenBy
  connectionId: string | null
  reason: string
  // The wanted model was unavailable and our own agent took over.
  fellBack: boolean
  wanted: { provider: ModelProvider; model: string } | null
}
const usable = (
  available: readonly AvailableModel[],
  provider: ModelProvider,
  model: string,
  connection?: string,
) =>
  available.some(
    (m) =>
      m.available &&
      m.provider === provider &&
      m.model === model &&
      (m.connectionId ?? null) === (connection ?? null),
  )
// Fixed beats the strategist's assignment, the assignment beats the default.
// A missing connection or model falls back to our own agent. Null when not
// even our own agent is available.
export function resolveModel(input: {
  agentId: AgentId
  policy: ModelPolicy
  assignment: Assignment | null
  available: readonly AvailableModel[]
}): ModelChoice | null {
  const { policy, assignment, available } = input
  const base = available.find((m) => m.available && m.provider === platformProvider)
  const wanted =
    policy.policy === 'fixed'
      ? { ...policy.fixedModel, chosenBy: 'fixed' as const, reason: 'Fixed model of the agent' }
      : assignment && assignment.agent === input.agentId
        ? {
            provider: assignment.provider,
            model: assignment.model,
            chosenBy: assignment.chosenBy === 'fallback' ? ('strategist' as const) : assignment.chosenBy,
            reason: assignment.reason,
          }
        : null
  if (
    wanted &&
    usable(
      available,
      wanted.provider,
      wanted.model,
      'connectionId' in wanted ? wanted.connectionId : undefined,
    )
  )
    return {
      provider: wanted.provider,
      model: wanted.model,
      chosenBy: wanted.chosenBy,
      connectionId: ('connectionId' in wanted && wanted.connectionId) || null,
      reason: wanted.reason,
      fellBack: false,
      wanted: { provider: wanted.provider, model: wanted.model },
    }
  if (!base) return null
  return {
    provider: platformProvider,
    model: base.model,
    chosenBy: wanted ? 'fallback' : 'strategist',
    connectionId: null,
    reason: wanted ? 'The chosen model is not available' : 'Default model of the Crawl Foundry agent',
    fellBack: wanted !== null,
    wanted: wanted && { provider: wanted.provider, model: wanted.model },
  }
}

// The models of the installation. Our own agent needs the OpenRouter setting.
// Plans and organization keys follow in phase C.
export type ModelGateway = {
  // Only an in-memory simulation can run without an approved funding source.
  simulated?: true
  available(): AvailableModel[]
  // Exchange rate of the paying account. Without it no listed model is ordered.
  eurPerUsd?(): string | null
  // The price kept with the run. Without one only a platform model opens.
  open(choice: {
    provider: ModelProvider
    model: string
    price?: AgentModelPrice | undefined
    eurPerUsd?: string | undefined
  }): {
    client: ChatModel
    price: AgentModelPrice
    eurPerUsd: string
    account?: { grantId: string; version: number }
  } | null
}
// Visibility settings never select an agent model. SQL checks the account and limit again.
export function enabled(entry: InstallationProfile['ai']['openrouter']) {
  return !!entry?.apiKey && entry.agentReady === true && entry.settings.monthlyLimitCents > 0
}
export function platformAvailability(entry?: InstallationProfile['ai']['openrouter']): AvailableModel[] {
  return fallbackPlatformModels.map(({ model, label }) => ({
    provider: platformProvider,
    model,
    label,
    available: enabled(entry),
  }))
}
// A peer without a catalog understands only the original identifiers.
export const fallbackConnectModels: AvailableModel[] = fallbackPlatformModels.map(
  ({ model, label }) => ({
    provider: platformProvider,
    model,
    label,
    available: true,
  }),
)
export function platformGateway(
  profile: () => InstallationProfile,
  send?: Transport,
  refresh?: PriceRefresh,
): ModelGateway {
  return {
    available: () => platformAvailability(profile().ai.openrouter),
    eurPerUsd() {
      const entry = profile().ai.openrouter
      return entry && enabled(entry) ? entry.settings.eurPerUsd : null
    },
    open(choice) {
      const entry = profile().ai.openrouter
      const price = choice.price ?? platformPrice(choice.model)
      if (
        !entry ||
        !price ||
        price.model !== choice.model ||
        choice.provider !== platformProvider ||
        !enabled(entry)
      )
        return null
      const client = openRouterChat({ apiKey: entry.apiKey, price, refresh }, send)
      const selected = choice.model
      return {
        client: {
          chat(request, authorize) {
            const current = profile().ai.openrouter
            if (
              request.model !== selected ||
              current?.grantId !== entry.grantId ||
              current.version !== entry.version ||
              !enabled(current)
            )
              return Promise.resolve({ ok: false, confirmedUnbilled: true })
            return client.chat(request, authorize)
          },
        },
        price,
        eurPerUsd: entry.settings.eurPerUsd,
        account: { grantId: entry.grantId, version: entry.version },
      }
    },
  }
}
