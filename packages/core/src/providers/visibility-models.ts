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
    cachedInputUsdPer1M: '0.1875',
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
    cachedInputUsdPer1M: '0.20',
    outputUsdPer1M: '10.00',
  },
  openrouter: {
    label: 'OpenRouter',
    // Any model of the OpenRouter catalogue, named with its maker prefix.
    defaultModel: 'openai/gpt-5.2',
    webSearch: true,
    outputTokens: 2048,
    // Exa web search, up to five results.
    unitFeeUsd: '0.007',
    estimatedUsd: '0.03',
    // Bounded by openRouterPriceCap: prompt and answer tokens plus one search.
    maximumUsd: '0.12',
    inputUsdPer1M: '5',
    cachedInputUsdPer1M: '5',
    outputUsdPer1M: '20',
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
  'gpt-6.3-astra': { inputUsdPer1M: '8.00', cachedInputUsdPer1M: '0.80', outputUsdPer1M: '32.00' },
  'gemini-3.8-flash': { inputUsdPer1M: '0.75', cachedInputUsdPer1M: '0.1875', outputUsdPer1M: '3.75' },
  'perplexity/sonar': { inputUsdPer1M: '0.25', cachedInputUsdPer1M: '0.0625', outputUsdPer1M: '2.50' },
  'claude-sonnet-5-5': { inputUsdPer1M: '2.00', cachedInputUsdPer1M: '0.20', outputUsdPer1M: '10.00' },
  'claude-haiku-5-5': { inputUsdPer1M: '0.10', cachedInputUsdPer1M: '0.01', outputUsdPer1M: '0.50' },
  'claude-opus-5-5': { inputUsdPer1M: '4.00', cachedInputUsdPer1M: '0.40', outputUsdPer1M: '20.00' },
}

export const ModelId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,99}$/)
export const DEFAULT_EUR_PER_USD = '0.92'

const MILLION = 1_000_000n

export function computeUsageUsd(
  provider: VisibilityProvider,
  model: string,
  counts: {
    inputTokens?: number
    cachedInputTokens?: number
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
      BigInt(outputTokens) * units(rates.outputUsdPer1M)) /
    MILLION
  const searchCostScaled = BigInt(searches) * units(spec.unitFeeUsd ?? '0')
  return DecimalAmount.parse(decimal(tokenCostScaled + searchCostScaled, scale))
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
  const estimatedUsd = DecimalAmount.parse(params.estimatedUsd ?? spec.estimatedUsd ?? maximumUsd)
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
    unitFeeUsd: spec.unitFeeUsd,
    priceVersion: pv,
    outputTokens,
    ...(params.payer && { payer: params.payer, externalMaximumCents: externalCents }),
  })
}
