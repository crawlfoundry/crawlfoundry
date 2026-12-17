import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import type { VisibilityOffer, VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import type { Scope } from '@crawlfoundry/database'
import type { Transport } from './provider-http.ts'
import { ProviderResponse } from './provider-http.ts'
import { ProviderError } from '../fault.ts'
import type { SupplierSource } from './market-supplier.ts'
import { usdCostCents } from '../pricing.ts'
import { AnthropicVisibilityConfig, askAnthropicVisibility } from './visibility-anthropic.ts'
import {
  DataForSeoVisibilityConfig,
  askDataForSeoVisibility,
  reconcileDataForSeoVisibility,
} from './visibility-dataforseo.ts'
import { GeminiVisibilityConfig, askGeminiVisibility } from './visibility-gemini.ts'
import {
  DEFAULT_EUR_PER_USD,
  VISIBILITY_MODEL_DEFAULTS,
  buildProviderOffer,
} from './visibility-models.ts'
import { extractBrands, type ProviderOutcome } from './visibility-normalize.ts'
import { OpenAiVisibilityConfig, askOpenAiVisibility } from './visibility-openai.ts'
import { PerplexityVisibilityConfig, askPerplexityVisibility } from './visibility-perplexity.ts'
import { OpenRouterVisibilityConfig, askOpenRouterVisibility } from './visibility-openrouter.ts'
import { LocalVisibility, localVisibility } from './visibility-local.ts'

export const VisibilityProviders = z.strictObject({
  eurPerUsd: DecimalAmount.optional(),
  simulated: z.boolean().optional(),
  openai: OpenAiVisibilityConfig.optional(),
  gemini: GeminiVisibilityConfig.optional(),
  perplexity: PerplexityVisibilityConfig.optional(),
  anthropic: AnthropicVisibilityConfig.optional(),
  openrouter: OpenRouterVisibilityConfig.optional(),
  dataforseo: DataForSeoVisibilityConfig.optional(),
  googleAiOverview: z
    .strictObject({ model: z.string().optional(), enabled: z.boolean().optional() })
    .optional(),
  googleAiMode: z
    .strictObject({ model: z.string().optional(), enabled: z.boolean().optional() })
    .optional(),
  local: LocalVisibility.optional(),
})
export type VisibilityProviders = z.infer<typeof VisibilityProviders>

export type VisibilityConfig =
  | LocalVisibility
  | (VisibilityProviders & {
      transports?: Partial<Record<VisibilityProvider, Transport>> | undefined
    })

function isLocalOnly(config: VisibilityConfig): config is LocalVisibility {
  return 'local' in config && config.local === true
}

function supplierToDataForSeo(
  source: SupplierSource | undefined,
  scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
  now = Date.now(),
): DataForSeoVisibilityConfig | undefined {
  const supplier = typeof source === 'function' ? scope && source(scope) : source
  if (!supplier || supplier.validUntil <= now || !supplier.dataforseo) return undefined
  if (
    scope &&
    (supplier.workspaceId !== scope.site ||
      supplier.organizationId !== scope.org ||
      supplier.customerId !== scope.customer)
  )
    return undefined
  return {
    login: supplier.dataforseo.login,
    password: supplier.dataforseo.password,
    eurPerUsd: supplier.dataforseo.eurPerUsd,
    simulated: supplier.simulated,
  }
}

// Operator-paid providers from the installation settings. The meter
// reserves each request's maximum against the operator's limit before it is
// sent and records the actual cost afterwards.
export type InstallationVisibility = Pick<
  VisibilityProviders,
  'openai' | 'gemini' | 'perplexity' | 'anthropic' | 'openrouter' | 'dataforseo'
>
export type VisibilityMeter = {
  reserve: (kind: string, ref: string, maximumCents: number) => Promise<string>
  settle: (ref: string, costCents: number) => Promise<unknown>
}
const meterKind = (provider: VisibilityProvider) =>
  provider === 'google_ai_overview' || provider === 'google_ai_mode' ? 'dataforseo' : provider

export function createVisibilityRegistry(initial?: VisibilityConfig, initialSupplier?: SupplierSource) {
  let supplier = initialSupplier
  let operator: InstallationVisibility = {}
  let meter: VisibilityMeter | undefined
  const base: VisibilityProviders & {
    transports?: Partial<Record<VisibilityProvider, Transport>> | undefined
  } =
    initial === undefined
      ? {}
      : isLocalOnly(initial)
        ? { local: LocalVisibility.parse(initial) }
        : (() => {
            const { transports, ...rest } = initial
            return {
              ...VisibilityProviders.parse(rest),
              ...(transports ? { transports } : {}),
            }
          })()

  const localRunner = base.local ? localVisibility(base.local) : null
  // Installation settings replace a provider configured at startup.
  let normalized = base
  const paidByOperator = new Set<VisibilityProvider>()
  function configure(next: InstallationVisibility, nextMeter?: VisibilityMeter) {
    operator = next
    if (nextMeter) meter = nextMeter
    paidByOperator.clear()
    for (const key of ['openai', 'gemini', 'perplexity', 'anthropic', 'openrouter'] as const)
      if (next[key]) paidByOperator.add(key)
    if (next.dataforseo) paidByOperator.add('google_ai_overview').add('google_ai_mode')
    normalized = { ...base, ...operator }
  }
  const payer = (provider: VisibilityProvider) =>
    paidByOperator.has(provider) ? ({ payer: 'operator' } as const) : {}

  function setSupplier(next?: SupplierSource) {
    if (next) supplier = next
  }

  function dataForSeoFor(scope?: Pick<Scope, 'site' | 'org' | 'customer'>, now = Date.now()) {
    if (normalized.dataforseo) {
      return {
        ...normalized.dataforseo,
        simulated: normalized.dataforseo.simulated ?? normalized.simulated,
        eurPerUsd: normalized.dataforseo.eurPerUsd ?? normalized.eurPerUsd,
        overviewModel: normalized.googleAiOverview?.model ?? normalized.dataforseo.overviewModel,
        aiModeModel: normalized.googleAiMode?.model ?? normalized.dataforseo.aiModeModel,
      }
    }
    return supplierToDataForSeo(supplier, scope, now)
  }

  function offersForScope(
    scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
    priceVersion: number | null = 1,
    now = Date.now(),
  ): VisibilityOffer[] {
    const offers: VisibilityOffer[] = []
    const defaultFx = normalized.eurPerUsd ?? DEFAULT_EUR_PER_USD

    if (normalized.openai) {
      const c = normalized.openai
      const spec = VISIBILITY_MODEL_DEFAULTS.openai
      offers.push(
        buildProviderOffer({
          ...payer('openai'),
          provider: 'openai',
          model: c.model ?? spec.defaultModel,
          outputTokens: c.maxOutputTokens ?? spec.outputTokens,
          webSearch: c.webSearch ?? spec.webSearch,
          eurPerUsd: c.eurPerUsd ?? defaultFx,
          priceVersion,
          profileInput: {
            provider: 'openai',
            model: c.model ?? spec.defaultModel,
            webSearch: c.webSearch ?? spec.webSearch,
            origin: c.origin ?? null,
            simulated: Boolean(c.simulated ?? normalized.simulated),
          },
        }),
      )
    }

    if (normalized.gemini) {
      const c = normalized.gemini
      const spec = VISIBILITY_MODEL_DEFAULTS.gemini
      offers.push(
        buildProviderOffer({
          ...payer('gemini'),
          provider: 'gemini',
          model: c.model ?? spec.defaultModel,
          outputTokens: c.maxOutputTokens ?? spec.outputTokens,
          webSearch: c.webSearch ?? spec.webSearch,
          eurPerUsd: c.eurPerUsd ?? defaultFx,
          priceVersion,
          profileInput: {
            provider: 'gemini',
            model: c.model ?? spec.defaultModel,
            webSearch: c.webSearch ?? spec.webSearch,
            origin: c.origin ?? null,
            simulated: Boolean(c.simulated ?? normalized.simulated),
          },
        }),
      )
    }

    if (normalized.perplexity) {
      const c = normalized.perplexity
      const spec = VISIBILITY_MODEL_DEFAULTS.perplexity
      offers.push(
        buildProviderOffer({
          ...payer('perplexity'),
          provider: 'perplexity',
          model: c.model ?? spec.defaultModel,
          outputTokens: c.maxOutputTokens ?? spec.outputTokens,
          webSearch: c.webSearch ?? spec.webSearch,
          eurPerUsd: c.eurPerUsd ?? defaultFx,
          priceVersion,
          profileInput: {
            provider: 'perplexity',
            model: c.model ?? spec.defaultModel,
            preset: c.preset ?? null,
            webSearch: c.webSearch ?? spec.webSearch,
            origin: c.origin ?? null,
            simulated: Boolean(c.simulated ?? normalized.simulated),
          },
        }),
      )
    }

    if (normalized.anthropic) {
      const c = normalized.anthropic
      const spec = VISIBILITY_MODEL_DEFAULTS.anthropic
      offers.push(
        buildProviderOffer({
          ...payer('anthropic'),
          provider: 'anthropic',
          model: c.model ?? spec.defaultModel,
          outputTokens: c.maxOutputTokens ?? spec.outputTokens,
          webSearch: c.webSearch ?? spec.webSearch,
          eurPerUsd: c.eurPerUsd ?? defaultFx,
          priceVersion,
          profileInput: {
            provider: 'anthropic',
            model: c.model ?? spec.defaultModel,
            tool: c.webSearchToolType ?? 'web_search_20250305',
            webSearch: c.webSearch ?? spec.webSearch,
            origin: c.origin ?? null,
            simulated: Boolean(c.simulated ?? normalized.simulated),
          },
        }),
      )
    }

    if (normalized.openrouter) {
      const c = normalized.openrouter
      const spec = VISIBILITY_MODEL_DEFAULTS.openrouter
      offers.push(
        buildProviderOffer({
          ...payer('openrouter'),
          provider: 'openrouter',
          model: c.model ?? spec.defaultModel,
          outputTokens: c.maxOutputTokens ?? spec.outputTokens,
          webSearch: c.webSearch ?? spec.webSearch,
          eurPerUsd: c.eurPerUsd ?? defaultFx,
          priceVersion,
          profileInput: {
            provider: 'openrouter',
            model: c.model ?? spec.defaultModel,
            webSearch: c.webSearch ?? spec.webSearch,
            origin: c.origin ?? null,
            simulated: Boolean(c.simulated ?? normalized.simulated),
          },
        }),
      )
    }

    const dfs = dataForSeoFor(scope, now)
    if (dfs) {
      if (normalized.googleAiOverview?.enabled !== false) {
        const spec = VISIBILITY_MODEL_DEFAULTS.google_ai_overview
        const model = dfs.overviewModel ?? spec.defaultModel
        offers.push(
          buildProviderOffer({
            ...payer('google_ai_overview'),
            provider: 'google_ai_overview',
            model,
            outputTokens: spec.outputTokens,
            webSearch: true,
            eurPerUsd: dfs.eurPerUsd ?? defaultFx,
            priceVersion,
            profileInput: {
              provider: 'google_ai_overview',
              model,
              origin: dfs.origin ?? null,
              simulated: Boolean(dfs.simulated),
            },
          }),
        )
      }
      if (normalized.googleAiMode?.enabled !== false) {
        const spec = VISIBILITY_MODEL_DEFAULTS.google_ai_mode
        const model = dfs.aiModeModel ?? spec.defaultModel
        offers.push(
          buildProviderOffer({
            ...payer('google_ai_mode'),
            provider: 'google_ai_mode',
            model,
            outputTokens: spec.outputTokens,
            webSearch: true,
            eurPerUsd: dfs.eurPerUsd ?? defaultFx,
            priceVersion,
            profileInput: {
              provider: 'google_ai_mode',
              model,
              origin: dfs.origin ?? null,
              simulated: Boolean(dfs.simulated),
            },
          }),
        )
      }
    }

    if (localRunner) {
      offers.push(localRunner.offer)
    }

    return offers
  }

  async function ask(
    provider: VisibilityProvider,
    prompt: Prompt,
    requestId: string,
    authorize: () => Promise<boolean>,
    scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
  ): Promise<ProviderOutcome> {
    if (!paidByOperator.has(provider)) return dispatch(provider, prompt, requestId, authorize, scope)
    const offer = offersForScope(scope).find((item) => item.provider === provider)
    const cap = offer?.externalMaximumCents
    if (!meter || !offer?.eurPerUsd || cap === undefined)
      return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
    const decision = await meter.reserve(meterKind(provider), requestId, cap)
    if (decision !== 'ok')
      return {
        kind: 'failed',
        issue: 'unavailable',
        confirmedUnbilled: true,
        receipt: { payer: 'operator', limit: decision },
      }
    const outcome = await dispatch(provider, prompt, requestId, authorize, scope)
    if (outcome.kind === 'completed') {
      // Without a usage figure the reserved maximum stays the recorded cost.
      const costCents = outcome.actualUsd ? usdCostCents(outcome.actualUsd, offer.eurPerUsd) : cap
      await meter.settle(requestId, costCents)
      return { ...outcome, receipt: { ...outcome.receipt, payer: 'operator', costCents } }
    }
    if (outcome.confirmedUnbilled) await meter.settle(requestId, 0)
    return { ...outcome, receipt: { ...outcome.receipt, payer: 'operator' } }
  }

  async function dispatch(
    provider: VisibilityProvider,
    prompt: Prompt,
    requestId: string,
    authorize: () => Promise<boolean>,
    scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
  ): Promise<ProviderOutcome> {
    const send = normalized.transports?.[provider]
    const simulated = normalized.simulated
    switch (provider) {
      case 'openai': {
        if (!normalized.openai) return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
        return askOpenAiVisibility(
          { ...normalized.openai, simulated: normalized.openai.simulated ?? simulated },
          prompt,
          requestId,
          authorize,
          send,
        )
      }
      case 'gemini': {
        if (!normalized.gemini) return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
        return askGeminiVisibility(
          { ...normalized.gemini, simulated: normalized.gemini.simulated ?? simulated },
          prompt,
          requestId,
          authorize,
          send,
        )
      }
      case 'perplexity': {
        if (!normalized.perplexity)
          return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
        return askPerplexityVisibility(
          { ...normalized.perplexity, simulated: normalized.perplexity.simulated ?? simulated },
          prompt,
          requestId,
          authorize,
          send,
        )
      }
      case 'anthropic': {
        if (!normalized.anthropic)
          return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
        return askAnthropicVisibility(
          { ...normalized.anthropic, simulated: normalized.anthropic.simulated ?? simulated },
          prompt,
          requestId,
          authorize,
          send,
        )
      }
      case 'openrouter': {
        if (!normalized.openrouter)
          return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
        return askOpenRouterVisibility(
          { ...normalized.openrouter, simulated: normalized.openrouter.simulated ?? simulated },
          prompt,
          requestId,
          authorize,
          send,
        )
      }
      case 'google_ai_overview':
      case 'google_ai_mode': {
        const dfs = dataForSeoFor(scope)
        if (!dfs) return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
        return askDataForSeoVisibility(dfs, provider, prompt, requestId, authorize, send)
      }
      case 'local': {
        if (!localRunner) return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
        try {
          const r = await localRunner.ask(prompt, authorize)
          return {
            kind: 'completed',
            provider: 'local',
            model: localRunner.offer.model,
            response: r.response,
            citations: r.citations,
            sources: r.sources,
            followUps: [],
            brands: extractBrands(r.response, prompt.brand),
            actualUsd: null,
            receipt: { provider: 'local', model: localRunner.offer.model },
          }
        } catch (error) {
          const issue =
            error instanceof ProviderError &&
            error.issue === 'access' &&
            !(error instanceof ProviderResponse)
              ? 'revoked'
              : error instanceof ProviderError && error.issue === 'invalid'
                ? 'invalid'
                : 'unavailable'
          return { kind: 'failed', issue, confirmedUnbilled: true }
        }
      }
    }
  }

  async function reconcile(
    provider: VisibilityProvider,
    prompt: Prompt,
    requestId: string,
    startedAtMs: number,
    authorize: () => Promise<boolean>,
    scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
  ): Promise<ProviderOutcome | 'pending' | null> {
    if (provider !== 'google_ai_overview' && provider !== 'google_ai_mode') return null
    const dfs = dataForSeoFor(scope)
    if (!dfs) return null
    const send = normalized.transports?.[provider]
    return reconcileDataForSeoVisibility(dfs, provider, prompt, requestId, startedAtMs, authorize, send)
  }

  return {
    hasAny: () =>
      Boolean(
        normalized.openai ||
        normalized.gemini ||
        normalized.perplexity ||
        normalized.anthropic ||
        normalized.openrouter ||
        normalized.dataforseo ||
        normalized.local ||
        supplier,
      ),
    hasScheduledCapable: () =>
      Boolean(
        normalized.openai ||
        normalized.gemini ||
        normalized.perplexity ||
        normalized.anthropic ||
        normalized.openrouter ||
        normalized.dataforseo ||
        supplier ||
        localRunner,
      ),
    setSupplier,
    configure,
    offersForScope,
    ask,
    reconcile,
  }
}
