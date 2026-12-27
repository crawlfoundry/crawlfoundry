import type { providerSettings } from '@crawlfoundry/database'
import { usedRequestUsd } from '../agent-model-catalog.ts'
import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { VisibilityOffer, type VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { digest } from '../access.ts'
import { decimal, scale, units } from '../amount.ts'
import { Fault } from '../fault.ts'
import { ceilingCents, quotePrice, usdCostCents } from '../pricing.ts'
import { channelCents, type PurchaseChannel } from '../wallet-purchase.ts'
import { appProducts } from './dataforseo-products.ts'

// Maintained consumer-default model registry. Changing a provider's default
// model ID or tariff is a single-line update in this configuration map.
export type ProviderModelSpec = {
  readonly label: string
  readonly defaultModel: string
  readonly webSearch: boolean
  readonly outputTokens: number
  readonly unitFeeUsd: string | null
  readonly estimatedUsd: string | null
  readonly maximumUsd: string | null
  readonly inputUsdPer1M: string
  readonly cachedInputUsdPer1M: string
  readonly outputUsdPer1M: string
}

// Standard text endpoints only. https://openrouter.ai/openai/gpt-5.2
// max_price limits USD per million tokens, not the total number of input
// tokens. Include the whole context even for short queries with Exa results.
export type StoredTariff = providerSettings.MeasurementTariff
export type WithTariffs = { tariffs?: Record<string, StoredTariff> }
export const tariffAge = 14 * 86400000
export function currentTariff(stored: StoredTariff | undefined, now = Date.now()) {
  return stored && now - stored.fetchedAt <= tariffAge ? stored : undefined
}
export function typicalPrice(t: StoredTariff) {
  return decimal(
    units(t.searchUsd) + units(usedRequestUsd(t.price, { inputTokens: 1000, outputTokens: 500 })),
  )
}

type RouterTariff = {
  host?: string
  release?: string
  searchUsd?: string
  context: number
  prompt: number
  completion: number
  endpoint: string
  snapshot: string
  estimatedUsd?: string
  // Long-context tiers and cache writes can exceed the list price.
  worstInput?: string
  worstOutput?: string
  reasoningUsd?: string
  // The model searches by itself, once per request, at this fee. No Exa plugin.
  nativeSearchUsd?: string
}
const routerGpt52: RouterTariff = {
  context: 400_000,
  prompt: 1.75,
  completion: 14,
  endpoint: 'openai',
  snapshot: '20251211',
  estimatedUsd: '0.03',
}
// https://openrouter.ai/api/v1/models/openai/gpt-6-luna/endpoints, checked on 24 December 2026.
// From 272k input tokens: 0.20 input plus 0.25 cache write, 0.75 output.
const routerDefault: RouterTariff = {
  context: 1_050_000,
  prompt: 0.1,
  completion: 0.5,
  endpoint: 'openai',
  snapshot: '20260922',
  estimatedUsd: '0.009',
  worstInput: '0.45',
  worstOutput: '0.75',
}
const routerSearchUsd = '0.007' // One Exa auto request with up to ten results.
const routerTariffs = new Map<string, RouterTariff>([
  ['openai/gpt-5.2', routerGpt52],
  ['openai/gpt-6-luna', routerDefault],
  [
    // One call with Exa results. Anthropic's own search can loop up to eleven
    // full contexts. Above 100k input tokens all rates are five times higher.
    // https://openrouter.ai/api/v1/models/anthropic/claude-haiku-5.5/endpoints
    'anthropic/claude-haiku-5.5',
    {
      context: 1_000_000,
      prompt: 0.1,
      completion: 0.5,
      endpoint: 'anthropic',
      snapshot: '20261007',
      estimatedUsd: '0.009',
      worstInput: '0.5',
      worstOutput: '2.5',
    },
  ],
  [
    // https://openrouter.ai/api/v1/models/perplexity/sonar/endpoints
    'perplexity/sonar',
    {
      context: 127_072,
      prompt: 1,
      completion: 1,
      endpoint: 'perplexity',
      snapshot: '',
      estimatedUsd: '0.008',
      nativeSearchUsd: '0.005',
    },
  ],
  [
    'openai/gpt-5-mini',
    {
      context: 400_000,
      prompt: 0.25,
      completion: 2,
      endpoint: 'azure',
      snapshot: '2025-08-07',
      estimatedUsd: '0.03',
    },
  ],
  [
    'openai/gpt-4o-mini',
    {
      context: 128_000,
      prompt: 0.15,
      completion: 0.6,
      endpoint: 'openai',
      snapshot: '2024-07-18',
      estimatedUsd: '0.015',
    },
  ],
])

export function openRouterTariff(model: string, t?: StoredTariff): Readonly<RouterTariff> | undefined {
  if (t) {
    if (t.price.model !== model) return undefined
    return {
      context: t.context,
      prompt: Number(t.price.inputUsdPer1M),
      completion: Number(t.price.outputUsdPer1M),
      endpoint: t.endpoint,
      host: t.host,
      release: t.price.release,
      snapshot: '',
      estimatedUsd: typicalPrice(t),
      worstInput: t.worstInput,
      worstOutput: t.worstOutput,
      ...(t.reasoningUsd && { reasoningUsd: t.reasoningUsd }),
      searchUsd: t.searchUsd,
      ...(model === 'perplexity/sonar' && { nativeSearchUsd: t.searchUsd }),
    }
  }
  return routerTariffs.get(model)
}
export const openRouterSearchUsd = (model: string) =>
  openRouterTariff(model)?.nativeSearchUsd ?? routerSearchUsd

// Their own APIs give no usable maximum for an answer with web search, so an
// OpenRouter account answers for these makers as well.
export const routedModels: Partial<Record<VisibilityProvider, string>> = {
  perplexity: 'perplexity/sonar',
  anthropic: 'anthropic/claude-haiku-5.5',
}

export function openRouterMaximumUsd(
  model: string,
  outputTokens: number,
  webSearch: boolean,
  stored?: StoredTariff,
): string | null {
  const tariff = openRouterTariff(model, stored)
  if (!tariff || !Number.isInteger(outputTokens) || outputTokens < 128 || outputTokens > 2048)
    return null
  const input = BigInt(tariff.context) * units(tariff.worstInput ?? String(tariff.prompt))
  const output = BigInt(outputTokens) * units(tariff.worstOutput ?? String(tariff.completion))
  return decimal(
    (input + output + 999_999n) / 1_000_000n +
      units(tariff.reasoningUsd ?? '0') +
      (webSearch || tariff.nativeSearchUsd ? units(tariff.searchUsd ?? openRouterSearchUsd(model)) : 0n),
  )
}

export const VISIBILITY_MODEL_DEFAULTS = {
  openai: {
    label: 'ChatGPT',
    // ChatGPT Free & Go consumer default (Plus workhorse: 'gpt-6.2-sol' at $2.00 / $10.00 per 1M).
    defaultModel: 'gpt-6-luna',
    webSearch: true,
    outputTokens: 2048,
    unitFeeUsd: '0.01',
    estimatedUsd: '0.012',
    maximumUsd: '0.03',
    inputUsdPer1M: '0.10',
    cachedInputUsdPer1M: '0.01',
    outputUsdPer1M: '0.50',
  },
  gemini: {
    label: 'Gemini',
    // Gemini 3 and later bill every search query without a limit, so they have
    // no binding maximum. 2.5 Flash-Lite bills once per grounded prompt.
    defaultModel: 'gemini-2.5-flash-lite',
    webSearch: true,
    outputTokens: 2048,
    unitFeeUsd: '0.035',
    estimatedUsd: '0.036',
    maximumUsd: '0.1406768',
    inputUsdPer1M: '0.10',
    cachedInputUsdPer1M: '0.01',
    outputUsdPer1M: '0.40',
  },
  perplexity: {
    label: 'Perplexity',
    // Agent API native model replacing retired legacy /chat/completions Sonar API (Sep 27, 2026).
    defaultModel: 'perplexity/sonar',
    webSearch: true,
    outputTokens: 2048,
    unitFeeUsd: '0.0025',
    estimatedUsd: '0.005',
    maximumUsd: '0.02',
    inputUsdPer1M: '0.25',
    cachedInputUsdPer1M: '0.0625',
    outputUsdPer1M: '2.50',
  },
  anthropic: {
    label: 'Claude',
    // The current Sonnet. Opus 5.6 stores questions for 30 days, so only an operator names it.
    defaultModel: 'claude-sonnet-5-6',
    webSearch: true,
    outputTokens: 2048,
    unitFeeUsd: '0.01',
    estimatedUsd: '0.05',
    maximumUsd: '0.12',
    inputUsdPer1M: '2.00',
    cachedInputUsdPer1M: '0.10',
    outputUsdPer1M: '10.00',
  },
  openrouter: {
    label: 'OpenRouter',
    defaultModel: 'openai/gpt-6-luna',
    webSearch: true,
    outputTokens: 2048,
    // Exa web search, up to five results.
    unitFeeUsd: routerSearchUsd,
    estimatedUsd: '0.009',
    maximumUsd: DecimalAmount.parse(openRouterMaximumUsd('openai/gpt-6-luna', 2048, true)),
    inputUsdPer1M: String(routerDefault.prompt),
    cachedInputUsdPer1M: '0.01',
    outputUsdPer1M: String(routerDefault.completion),
  },
  google_ai_overview: {
    label: 'Google AI Overview',
    defaultModel: 'google-ai-overview',
    webSearch: true,
    outputTokens: 4096,
    unitFeeUsd: '0.004',
    estimatedUsd: '0.004',
    maximumUsd: '0.01',
    inputUsdPer1M: '0',
    cachedInputUsdPer1M: '0',
    outputUsdPer1M: '0',
  },
  google_ai_mode: {
    label: 'Google AI Mode',
    defaultModel: 'google-ai-mode',
    webSearch: true,
    outputTokens: 4096,
    unitFeeUsd: '0.004',
    estimatedUsd: '0.004',
    maximumUsd: '0.01',
    inputUsdPer1M: '0',
    cachedInputUsdPer1M: '0',
    outputUsdPer1M: '0',
  },
  chatgpt_app: {
    label: 'ChatGPT app',
    defaultModel: 'chatgpt-app',
    webSearch: true,
    outputTokens: 4096,
    unitFeeUsd: null,
    // The two queues set their own price (appOffer).
    estimatedUsd: appProducts.chatgpt_app.standard,
    maximumUsd: appProducts.chatgpt_app.standard,
    inputUsdPer1M: '0',
    cachedInputUsdPer1M: '0',
    outputUsdPer1M: '0',
  },
  gemini_app: {
    label: 'Gemini app',
    defaultModel: 'gemini-app',
    webSearch: true,
    outputTokens: 4096,
    unitFeeUsd: null,
    estimatedUsd: appProducts.gemini_app.standard,
    maximumUsd: appProducts.gemini_app.standard,
    inputUsdPer1M: '0',
    cachedInputUsdPer1M: '0',
    outputUsdPer1M: '0',
  },
  local: {
    label: 'Local model',
    defaultModel: 'local-qa:1',
    webSearch: false,
    outputTokens: 512,
    unitFeeUsd: null,
    estimatedUsd: null,
    maximumUsd: null,
    inputUsdPer1M: '0',
    cachedInputUsdPer1M: '0',
    outputUsdPer1M: '0',
  },
} as const satisfies Record<VisibilityProvider, ProviderModelSpec>

// Offer and dispatch must select the same defaults, including explicit search opt-out.
export function modelSettings(
  provider: VisibilityProvider,
  config: {
    model?: string | undefined
    webSearch?: boolean | undefined
    maxOutputTokens?: number | undefined
  },
) {
  const spec = VISIBILITY_MODEL_DEFAULTS[provider]
  return {
    spec,
    model: config.model ?? spec.defaultModel,
    webSearch: config.webSearch ?? spec.webSearch,
    outputTokens: config.maxOutputTokens ?? spec.outputTokens,
  }
}

// Model-specific token rates for common configured overrides (e.g. GPT-6.2 Sol or Opus 5.5).
const MODEL_TOKEN_RATES: Record<
  string,
  Pick<ProviderModelSpec, 'inputUsdPer1M' | 'cachedInputUsdPer1M' | 'outputUsdPer1M'>
> = {
  'gpt-6-luna': { inputUsdPer1M: '0.10', cachedInputUsdPer1M: '0.01', outputUsdPer1M: '0.50' },
  'gpt-6.2-sol': { inputUsdPer1M: '2.00', cachedInputUsdPer1M: '0.10', outputUsdPer1M: '10.00' },
  'gpt-6.3-astra': { inputUsdPer1M: '8.00', cachedInputUsdPer1M: '0.40', outputUsdPer1M: '40.00' },
  'gemini-2.5-flash-lite': {
    inputUsdPer1M: '0.10',
    cachedInputUsdPer1M: '0.01',
    outputUsdPer1M: '0.40',
  },
  'gemini-3.8-flash': {
    inputUsdPer1M: '0.75',
    cachedInputUsdPer1M: '0.075',
    outputUsdPer1M: '3.75',
  },
  'perplexity/hydra-1-flash': {
    inputUsdPer1M: '0.15',
    cachedInputUsdPer1M: '0.03',
    outputUsdPer1M: '0.50',
  },
  'perplexity/sonar': {
    inputUsdPer1M: '0.25',
    cachedInputUsdPer1M: '0.0625',
    outputUsdPer1M: '2.50',
  },
  'claude-sonnet-5-6': {
    inputUsdPer1M: '2.00',
    cachedInputUsdPer1M: '0.10',
    outputUsdPer1M: '10.00',
  },
  'claude-sonnet-5-5': {
    inputUsdPer1M: '2.00',
    cachedInputUsdPer1M: '0.10',
    outputUsdPer1M: '10.00',
  },
  'claude-haiku-5-5': {
    inputUsdPer1M: '0.10',
    cachedInputUsdPer1M: '0.01',
    outputUsdPer1M: '0.50',
  },
  'claude-opus-5-6': {
    inputUsdPer1M: '4.00',
    cachedInputUsdPer1M: '0.20',
    outputUsdPer1M: '20.00',
  },
  'claude-opus-5-5': {
    inputUsdPer1M: '4.00',
    cachedInputUsdPer1M: '0.20',
    outputUsdPer1M: '20.00',
  },
}

export const visibilityModelIds = () => [
  ...new Set([...Object.keys(MODEL_TOKEN_RATES), ...routerTariffs.keys()]),
]
export const hasTokenRates = (model: string) => Object.hasOwn(MODEL_TOKEN_RATES, model)

export const ModelId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,99}$/)
export const DEFAULT_EUR_PER_USD = '0.92'

