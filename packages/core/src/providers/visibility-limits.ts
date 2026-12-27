import { boundedGemini, computeUsageUsd, storedMaximum, type StoredTariff } from './visibility-models.ts'
import { decimal, units } from '../amount.ts'

type Provider = 'gemini' | 'anthropic' | 'perplexity'
type Options = {
  maxSearchUses?: number | undefined
  webSearchToolType?: string | undefined
  preset?: string | undefined
}

export const flashLite = 'gemini-2.5-flash-lite'
export const hydra = 'perplexity/hydra-1-flash'
export const searchLimit = 3
export const basicSearch = 'web_search_20250305'
export const contextLimit = 1_048_576
const flashPriceChange = Date.UTC(2027, 0, 1)

// Standard Flash 3.8 input, cache reads and output all double together.
// The invoice remains authoritative. https://aistudio.google.com/docs/pricing
export function geminiUsageUsd(
  model: string,
  usage: Parameters<typeof computeUsageUsd>[2],
  at: number,
  tariff?: StoredTariff,
) {
  const usd = computeUsageUsd('gemini', model, usage, tariff)
  return model === 'gemini-3.8-flash' && at >= flashPriceChange ? decimal(units(usd) * 2n) : usd
}

// max_tokens is per sampling call. Each synchronous request starts once and
// may loop up to ten times, even on a max_uses_exceeded tool error. Never
// continue pause_turn or use the higher batch limit.
// https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons
// https://platform.claude.com/docs/en/api/messages/create
export function claudeTokenLimits(webSearch: boolean, maxTokens: number) {
  const calls = webSearch ? 11 : 1
  return { inputTokens: 1_000_000 * calls, outputTokens: maxTokens * calls }
}

// Only direct, standard-tier requests. Unknown models and unbounded tools
// have no quote. Never replace the selected model or silently turn off search.
export function visibilityMaximumUsd(
  provider: Provider,
  model: string,
  outputTokens: number,
  webSearch: boolean,
  options: Options = {},
  tariff?: StoredTariff,
): string | null {
  if (!Number.isInteger(outputTokens) || outputTokens < 128 || outputTokens > 8192) return null
  if (provider === 'perplexity') {
    // max_steps limits turns, not invocations. Parallel calls are not a
    // request setting. https://docs.perplexity.ai/docs/agent-api/effort
    if (model !== hydra || webSearch || options.preset !== undefined) return null
    return computeUsageUsd(provider, model, { inputTokens: contextLimit, outputTokens })
  }
  if (provider === 'gemini') {
    // 2.5 Flash-Lite bills once per grounded prompt. Gemini 3+ omits
    // billable queries. https://aistudio.google.com/docs/google-search
    if (tariff && boundedGemini(model) && tariff.context <= contextLimit)
      return storedMaximum(tariff, contextLimit, outputTokens, webSearch ? 1 : 0)
    if (model === flashLite)
      return computeUsageUsd(provider, model, {
        inputTokens: contextLimit,
        outputTokens,
        searchCalls: webSearch ? 1 : 0,
      })
    if (model !== 'gemini-3.8-flash' || webSearch) return null
    // The full output window covers hidden reasoning. Reserve the higher
    // rates from 2027-01-01. https://aistudio.google.com/docs/pricing
    return geminiUsageUsd(model, { inputTokens: contextLimit, outputTokens: 65_536 }, flashPriceChange)
  }
  // Basic web search only. Dynamic filtering can run extra code. Include
  // a complete input context for each continuation and automatic 5m writes.
  // https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool
  const known = ['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-sonnet-5-5', 'claude-opus-5-5']
  if (tariff ? tariff.context > 1_000_000 : !known.includes(model)) return null
  const uses = options.maxSearchUses ?? searchLimit
  if (
    webSearch &&
    (!Number.isInteger(uses) ||
      uses < 1 ||
      uses > 10 ||
      (options.webSearchToolType ?? basicSearch) !== basicSearch)
  )
    return null
  const searchCalls = webSearch ? uses : 0
  const limits = claudeTokenLimits(webSearch, outputTokens)
  if (tariff) return storedMaximum(tariff, limits.inputTokens, limits.outputTokens, searchCalls)
  return computeUsageUsd(provider, model, {
    ...limits,
    cacheWriteTokens: webSearch ? limits.inputTokens : 0,
    searchCalls,
  })
}
