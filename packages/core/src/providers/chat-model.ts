import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { AgentModelPrice } from '@crawlfoundry/contracts/agent-model-catalog'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import {
  deskModels,
  maximumRequestUsd,
  priceProof,
  ratesAt,
  type ModelDesk,
} from '../agent-model-catalog.ts'
import { units } from '../amount.ts'
import { Fault } from '../fault.ts'
import type { InstallationProfile } from '../provider-settings.ts'
import {
  enabled,
  endpointRefusal,
  type PriceRefresh,
  platformModels,
  platformPrice,
  wire,
  refusals,
  type ChatMessage,
  type ChatModel,
  type ChatOutcome,
  type ChatRequest,
  type ChatUsage,
} from './agent-models.ts'
import { chatStream, type ChatEvent, type StreamOptions } from './chat-stream.ts'
import type { Transport } from './provider-http.ts'
import { providerReceipt, reportedCost, usdText } from './receipt.ts'
import { dispatchJsonGet, dispatchStreamPost, openRouterOrigin } from './visibility-normalize.ts'
import { GenerationId } from './visibility-openrouter.ts'
import { openRouterTariff } from './visibility-models.ts'

export type { ChatEvent, StreamOptions } from './chat-stream.ts'
export const chatTiers = { fast: platformModels[2].model, deep: platformModels[1].model } as const
export type ChatTier = keyof typeof chatTiers

// Some operators finish and bill an answer after Stop. Each round holds its maximum first, so this
// never costs more than agreed. https://openrouter.ai/docs/api_reference/streaming
// The receipt says "Google" where the catalog says "google-vertex/global", and "Claude Platform on
// AWS" for "claude-on-aws".
export function operates(price: Pick<AgentModelPrice, 'route'>, provider: string) {
  if (!price.route) return true
  const name = provider.toLowerCase().split(/[^a-z0-9]+/)
  return price.route.operators.some((tag) => {
    const operator = tag.split('/')[0]!.split('-')
    return (
      operator.join('') === name.join('') ||
      name.every((word) => operator.includes(word)) ||
      operator.every((word) => name.includes(word))
    )
  })
}

export function chatCatalog(desk: ModelDesk | null, channel: Source['channel'], eurPerUsd: string) {
  const entries = desk ? deskModels(desk, { channel, eurPerUsd }) : platformModels
  return entries.flatMap(({ model }) => {
    const price = desk ? desk.catalog.models.find((m) => m.model === model)?.price : platformPrice(model)
    return price?.model === model ? [model] : []
  })
}

type Source = {
  models?: Record<ChatTier, string>
  account: InstallationProfile['ai']['openrouter']
  desk: ModelDesk | null
  channel: 'cloud' | 'selfhost'
}

// An installed catalog is authoritative even when a default disappears.
export function chatPrice(tier: ChatTier, { account, desk, channel, models }: Source) {
  if (!account || !enabled(account)) return null
  return chatTariff(tier, desk, channel, account.settings.eurPerUsd, models)
}

export function chatTariff(
  tier: ChatTier,
  desk: Source['desk'],
  channel: Source['channel'],
  eurPerUsd: string,
  models: Record<ChatTier, string> = chatTiers,
) {
  const model = models[tier]
  if (!model) return null
  if (desk && !deskModels(desk, { channel, eurPerUsd }).some((m) => m.model === model)) return null
  const price = desk ? desk.catalog.models.find((m) => m.model === model)?.price : platformPrice(model)
  if (price?.model !== model) return null
  return priceProof(price)
}

export type RouterStreamOptions = StreamOptions & {
  refresh?: PriceRefresh | undefined
  tier: ChatTier
  source: () => Source
  grantId: string
  version: number
  priceHash: string
  maximumUsd: string
  // Receipt access survives Stop, never a revoked grant or lost membership.
  authorizeReceipt: () => Promise<boolean>
}

const inputLimit = 100_000
const outputLimit = 8192
export const chatContextTokens = inputLimit - 1 + outputLimit
const cache_control = { type: 'ephemeral' }
function chatWire(message: ChatMessage) {
  if (message.role !== 'tool') return wire(message)
  const content = JSON.stringify({ untrusted: true, source: message.toolCallId, data: message.content })
  return wire({ ...message, content })
}

function prompt(messages: readonly ChatMessage[], tools: ChatRequest['tools'], cache: boolean) {
  return {
    messages: messages.map((message, i) =>
      cache && !i && message.role === 'system'
        ? { role: 'system', content: [{ type: 'text', text: message.content, cache_control }] }
        : chatWire(message),
    ),
    ...(tools.length && {
      tools: tools.map((tool, i) => ({
        type: 'function',
        function: tool,
        ...(cache && i === tools.length - 1 && { cache_control }),
      })),
    }),
  }
}

