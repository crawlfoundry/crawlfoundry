import type { Prompt } from '@crawlfoundry/contracts/documents'
import { providerSettings } from '@crawlfoundry/database'
import type { AiProviderKind, ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import type { DiscoveryLanguage } from '@crawlfoundry/contracts/keyword-discovery'
import type { InstallationProfile } from './provider-settings.ts'
import type { Transport } from './providers/provider-http.ts'
import type { VisibilityMeter } from './providers/visibility-providers.ts'
import {
  buildProviderOffer,
  openAiMaximumUsd,
  VISIBILITY_MODEL_DEFAULTS,
} from './providers/visibility-models.ts'
import { visibilityMaximumUsd } from './providers/visibility-limits.ts'
import { askOpenAiVisibility } from './providers/visibility-openai.ts'
import { askGeminiVisibility } from './providers/visibility-gemini.ts'
import { askAnthropicVisibility } from './providers/visibility-anthropic.ts'
import { askPerplexityVisibility } from './providers/visibility-perplexity.ts'
import {
  openRouterOrigin,
  askOpenRouter,
  fanoutTariff,
  type QueryOrigin,
} from './providers/fanout-openrouter.ts'
import { ceilingCents } from './pricing.ts'
import { eurOfCents, eurOfUsd, units } from './amount.ts'

// AI search fanout of keyword discovery. Each configured provider is asked a
// realistic user question with its built-in web search. The searches the model
// actually ran are harvested as observed queries. Answers are data. They never
// steer this code.
//
// Providers that report their searches: OpenAI (web_search_call action.query
// and action.queries), Gemini (groundingMetadata.webSearchQueries) and
// Anthropic (server_tool_use input.query). Over OpenRouter, OpenAI and
// Anthropic models report them too. Models that hide their searches on
// OpenRouter are asked which searches they would run. Those queries are
// stated, never observed: own cell state and own candidate source.
// Perplexity reports no query text. Its cells are not_exposed.
export const exposing = new Set<string>(['openai', 'gemini', 'anthropic'])
export type FanoutOrigin = QueryOrigin | 'none'
export function queryOrigin(provider: string, model: string): FanoutOrigin {
  if (provider === 'openrouter') return openRouterOrigin(model)
  return exposing.has(provider) ? 'observed' : 'none'
}

export type FanoutModel = {
  provider: AiProviderKind
  model: string
  maximumCents: number
  tariff?: string
  // What one cell usually costs. Only information beside the binding maximum.
  estimatedEur?: string
}
// The one standard model per maker, asked over OpenRouter. They follow the
// consumer defaults of the AI visibility registry (ChatGPT and Gemini), so a
// change of standard is one line there. There is no model choice: other
// models in the provider settings are not offered for discovery.
export const fanoutStandard = [
  {
    label: VISIBILITY_MODEL_DEFAULTS.openai.label,
    model: 'openai/' + VISIBILITY_MODEL_DEFAULTS.openai.defaultModel,
  },
  {
    label: VISIBILITY_MODEL_DEFAULTS.gemini.label,
    model: 'google/gemini-3.8-flash',
  },
] as const
const isStandard = (provider: string, model: string) =>
  provider === 'openrouter' && fanoutStandard.some((m) => m.model === model)
// The binding maximum of one cell of a configured provider, or null.
export function fanoutTarget(
  profile: InstallationProfile,
  provider: AiProviderKind,
  model: string,
): FanoutModel | null {
  const entry = profile.ai[provider]
  if (!entry) return null
  try {
    const route = provider === 'openrouter' ? fanoutTariff(model) : null
    const tokens = VISIBILITY_MODEL_DEFAULTS[provider].outputTokens
    const maximumUsd =
      provider === 'openrouter'
        ? route?.maximumUsd
        : provider === 'openai'
          ? openAiMaximumUsd(model, tokens, true)
          : visibilityMaximumUsd(provider, model, tokens, true)
    if (!maximumUsd) return null
    const offer = buildProviderOffer({
      provider,
      model,
      maximumUsd,
      webSearch: route ? route.calls > 0 : true,
      outputTokens: route?.output ?? tokens,
      eurPerUsd: entry.settings.eurPerUsd,
      priceVersion: 1,
      payer: 'operator',
      profileInput: {
        provider,
        model,
        discovery: true,
        ...(route ? { route } : {}),
        binding: providerSettings.priceBinding(entry),
      },
    })
    if (!offer.externalMaximumCents) return null
    return {
      provider,
      model,
      maximumCents: offer.externalMaximumCents,
      tariff: offer.profile,
      ...(route && { estimatedEur: eurOfUsd(route.estimatedUsd, entry.settings.eurPerUsd) }),
    }
  } catch {
    // A model name the price table cannot bind stays unavailable.
    return null
  }
}
// The standard models when OpenRouter is configured, else none.
export function fanoutModels(profile: InstallationProfile): (FanoutModel & { label: string })[] {
  return fanoutStandard.flatMap((m) => {
    const target = fanoutTarget(profile, 'openrouter', m.model)
    return target ? [{ ...target, label: m.label }] : []
  })
}

export type FanoutResult = {
  limited?: true
  // ok: observed searches. stated: searches the model named without running them.
  state: 'ok' | 'stated' | 'no_search' | 'not_exposed' | 'failed'
  queries: string[]
  // Charged cents, or the open reservation when the receipt is unknown.
  costCents: number
  // Every authorized part with its reported or tariff-derived cost. Null means
  // the provider may have accepted it without a receipt.
  parts: { part: number; costEur: string | null; receipt?: ProviderReceipt }[]
}
// Called right before each paid part leaves. False stops that part unsent.
export type FanoutAuthorize = (part: number, maximumEur: string) => Promise<boolean>

function asPrompt(
  text: string,
  seed: string,
  market: Prompt['market'],
  language: DiscoveryLanguage,
): Prompt {
  return {
    kind: 'prompt',
    text,
    market,
    // The answer instruction only knows German and English. The question itself
    // keeps its language.
    language: language === 'de' ? 'de' : 'en',
    brand: seed.slice(0, 120),
    tracked: false,
  }
}

type Question = { text: string; seed: string; market: Prompt['market']; language: DiscoveryLanguage }
type Reply = Pick<FanoutResult, 'queries' | 'state'> & {
  usd: string | null
  receipt?: ProviderReceipt | undefined
}

async function requestCell(
  target: FanoutModel,
  apiKey: string,
  question: Question,
  requestId: string,
  gate: () => Promise<boolean>,
  send?: Transport,
): Promise<Reply> {
  const { provider, model } = target
  if (provider === 'openrouter') {
    const result = await askOpenRouter({ apiKey, model }, question, gate, send)
    const receipt = result.receipt
    if (result.kind === 'failed') {
      const usd = result.billedNoAnswerUsd ?? (result.confirmedUnbilled ? '0' : null)
      return { state: 'failed', queries: [], usd, receipt }
    }
    const { queries, searches } = result
    // A hidden or empty result never buys a fallback.
    const state = queries.length
      ? openRouterOrigin(model) === 'stated'
        ? 'stated'
        : 'ok'
      : searches
        ? 'not_exposed'
        : 'no_search'
    return { state, queries, usd: result.actualUsd, receipt }
  }
  const ask = {
    openai: askOpenAiVisibility,
    gemini: askGeminiVisibility,
    anthropic: askAnthropicVisibility,
    perplexity: askPerplexityVisibility,
  }[provider]
  const prompt = asPrompt(question.text, question.seed, question.market, question.language)
  const result = await ask(
    { apiKey, model, webSearch: true, ...(provider === 'openai' && { forceSearch: true }) },
    prompt,
    requestId,
    gate,
    send,
  )
  const receipt = result.receipt?.supplier
  if (result.kind === 'failed')
    return { state: 'failed', queries: [], usd: result.confirmedUnbilled ? '0' : null, receipt }
  // The token tariff may provide an estimate. Only a separate supplier
  // amount belongs on the invoice. Missing usage never proves a zero cost.
  const usd = receipt?.usd ?? result.actualUsd
  if (!receipt?.hash || !usd || (receipt.usd === null && units(usd) === 0n))
    return { state: 'failed', queries: [], usd: null, receipt }
  const queries = result.followUps
  return {
    state: queries.length ? 'ok' : exposing.has(provider) ? 'no_search' : 'not_exposed',
    queries,
    usd,
    receipt,
  }
}

export async function askFanout(
  profile: InstallationProfile,
  meter: VisibilityMeter,
  target: FanoutModel,
  question: Question,
  requestId: string,
  authorize: FanoutAuthorize,
  send?: Transport,
): Promise<FanoutResult> {
  const entry = profile.ai[target.provider]
  const live = fanoutTarget(profile, target.provider, target.model)
  const refused: FanoutResult = { state: 'failed', queries: [], costCents: 0, parts: [] }
  if (
    !entry ||
    !live ||
    !meter.current ||
    live.maximumCents !== target.maximumCents ||
    live.tariff !== target.tariff ||
    !(entry.settings.models.includes(target.model) || isStandard(target.provider, target.model))
  )
    return refused
  const { provider, maximumCents } = live
  const binding = providerSettings.priceBinding(entry)
  const {
    apiKey,
    settings: { eurPerUsd },
  } = entry
  const decision = await meter.reserve(provider, requestId, maximumCents, binding)
  if (decision !== 'ok') return decision === 'limit' ? { ...refused, limited: true } : refused

  let intent: Promise<boolean> | undefined
  let reply: Reply
  try {
    reply = await requestCell(
      live,
      apiKey,
      question,
      requestId,
      async () => {
        intent = authorize(0, eurOfCents(maximumCents))
        return (
          (await intent) && (await meter.current?.(provider, requestId, maximumCents, binding)) === true
        )
      },
      send,
    )
  } catch {
    reply = { state: 'failed', queries: [], usd: null }
  }
  // The transport maps authorization errors to a refusal. A lost lease must
  // propagate instead of settling the next worker's shared reservation at zero.
  const allowed = await intent
  const { receipt, usd } = reply
  let costEur = !allowed ? '0' : usd === null ? null : eurOfUsd(usd, eurPerUsd)
  if (costEur !== null && ceilingCents(costEur) > maximumCents) costEur = null
  // An open reservation already counts at the maximum. Never record the
  // maximum as an actual charge, or repeat an uncertain settlement.
  const costCents = costEur === null ? maximumCents : ceilingCents(costEur)
  if (costEur !== null) {
    try {
      if ((await meter.settle(requestId, costCents)) !== true) costEur = null
    } catch {
      costEur = null
    }
  }
  const parts = allowed ? [{ part: 0, costEur, ...(receipt ? { receipt } : {}) }] : []
  if (!allowed || costEur === null) return { state: 'failed', queries: [], costCents, parts }
  return { state: reply.state, queries: reply.queries, costCents, parts }
}