const MILLION = 1_000_000n

export const boundedGemini = (model: string) => /^gemini-2\.5-flash(?:-lite)?(?:-\d+)?$/.test(model)
export function searchFeeUsd(provider: VisibilityProvider, model: string) {
  if (provider === 'gemini' && !boundedGemini(model.replace(/^google\//, ''))) return '0.014'
  return provider === 'openrouter'
    ? openRouterSearchUsd(model)
    : VISIBILITY_MODEL_DEFAULTS[provider].unitFeeUsd
}

export function computeUsageUsd(
  provider: VisibilityProvider,
  model: string,
  counts: {
    inputTokens?: number
    cachedInputTokens?: number
    cacheWriteTokens?: number
    outputTokens?: number
    searchCalls?: number
  },
  tariff?: StoredTariff,
): string {
  if (tariff) {
    const usd = usedRequestUsd(tariff.price, {
      inputTokens: counts.inputTokens ?? 0,
      outputTokens: counts.outputTokens ?? 0,
      cacheReadTokens: counts.cachedInputTokens,
      cacheWriteTokens: counts.cacheWriteTokens,
    })
    return decimal(units(usd) + BigInt(counts.searchCalls ?? 0) * units(tariff.searchUsd))
  }
  const spec = VISIBILITY_MODEL_DEFAULTS[provider]
  const rates = MODEL_TOKEN_RATES[model] ?? spec
  const uncachedInput = Math.max(0, (counts.inputTokens ?? 0) - (counts.cachedInputTokens ?? 0))
  const cachedInput = Math.max(0, counts.cachedInputTokens ?? 0)
  const outputTokens = Math.max(0, counts.outputTokens ?? 0)
  const searches = Math.max(0, counts.searchCalls ?? 0)

  const tokenCostScaled =
    (BigInt(uncachedInput) * units(rates.inputUsdPer1M) +
      BigInt(cachedInput) * units(rates.cachedInputUsdPer1M) +
      // A 30-minute cache write replaces ordinary input at 1.25x its price.
      (BigInt(counts.cacheWriteTokens ?? 0) * units(rates.inputUsdPer1M)) / 4n +
      BigInt(outputTokens) * units(rates.outputUsdPer1M)) /
    MILLION
  const searchCostScaled = BigInt(searches) * units(searchFeeUsd(provider, model) ?? '0')
  return DecimalAmount.parse(decimal(tokenCostScaled + searchCostScaled, scale))
}

// A single web search is limited to 128k context. Reserve another 8k for
// instructions and the single 1200-character prompt. No history or files.
// https://developers.openai.com/api/docs/guides/tools-web-search
// https://developers.openai.com/api/docs/guides/prompt-caching
export const openAiInputLimit = (webSearch: boolean) => (webSearch ? 128 * 1024 : 0) + 8192

export function storedMaximum(t: StoredTariff, input: number, output: number, searches: number) {
  return decimal(
    (BigInt(input) * units(t.worstInput) + BigInt(output) * units(t.worstOutput) + MILLION - 1n) /
      MILLION +
      BigInt(searches) * units(t.searchUsd),
  )
}
export function openAiMaximumUsd(
  model: string,
  outputTokens: number,
  webSearch: boolean,
  tariff?: StoredTariff,
) {
  if (tariff) {
    const maximum = storedMaximum(tariff, openAiInputLimit(webSearch), outputTokens, webSearch ? 1 : 0)
    return units(maximum) > units(VISIBILITY_MODEL_DEFAULTS.openai.maximumUsd)
      ? maximum
      : VISIBILITY_MODEL_DEFAULTS.openai.maximumUsd
  }
  if (!['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra'].includes(model)) return null
  const inputTokens = openAiInputLimit(webSearch)
  const worst = computeUsageUsd('openai', model, {
    inputTokens,
    cacheWriteTokens: inputTokens,
    outputTokens,
    searchCalls: webSearch ? 1 : 0,
  })
  const standard = VISIBILITY_MODEL_DEFAULTS.openai.maximumUsd
  return units(worst) > units(standard) ? worst : standard
}

export function usdToMaximumCents(usdAmount: string, eurPerUsd: string): number {
  const scaled = (units(usdAmount) * units(eurPerUsd)) / scale
  const cents = ceilingCents(decimal(scaled, scale))
  return Math.max(1, cents)
}

export function usdToActualCents(
  usdAmount: string | null,
  eurPerUsd: string | null,
  capCents: number,
): number {
  if (capCents <= 0) return 0
  if (!usdAmount || !eurPerUsd) return capCents
  try {
    const cents = usdCostCents(usdAmount, eurPerUsd)
    return Math.min(capCents, Math.max(0, cents))
  } catch {
    return capCents
  }
}

// What the balance pays for one answer: the actual purchase with the markup of the channel.
export function answerCharge(
  channel: PurchaseChannel,
  usdAmount: string | null,
  eurPerUsd: string | null,
  capCents: number,
) {
  if (channel === 'selfhost' || !usdAmount || !eurPerUsd || capCents <= 0)
    return usdToActualCents(usdAmount, eurPerUsd, capCents)
  try {
    return Math.min(capCents, channelCents(channel, usdAmount, eurPerUsd))
  } catch {
    return capCents
  }
}

export function sumDecimalAmounts(values: readonly string[]): string {
  const total = values.reduce((acc, value) => {
    const parsed = DecimalAmount.safeParse(value)
    return parsed.success ? acc + units(parsed.data) : acc
  }, 0n)
  return DecimalAmount.parse(decimal(total, scale))
}

export function buildProviderOffer(params: {
  provider: VisibilityProvider
  model?: string
  outputTokens?: number
  webSearch?: boolean
  estimatedUsd?: string | null
  maximumUsd?: string | null
  eurPerUsd?: string | null
  priceVersion?: number | null
  validUntil?: number | null | undefined
  searchUsd?: string | undefined
  profileInput: unknown
  // The installation operator's own key. Same rule as a direct DataForSEO account.
  payer?: 'operator'
  via?: 'openrouter' | 'connect'
  // The supplier whose search fee applies.
  account?: VisibilityProvider
  // A sale from the balance contains the markup of its channel.
  channel?: PurchaseChannel | undefined
}): VisibilityOffer {
  const spec = VISIBILITY_MODEL_DEFAULTS[params.provider]
  const model = ModelId.parse(params.model ?? spec.defaultModel)
  const paid = params.provider !== 'local'
  const webSearch = params.webSearch ?? spec.webSearch
  const outputTokens = params.outputTokens ?? spec.outputTokens

  if (!paid) {
    return VisibilityOffer.parse({
      provider: 'local',
      label: spec.label,
      model,
      profile: digest(JSON.stringify(params.profileInput)),
      webSearch: false,
      paid: false,
      maximumCents: 0,
      estimatedUsd: null,
      maximumUsd: null,
      eurPerUsd: null,
      unitFeeUsd: null,
      priceVersion: null,
      outputTokens,
    })
  }

  const eurPerUsd = DecimalAmount.parse(params.eurPerUsd ?? DEFAULT_EUR_PER_USD)
  if (units(eurPerUsd) === 0n) throw new Fault('invalid_request')
  const maximumUsd = DecimalAmount.parse(params.maximumUsd ?? spec.maximumUsd ?? '0.05')
  const estimate = DecimalAmount.parse(params.estimatedUsd ?? spec.estimatedUsd ?? maximumUsd)
  const estimatedUsd = units(estimate) > units(maximumUsd) ? maximumUsd : estimate
  const externalCents = usdToMaximumCents(maximumUsd, eurPerUsd)
  // The self-hosting channel charges no wallet (pricing.ts). The external
  // maximum still binds the operator limit and the receipt.
  const maximumCents =
    params.payer === 'operator'
      ? quotePrice({
          channel: 'selfhost',
          priceVersion: params.priceVersion ?? 1,
          currency: 'EUR',
          eurPerUnit: '1',
          lines: [{ id: 'answer', quantity: 1, unitPrice: decimal(BigInt(externalCents), 100n) }],
        }).maximumCents
      : params.channel && params.channel !== 'selfhost'
        ? channelCents(params.channel, maximumUsd, eurPerUsd)
        : externalCents
  const pv = params.priceVersion ?? 1

  return VisibilityOffer.parse({
    provider: params.provider,
    label: spec.label,
    model,
    profile: digest(
      JSON.stringify([
        params.provider,
        model,
        webSearch,
        outputTokens,
        maximumCents,
        maximumUsd,
        eurPerUsd,
        params.profileInput,
        ...(params.payer ? [params.payer] : []),
      ]),
    ),
    webSearch,
    paid: true,
    maximumCents,
    estimatedUsd,
    maximumUsd,
    eurPerUsd,
    unitFeeUsd: webSearch
      ? (params.searchUsd ?? searchFeeUsd(params.account ?? params.provider, model))
      : null,
    priceVersion: pv,
    ...(params.validUntil != null && { validUntil: params.validUntil }),
    outputTokens,
    ...(params.via && { via: params.via }),
    ...(params.payer && { payer: params.payer, externalMaximumCents: externalCents }),
  })
}