// Budget one token per UTF-8 byte plus template overhead. Never use this for settlement.
export function prepareChat(request: ChatRequest) {
  const messages = [...request.messages]
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
  let inputTokens =
    bytes(prompt(messages, request.tools, true)) + 1024 + 32 * (messages.length + request.tools.length)
  for (const [i, message] of messages.entries()) {
    if (inputTokens < inputLimit) break
    if (message.role !== 'tool') continue
    const shortened = { ...message, content: '{"untrusted":true,"truncated":true}' }
    const saved = bytes(chatWire(message)) - bytes(chatWire(shortened))
    if (saved > 0) {
      messages[i] = shortened
      inputTokens -= saved
    }
  }
  if (
    inputTokens >= inputLimit ||
    !z.int().positive().max(outputLimit).safeParse(request.maxOutputTokens).success
  )
    throw new Fault('invalid_request')
  return { messages, inputTokens }
}

function matches(price: AgentModelPrice, model?: string, provider?: string) {
  const snapshot = openRouterTariff(price.model)?.snapshot
  return (
    (provider === undefined || operates(price, provider)) &&
    (model === undefined ||
      model === price.model ||
      model === price.release ||
      (!price.route && !!snapshot && model === price.model + '-' + snapshot))
  )
}

const Generation = z.object({
  error: z.null().optional(),
  data: z.object({
    id: GenerationId,
    model: z.string().min(1),
    provider_name: z.string().min(1),
    total_cost: reportedCost,
    is_byok: z.literal(false),
    cancelled: z.boolean(),
    finish_reason: z.string().nullish(),
    service_tier: z.literal('default').nullish(),
    native_tokens_prompt: z.int().nonnegative(),
    native_tokens_completion: z.int().nonnegative(),
    native_tokens_cached: z.int().nonnegative().nullish(),
    native_tokens_cache_write: z.int().nonnegative().nullish(),
  }),
})
type Route = {
  refresh?: PriceRefresh | undefined
  price: AgentModelPrice
  maximumUsd: string
  headers: Record<string, string>
  current: () => boolean
  authorizeReceipt: () => Promise<boolean>
}

async function generation(route: Route, id: string, send?: Transport) {
  for (const wait of [0, 250, 750]) {
    if (wait) await delay(wait)
    let authorized = false
    const res = await dispatchJsonGet({
      url: openRouterOrigin + '/api/v1/generation?id=' + encodeURIComponent(id),
      headers: route.headers,
      send,
      timeoutMs: 3000,
      authorize: async () => {
        authorized = (await route.authorizeReceipt()) && route.current()
        return authorized
      },
    })
    if (!authorized) break
    if (!res.ok) continue
    const row = Generation.safeParse(res.json).data?.data
    if (!row) continue
    if (row.id !== id || !matches(route.price, row.model, row.provider_name)) break
    return {
      cancelled: row.cancelled,
      finish: row.finish_reason,
      usage: {
        inputTokens: row.native_tokens_prompt,
        outputTokens: row.native_tokens_completion,
        cacheReadTokens: row.native_tokens_cached ?? undefined,
        cacheWriteTokens: row.native_tokens_cache_write ?? undefined,
        costUsd: usdText(row.total_cost),
      },
    }
  }
  return null
}

function withinOrder(usage: ChatUsage, route: Route, request: ChatRequest) {
  return (
    usage.costUsd !== null &&
    usage.inputTokens < inputLimit &&
    usage.outputTokens <= request.maxOutputTokens &&
    (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0) <= usage.inputTokens &&
    units(usage.costUsd) <= units(route.maximumUsd) &&
    units(usage.costUsd) <= units(maximumRequestUsd(route.price, usage.inputTokens, usage.outputTokens))
  )
}

type Target = { route: Route } | { local: { host: string; port: number } }

function routerBody(route: Route, request: ChatRequest, inputTokens: number, sessionId: string) {
  const { price } = route
  const rates = ratesAt(price, inputTokens)
  if (units(maximumRequestUsd(price, inputTokens, request.maxOutputTokens)) > units(route.maximumUsd))
    throw new Fault('spending_limit')
  return {
    session_id: sessionId,
    usage: { include: true },
    ...(request.tools.length && { tool_choice: 'auto' }),
    provider: {
      ...(price.route && { only: price.route.operators }),
      require_parameters: true,
      data_collection: 'deny',
      zdr: true,
      max_price: { prompt: Number(rates.inputUsdPer1M), completion: Number(rates.outputUsdPer1M) },
    },
  }
}

type Failure = Extract<ChatEvent, { kind: 'error' }>
type StreamOutcome =
  Extract<ChatOutcome, { ok: true }> | (Extract<ChatOutcome, { ok: false }> & { failure: Failure })
export type StreamingChatModel = {
  chat(...args: Parameters<ChatModel['chat']>): Promise<StreamOutcome>
}

