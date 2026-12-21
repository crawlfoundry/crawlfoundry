import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { VisibilityOffer, type VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import { digest } from '../access.ts'
import { decimal, scale, units } from '../amount.ts'
import { Fault } from '../fault.ts'
import { ceilingCents, quotePrice, usdCostCents } from '../pricing.ts'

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
const routerDefault = {
  context: 400_000,
  prompt: 1.75,
  completion: 14,
  endpoint: 'openai',
  snapshot: '20251211',
}
const routerSearchUsd = '0.007' // One Exa auto request with up to ten results.
const routerTariffs = new Map([
  ['openai/gpt-5.2', routerDefault],
  [
    'openai/gpt-5-mini',
    { context: 400_000, prompt: 0.25, completion: 2, endpoint: 'azure', snapshot: '2025-08-07' },
  ],
  [
    'openai/gpt-4o-mini',
    { context: 128_000, prompt: 0.15, completion: 0.6, endpoint: 'openai', snapshot: '2024-07-18' },
  ],
])

export function openRouterTariff(model: string): Readonly<typeof routerDefault> | undefined {
  return routerTariffs.get(model)
}

export function openRouterMaximumUsd(
  model: string,
  outputTokens: number,
  webSearch: boolean,
): string | null {
  const tariff = openRouterTariff(model)
  if (!tariff || !Number.isInteger(outputTokens) || outputTokens < 128 || outputTokens > 2048)
    return null
  const input = BigInt(tariff.context) * units(String(tariff.prompt))
  const output = BigInt(outputTokens) * units(String(tariff.completion))
  return decimal((input + output) / 1_000_000n + (webSearch ? units(routerSearchUsd) : 0n))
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
    // Active consumer Flash tier model in Gemini API (Dec 2026; gemini-3.5-flash is deprecated).
    defaultModel: 'gemini-3.8-flash',
    webSearch: true,
    outputTokens: 2048,
    unitFeeUsd: '0.014',
    estimatedUsd: '0.02',
    maximumUsd: '0.06',
    inputUsdPer1M: '0.75',
    cachedInputUsdPer1M: '0.075',
    outputUsdPer1M: '3.75',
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
    // Consumer claude.ai Free & Pro default model (Claude Sonnet 5.5).
    defaultModel: 'claude-sonnet-5-5',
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
    defaultModel: 'openai/gpt-5.2',
    webSearch: true,
    outputTokens: 2048,
    // Exa web search, up to five results.
    unitFeeUsd: routerSearchUsd,
    estimatedUsd: '0.03',
    maximumUsd: DecimalAmount.parse(openRouterMaximumUsd('openai/gpt-5.2', 2048, true)),
    inputUsdPer1M: String(routerDefault.prompt),
    cachedInputUsdPer1M: '0.175',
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
  'gemini-3.8-flash': { inputUsdPer1M: '0.75', cachedInputUsdPer1M: '0.075', outputUsdPer1M: '3.75' },
  'perplexity/hydra-1-flash': {
    inputUsdPer1M: '0.15',
    cachedInputUsdPer1M: '0.03',
    outputUsdPer1M: '0.50',
  },
  'perplexity/sonar': { inputUsdPer1M: '0.25', cachedInputUsdPer1M: '0.0625', outputUsdPer1M: '2.50' },
  'claude-sonnet-5-5': { inputUsdPer1M: '2.00', cachedInputUsdPer1M: '0.10', outputUsdPer1M: '10.00' },
  'claude-haiku-5-5': { inputUsdPer1M: '0.10', cachedInputUsdPer1M: '0.01', outputUsdPer1M: '0.50' },
  'claude-opus-5-5': { inputUsdPer1M: '4.00', cachedInputUsdPer1M: '0.20', outputUsdPer1M: '20.00' },
}

export const ModelId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,99}$/)
export const DEFAULT_EUR_PER_USD = '0.92'

const MILLION = 1_000_000n

function searchFeeUsd(provider: VisibilityProvider, model: string) {
  return provider === 'gemini' && model === 'gemini-2.5-flash-lite'
    ? '0.035'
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
): string {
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

export function openAiMaximumUsd(model: string, outputTokens: number, webSearch: boolean) {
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
  profileInput: unknown
  // The installation operator's own key. Same rule as a direct DataForSEO account.
  payer?: 'operator'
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
    unitFeeUsd: webSearch ? searchFeeUsd(params.provider, model) : null,
    priceVersion: pv,
    ...(params.validUntil != null && { validUntil: params.validUntil }),
    outputTokens,
    ...(params.payer && { payer: params.payer, externalMaximumCents: externalCents }),
  })
}
