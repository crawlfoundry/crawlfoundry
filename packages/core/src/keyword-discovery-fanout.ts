import type { Prompt } from '@crawlfoundry/contracts/documents'
import type { AiProviderKind } from '@crawlfoundry/contracts/provider-settings'
import type { DiscoveryLanguage } from '@crawlfoundry/contracts/keyword-discovery'
import type { InstallationProfile } from './provider-settings.ts'
import type { Transport } from './providers/provider-http.ts'
import type { VisibilityMeter } from './providers/visibility-providers.ts'
import type { ProviderOutcome } from './providers/visibility-normalize.ts'
import { buildProviderOffer, VISIBILITY_MODEL_DEFAULTS } from './providers/visibility-models.ts'
import { askOpenAiVisibility } from './providers/visibility-openai.ts'
import { askGeminiVisibility } from './providers/visibility-gemini.ts'
import { askAnthropicVisibility } from './providers/visibility-anthropic.ts'
import { askPerplexityVisibility } from './providers/visibility-perplexity.ts'
import {
  openRouterOrigin,
  searchOpenRouter,
  statedMaximumUsd,
  statedOpenRouter,
  type OpenRouterOutcome,
  type QueryOrigin,
} from './providers/fanout-openrouter.ts'
import { ceilingCents, usdCostCents } from './pricing.ts'
import { decimal, eurOfCents, eurOfUsd, units } from './amount.ts'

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

export type FanoutModel = { provider: AiProviderKind; model: string; maximumCents: number }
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
    model: 'google/' + VISIBILITY_MODEL_DEFAULTS.gemini.defaultModel,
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
    const offer = buildProviderOffer({
      provider,
      model,
      webSearch: true,
      eurPerUsd: entry.settings.eurPerUsd,
      priceVersion: 1,
      payer: 'operator',
      profileInput: { provider, model, discovery: true },
    })
    if (!offer.externalMaximumCents) return null
    // An OpenRouter cell may add one stated request after the search.
    const stated =
      provider === 'openrouter' ? usdCostCents(statedMaximumUsd, entry.settings.eurPerUsd) : 0
    return { provider, model, maximumCents: offer.externalMaximumCents + stated }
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
  // ok: observed searches. stated: searches the model named without running them.
  state: 'ok' | 'stated' | 'no_search' | 'not_exposed' | 'failed'
  queries: string[]
  // Recorded in the operator ledger for this request, in whole cents.
  costCents: number
  // Every part that was allowed to leave, with its exact EUR cost. Null means
  // the provider may have accepted it without a receipt.
  parts: { part: number; costEur: string | null }[]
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

export async function askFanout(
  profile: InstallationProfile,
  meter: VisibilityMeter,
  target: FanoutModel,
  question: { text: string; seed: string; market: Prompt['market']; language: DiscoveryLanguage },
  requestId: string,
  authorize: FanoutAuthorize,
  send?: Transport,
): Promise<FanoutResult> {
  const entry = profile.ai[target.provider]
  if (
    !entry ||
    !(entry.settings.models.includes(target.model) || isStandard(target.provider, target.model))
  )
    return { state: 'failed', queries: [], costCents: 0, parts: [] }
  const decision = await meter.reserve(target.provider, requestId, target.maximumCents)
  if (decision !== 'ok') return { state: 'failed', queries: [], costCents: 0, parts: [] }
  if (target.provider === 'openrouter')
    return askOpenRouterFanout(entry, meter, target, question, requestId, authorize, send)
  // The key travels only in the provider's header, never in the prompt.
  const config = {
    apiKey: entry.apiKey,
    model: target.model,
    webSearch: true,
    eurPerUsd: entry.settings.eurPerUsd,
  }
  const prompt = asPrompt(question.text, question.seed, question.market, question.language)
  const maximumEur = eurOfCents(target.maximumCents)
  let allowed = false
  const gate = async () => (allowed = await authorize(0, maximumEur))
  let outcome: ProviderOutcome
  try {
    const ask = {
      openai: askOpenAiVisibility,
      gemini: askGeminiVisibility,
      anthropic: askAnthropicVisibility,
      perplexity: askPerplexityVisibility,
    }[target.provider]
    outcome = await ask(
      target.provider === 'openai' ? { ...config, forceSearch: true } : config,
      prompt,
      requestId,
      gate,
      send,
    )
  } catch {
    outcome = { kind: 'failed', issue: 'unavailable', confirmedUnbilled: false }
  }
  const part = partCost(outcome, maximumEur, entry.settings.eurPerUsd)
  const parts = allowed ? [{ part: 0, costEur: part }] : []
  // Without a receipt the reserved maximum stays in the operator ledger.
  const costCents = !allowed ? 0 : part === null ? target.maximumCents : ledgerCents(part)
  await meter.settle(requestId, costCents)
  if (outcome.kind === 'failed') return { state: 'failed', queries: [], costCents, parts }
  const queries = outcome.followUps
  return {
    state: queries.length ? 'ok' : exposing.has(target.provider) ? 'no_search' : 'not_exposed',
    queries,
    costCents,
    parts,
  }
}