function failure(options: StreamOptions, reason: Failure['reason'], billing: Failure['billing']) {
  const event: Failure = { kind: 'error', reason: options.signal.aborted ? 'aborted' : reason, billing }
  options.emit(event)
  return { ok: false as const, confirmedUnbilled: billing === 'unbilled', failure: event }
}

export function streamingModel(
  model: string,
  options: StreamOptions,
  target: Target,
  send?: Transport,
): StreamingChatModel {
  const { signal, sessionId } = options
  const route = 'route' in target ? target.route : null
  const local = 'local' in target ? target.local : undefined
  return {
    async chat(request, authorize) {
      if (request.model !== model || signal.aborted || !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId))
        return failure(options, 'refused', 'unbilled')
      const { messages, inputTokens } = prepareChat(request)
      const stream = chatStream(
        request,
        options,
        route
          ? {
              matches: (model, provider) => matches(route.price, model, provider),
            }
          : undefined,
      )
      const res = await dispatchStreamPost({
        ...(local && { local }),
        signal,
        send,
        headers: route?.headers ?? {},
        authorize: async () => (await authorize()) && (!route || route.current()),
        body: {
          model,
          stream: true,
          max_tokens: request.maxOutputTokens,
          ...prompt(messages, request.tools, !!route),
          ...(route && routerBody(route, request, inputTokens, sessionId)),
        },
        consume: (bytes) => stream.consume(bytes),
      })
      if (!res.ok && res.confirmedUnbilled) {
        const outcome = failure(options, 'refused', 'unbilled')
        if (route && res.endpointMissing && !res.issue && !signal.aborted)
          return { ...outcome, reason: await endpointRefusal(route.refresh, route.price, inputTokens) }
        return res.issue ? { ...outcome, reason: refusals[res.issue] } : outcome
      }
      return finishChat(stream, options, request, route, res.ok, send)
    },
  }
}

async function finishChat(
  stream: ReturnType<typeof chatStream>,
  options: StreamOptions,
  request: ChatRequest,
  route: Route | null,
  delivered: boolean,
  send?: Transport,
): Promise<StreamOutcome> {
  const { emit, signal } = options
  const { state } = stream
  let usage = state.usage
  let cancelled = false
  const missingModel = request.verifyModel && !state.modelVerified
  if (route && (!delivered || signal.aborted || !state.done || missingModel || usage?.costUsd == null)) {
    const proof = state.id ? await generation(route, state.id, send) : null
    cancelled = proof?.cancelled ?? false
    if (proof?.finish && proof.finish !== state.finish) delivered = false
    usage = proof?.usage ?? null
  }
  if (!route && usage) usage = { ...usage, costUsd: null }
  const receipt = route ? providerReceipt('openrouter', state.id, usage?.costUsd) : undefined
  const unknown = !!route && (!receipt?.hash || !usage || !withinOrder(usage, route, request))
  if (usage && !unknown) emit({ kind: 'usage', usage, ...(receipt && { receipt }) })
  const calls = delivered && !unknown && !cancelled ? stream.complete() : null
  if (!calls) {
    const billing = unknown ? 'unknown' : route ? 'reported' : 'unbilled'
    return {
      ...failure(options, cancelled ? 'aborted' : 'failed', billing),
      ...(receipt && { receipt }),
    }
  }
  for (const call of calls) emit({ kind: 'tool_call', call })
  emit({ kind: 'end', reason: calls.length ? 'tool_calls' : 'stop' })
  return { ok: true, text: state.text, toolCalls: calls, usage, ...(receipt && { receipt }) }
}
export function openRouterChatStream(
  options: RouterStreamOptions,
  send?: Transport,
): StreamingChatModel {
  const source = options.source()
  const { account, channel } = source
  const proof = chatPrice(options.tier, source)
  if (!account || !proof || !DecimalAmount.safeParse(options.maximumUsd).success)
    throw new Fault('not_configured')
  const {
    apiKey,
    settings: { eurPerUsd },
  } = account
  const current = () => {
    const next = options.source()
    return (
      next.channel === channel &&
      next.account?.grantId === options.grantId &&
      next.account.version === options.version &&
      next.account.apiKey === apiKey &&
      next.account.settings.eurPerUsd === eurPerUsd &&
      chatPrice(options.tier, next)?.hash === options.priceHash &&
      proof.hash === options.priceHash
    )
  }
  if (!current()) throw new Fault('forbidden')
  return streamingModel(
    proof.price.model,
    options,
    {
      route: {
        price: proof.price,
        refresh: options.refresh,
        maximumUsd: options.maximumUsd,
        current,
        authorizeReceipt: options.authorizeReceipt,
        headers: { authorization: 'Bearer ' + apiKey, 'x-title': 'Crawl Foundry' },
      },
    },
    send,
  )
}
