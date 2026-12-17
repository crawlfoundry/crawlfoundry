import type { Prompt } from '@crawlfoundry/contracts/documents'
import type { AiProviderKind } from '@crawlfoundry/contracts/provider-settings'
import type { DiscoveryLanguage } from '@crawlfoundry/contracts/keyword-discovery'
import type { InstallationProfile } from './provider-settings.ts'
import type { Transport } from './providers/provider-http.ts'
import type { VisibilityMeter } from './providers/visibility-providers.ts'
import type { ProviderOutcome } from './providers/visibility-normalize.ts'
import { buildProviderOffer } from './providers/visibility-models.ts'
import { askOpenAiVisibility } from './providers/visibility-openai.ts'
import { askGeminiVisibility } from './providers/visibility-gemini.ts'
import { askAnthropicVisibility } from './providers/visibility-anthropic.ts'
import { askPerplexityVisibility } from './providers/visibility-perplexity.ts'
import { askOpenRouterVisibility } from './providers/visibility-openrouter.ts'
import { usdCostCents } from './pricing.ts'

// AI search fanout of keyword discovery. Each configured provider is asked a
// realistic user question with its built-in web search. The searches the model
// actually ran are harvested. Answers are data. They never steer this code.
//
// Providers that report their searches: OpenAI (web_search_call action.query
// and action.queries), Gemini (groundingMetadata.webSearchQueries) and
// Anthropic (server_tool_use input.query). Perplexity and OpenRouter document
// citations and search counts but no query text. Their cells are not_exposed.
export const exposing = new Set<string>(['openai', 'gemini', 'anthropic'])

export type FanoutModel = { provider: AiProviderKind; model: string; maximumCents: number }
// Every allowed model of every configured AI provider, with its binding maximum per request.
export function fanoutModels(profile: InstallationProfile): FanoutModel[] {
  const out: FanoutModel[] = []
  for (const [provider, entry] of Object.entries(profile.ai) as [
    AiProviderKind,
    NonNullable<InstallationProfile['ai'][AiProviderKind]>,
  ][]) {
    for (const model of entry.settings.models) {
      try {
        const offer = buildProviderOffer({
          provider,
          model,
          webSearch: true,
          eurPerUsd: entry.settings.eurPerUsd,
          priceVersion: 1,
          payer: 'operator',
          profileInput: { provider, model, discovery: true },
        })
        if (offer.externalMaximumCents)
          out.push({ provider, model, maximumCents: offer.externalMaximumCents })
      } catch {
        // A model name the price table cannot bind stays unavailable.
      }
    }
  }
  return out
}

export type FanoutResult = {
  state: 'ok' | 'no_search' | 'not_exposed' | 'failed'
  queries: string[]
  costCents: number
  // Only an explicit refusal before sending releases the reservation.
  unbilled: boolean
}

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

export async function askFanout(
  profile: InstallationProfile,
  meter: VisibilityMeter,
  target: FanoutModel,
  question: { text: string; seed: string; market: Prompt['market']; language: DiscoveryLanguage },
  requestId: string,
  authorize: () => Promise<boolean>,
  send?: Transport,
): Promise<FanoutResult> {
  const entry = profile.ai[target.provider]
  if (!entry || !entry.settings.models.includes(target.model))
    return { state: 'failed', queries: [], costCents: 0, unbilled: true }
  const decision = await meter.reserve(target.provider, requestId, target.maximumCents)
  if (decision !== 'ok') return { state: 'failed', queries: [], costCents: 0, unbilled: true }
  // The key travels only in the provider's header, never in the prompt.
  const config = {
    apiKey: entry.apiKey,
    model: target.model,
    webSearch: true,
    eurPerUsd: entry.settings.eurPerUsd,
  }
  const prompt = asPrompt(question.text, question.seed, question.market, question.language)
  let outcome: ProviderOutcome
  try {
    const ask = {
      openai: askOpenAiVisibility,
      gemini: askGeminiVisibility,
      anthropic: askAnthropicVisibility,
      perplexity: askPerplexityVisibility,
      openrouter: askOpenRouterVisibility,
    }[target.provider]
    outcome = await ask(config, prompt, requestId, authorize, send)
  } catch {
    outcome = { kind: 'failed', issue: 'unavailable', confirmedUnbilled: false }
  }
  if (outcome.kind === 'failed') {
    const costCents = outcome.confirmedUnbilled ? 0 : target.maximumCents
    await meter.settle(requestId, costCents)
    return { state: 'failed', queries: [], costCents, unbilled: outcome.confirmedUnbilled }
  }
  // Without a usage figure the reserved maximum stays the recorded cost.
  const costCents = outcome.actualUsd
    ? Math.min(usdCostCents(outcome.actualUsd, entry.settings.eurPerUsd), 100000000)
    : target.maximumCents
  await meter.settle(requestId, costCents)
  const queries = outcome.followUps
  return {
    state: queries.length ? 'ok' : exposing.has(target.provider) ? 'no_search' : 'not_exposed',
    queries,
    costCents,
    unbilled: false,
  }
}