type Outcome =
  { kind: 'failed'; confirmedUnbilled: boolean } | { kind: string; actualUsd?: string | null }
// Exact EUR of one part: the reported usage, zero for a confirmed refusal,
// the maximum for an answer without usage, null without any receipt.
function partCost(outcome: Outcome, maximumEur: string, eurPerUsd: string) {
  if (outcome.kind === 'failed')
    return 'confirmedUnbilled' in outcome && outcome.confirmedUnbilled ? '0' : null
  const usd = 'actualUsd' in outcome ? outcome.actualUsd : null
  return usd ? eurOfUsd(usd, eurPerUsd) : maximumEur
}
function ledgerCents(eur: string) {
  return Math.min(ceilingCents(eur), 100000000)
}

type Entry = NonNullable<InstallationProfile['ai'][AiProviderKind]>
// Runs after askFanout reserved the cell maximum for this request id.
async function askOpenRouterFanout(
  entry: Entry,
  meter: VisibilityMeter,
  target: FanoutModel,
  question: { text: string; market: Prompt['market']; language: DiscoveryLanguage },
  requestId: string,
  authorize: FanoutAuthorize,
  send?: Transport,
): Promise<FanoutResult> {
  const config = { apiKey: entry.apiKey, model: target.model }
  const ask = { text: question.text, market: question.market, language: question.language }
  const statedCents = usdCostCents(statedMaximumUsd, entry.settings.eurPerUsd)
  const parts: { part: number; outcome: OpenRouterOutcome; maximumEur: string; allowed: boolean }[] = []
  const call = async (
    run: (gate: () => Promise<boolean>) => Promise<OpenRouterOutcome>,
    maximumCents: number,
  ) => {
    const part = { part: parts.length, maximumEur: eurOfCents(maximumCents), allowed: false }
    const gate = async () => (part.allowed = await authorize(part.part, part.maximumEur))
    let outcome: OpenRouterOutcome
    try {
      outcome = await run(gate)
    } catch {
      outcome = { kind: 'failed', confirmedUnbilled: false }
    }
    parts.push({ ...part, outcome })
    return outcome
  }
  let state: FanoutResult['state'] = 'failed'
  let queries: string[] = []
  let searched = 0
  const origin = openRouterOrigin(target.model)
  if (origin !== 'stated') {
    const found = await call(
      (gate) => searchOpenRouter(config, ask, gate, send),
      Math.max(0, target.maximumCents - statedCents),
    )
    if (found.kind === 'completed') {
      searched = found.searches
      if (found.queries.length) [state, queries] = ['ok', found.queries]
    }
  }
  if (state !== 'ok' && (parts.length === 0 || parts[0]?.outcome.kind === 'completed')) {
    const named = await call((gate) => statedOpenRouter(config, ask, gate, send), statedCents)
    if (named.kind === 'completed' && named.queries.length) [state, queries] = ['stated', named.queries]
    else if (named.kind === 'completed' || parts.length > 1)
      state = searched ? 'not_exposed' : 'no_search'
  }
  const sent = parts
    .filter((p) => p.allowed)
    .map((p) => ({
      part: p.part,
      costEur: partCost(p.outcome, p.maximumEur, entry.settings.eurPerUsd),
      maximumEur: p.maximumEur,
    }))
  // The ledger rounds once per request. A part without receipt counts with its maximum.
  const exact = sent.reduce((sum, p) => sum + units(p.costEur ?? p.maximumEur), 0n)
  const costCents = ledgerCents(decimal(exact))
  await meter.settle(requestId, costCents)
  return {
    state,
    queries,
    costCents,
    parts: sent.map(({ part, costEur }) => ({ part, costEur })),
  }
}
