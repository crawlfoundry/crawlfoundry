import { z } from 'zod'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import {
  appProviders,
  isAppProvider,
  type VisibilityOffer,
  type VisibilityProvider,
} from '@crawlfoundry/contracts/visibility'
import type { Scope, Tx, visibilityApp } from '@crawlfoundry/database'
import type { Transport } from './provider-http.ts'
import { ProviderResponse } from './provider-http.ts'
import { digest } from '../access.ts'
import { ProviderError } from '../fault.ts'
import { accountScope, installationAccount } from './dataforseo-config.ts'
import type { SupplierSource } from './market-supplier.ts'
import { appOffer, type AppAccount } from './visibility-app.ts'
import { usdCostCents } from '../pricing.ts'
import { fitsAnswerPrice } from '../visibility-terms.ts'
import type { PurchaseChannel } from '../wallet-purchase.ts'
import { decimal, units } from '../amount.ts'
import { AnthropicVisibilityConfig, askAnthropicVisibility } from './visibility-anthropic.ts'
import {
  DataForSeoVisibilityConfig,
  askDataForSeoVisibility,
  reconcileDataForSeoVisibility,
  type SentOptions,
} from './visibility-dataforseo.ts'
import { visibilityMaximumUsd } from './visibility-limits.ts'
import { GeminiVisibilityConfig, askGeminiVisibility } from './visibility-gemini.ts'
import {
  DEFAULT_EUR_PER_USD,
  VISIBILITY_MODEL_DEFAULTS,
  buildProviderOffer,
  modelSettings,
  openAiMaximumUsd,
  tariffAge,
  currentTariff,
  typicalPrice,
  type WithTariffs,
  type StoredTariff,
  openRouterMaximumUsd,
  openRouterTariff,
  routedModels,
  usdToMaximumCents,
} from './visibility-models.ts'
import { extractBrands, type ProviderOutcome } from './visibility-normalize.ts'
import { OpenAiVisibilityConfig, askOpenAiVisibility } from './visibility-openai.ts'
import { PerplexityVisibilityConfig, askPerplexityVisibility } from './visibility-perplexity.ts'
import { OpenRouterVisibilityConfig, askOpenRouterVisibility } from './visibility-openrouter.ts'
import { LocalVisibility, localVisibility } from './visibility-local.ts'
import {
  answerAccount,
  staleAnswer,
  type AnswerPart,
  type AnswerPlace,
  type AnswerSeller,
} from '../connect-relay/answers.ts'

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

// Only an account that sells for the balance. The own account of an installation answers through its
// settings, where the operator allows AI answers and sets the limit.
function supplierToDataForSeo(
  source: SupplierSource | undefined,
  scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
  now = Date.now(),
): (DataForSeoVisibilityConfig & { binding: VisibilityBinding }) | undefined {
  const supplier = typeof source === 'function' ? scope && source(scope) : source
  if (!supplier || !supplier.wallet || supplier.validUntil <= now || !supplier.dataforseo)
    return undefined
  if (
    scope &&
    (supplier.workspaceId !== scope.site ||
      supplier.organizationId !== scope.org ||
      supplier.customerId !== scope.customer)
  )
    return undefined
  return {
    binding: {
      grantId: supplier.grantId,
      version: supplier.priceVersion,
      priceVersion: supplier.priceVersion,
      validUntil: supplier.validUntil,
    },
    login: supplier.dataforseo.login,
    password: supplier.dataforseo.password,
    eurPerUsd: supplier.dataforseo.eurPerUsd,
    simulated: supplier.simulated,
  }
}

const modelProviders = ['openai', 'gemini', 'perplexity', 'anthropic', 'openrouter'] as const

// Operator-paid providers from the installation settings. The meter
// reserves each request's maximum against the operator's limit before it is
// sent and records the actual cost afterwards.
export type VisibilityBinding = {
  grantId: string
  tariffAt?: number
  version: number
  priceVersion: number
  validUntil: number | null
}
type OperatorKind = (typeof modelProviders)[number] | 'dataforseo'
export type InstallationVisibility = {
  [K in OperatorKind]?: NonNullable<VisibilityProviders[K]> &
    WithTariffs & { binding?: VisibilityBinding }
} & {
  connect?: LinkedAnswers
  // False when nobody would order answers from the apps with this account (installationVisibility).
  apps?: false | (Omit<AppAccount, 'login' | 'password'> & { binding: VisibilityBinding })
}
// Answers from the balance at Crawl Foundry, chosen separately for Google and for the models.
export type LinkedAnswers = {
  binding: VisibilityBinding
  eurPerUsd: string
  google: boolean
  models: boolean
  secret: string
}
export type VisibilityMeter = {
  priced?: (binding: VisibilityBinding) => Promise<boolean>
  reserve: (
    kind: string,
    ref: string,
    maximumCents: number,
    binding?: VisibilityBinding,
  ) => Promise<string>
  available?: (
    kind: string,
    maximumCents: number,
    binding: VisibilityBinding,
    tx: Tx,
  ) => Promise<boolean>
  current?: (
    kind: string,
    ref: string,
    maximumCents: number,
    binding: VisibilityBinding,
  ) => Promise<boolean>
  settlesWithResult?: true
  settle: (ref: string, costCents: number) => Promise<unknown>
  // Each answer is one part of an order at Crawl Foundry. The database stores both before sending.
  connect?: {
    open: (
      ref: string,
      seller: AnswerSeller,
      maximumCents: number,
      binding: VisibilityBinding,
    ) => Promise<AnswerPlace | 'limit' | 'stale' | 'conflict'>
    find: (ref: string) => Promise<AnswerPart | null>
  }
}
const meterKind = (provider: VisibilityProvider) =>
  provider === 'google_ai_overview' || provider === 'google_ai_mode' || isAppProvider(provider)
    ? 'dataforseo'
    : provider

export function createVisibilityRegistry(
  initial?: VisibilityConfig,
  initialSupplier?: SupplierSource,
  channel: PurchaseChannel = 'selfhost',
) {
  let supplier = initialSupplier
  let operator: Omit<InstallationVisibility, 'connect' | 'apps'> = {}
  let apps: InstallationVisibility['apps']
  let linked: (LinkedAnswers & { account: ReturnType<typeof answerAccount> }) | undefined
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
    // The seller's OpenRouter account serves all customers and is paid from their balance. The makers'
    // own accounts are for one organization and are never resold.
    const { connect, apps: ordered, ...accounts } = next
    apps = ordered
    operator = channel === 'selfhost' ? accounts : next.openrouter ? { openrouter: next.openrouter } : {}
    linked =
      channel === 'selfhost' && connect
        ? { ...connect, account: answerAccount(connect.secret) }
        : undefined
    // The adapters need an account. These names are never sent, Crawl Foundry uses its own.
    const name = linked && { eurPerUsd: linked.eurPerUsd, binding: linked.binding }
    const login = 'connect.' + linked?.binding.grantId
    if (name && linked?.google) operator.dataforseo = { ...name, login, password: login }
    if (name && linked?.models) operator.openrouter = { ...name, apiKey: login }
    if (nextMeter) meter = nextMeter
    paidByOperator.clear()
    normalized = { ...base, ...operator }
    if (channel !== 'selfhost') return
    for (const key of modelProviders) if (operator[key]) paidByOperator.add(key)
    if (operator.dataforseo) paidByOperator.add('google_ai_overview').add('google_ai_mode')
  }
  const payer = (provider: VisibilityProvider) =>
    paidByOperator.has(provider) ? ({ payer: 'operator' } as const) : {}

  function setSupplier(next?: SupplierSource) {
    if (next) supplier = next
  }

  function dataForSeoFor(scope?: Pick<Scope, 'site' | 'org' | 'customer'>, now = Date.now()) {
    if (normalized.dataforseo) {
      const binding = operator.dataforseo?.binding
      if (binding?.validUntil != null && binding.validUntil <= now) return undefined
      return {
        ...normalized.dataforseo,
        binding,
        simulated: normalized.dataforseo.simulated ?? normalized.simulated,
        eurPerUsd: normalized.dataforseo.eurPerUsd ?? normalized.eurPerUsd,
        overviewModel: normalized.googleAiOverview?.model ?? normalized.dataforseo.overviewModel,
        aiModeModel: normalized.googleAiMode?.model ?? normalized.dataforseo.aiModeModel,
      }
    }
    return supplierToDataForSeo(supplier, scope, now)
  }

  // One OpenRouter account also answers for makers without a usable direct maximum.
  function routed(provider: VisibilityProvider) {
    if (provider === 'anthropic' && operator.anthropic?.tariffs?.[operator.anthropic.model ?? ''])
      return undefined
    const model = routedModels[provider]
    return model && normalized.openrouter
      ? { ...normalized.openrouter, model, webSearch: true }
      : undefined
  }

  function ceiling(
    account: (typeof modelProviders)[number],
    model: string,
    outputTokens: number,
    webSearch: boolean,
    tariff?: StoredTariff,
  ) {
    if (account === 'openai') return openAiMaximumUsd(model, outputTokens, webSearch, tariff)
    if (account === 'openrouter') return openRouterMaximumUsd(model, outputTokens, webSearch, tariff)
    return visibilityMaximumUsd(
      account,
      model,
      outputTokens,
      webSearch,
      {
        maxSearchUses: normalized.anthropic?.maxSearchUses,
        webSearchToolType: normalized.anthropic?.webSearchToolType,
        preset: normalized.perplexity?.preset,
      },
      tariff,
    )
  }

  function providerOptions(provider: VisibilityProvider, account: VisibilityProvider) {
    return {
      ...(provider === 'openai' && { forceSearch: normalized.openai?.forceSearch }),
      ...(account === 'perplexity' && { preset: normalized.perplexity?.preset ?? null }),
      ...(account === 'anthropic' && {
        tool: normalized.anthropic?.webSearchToolType ?? 'web_search_20250305',
        maxSearchUses: normalized.anthropic?.maxSearchUses ?? 3,
      }),
    }
  }

  // Manual purchases bind the exact quote. Schedules bind the account, the model and how it is
  // asked. Saving the settings again keeps them. The database checks price, release and data policy.
  const scheduled = new WeakMap<
    VisibilityOffer,
    {
      profile: string
      tariffAt: number | undefined
      proof: StoredTariff | { model: string; maximumUsd: string; fixed: true } | undefined
    }
  >()
  const scheduleProfile = (offer: VisibilityOffer) => scheduled.get(offer)?.profile ?? offer.profile

  // What one answer can cost at most. Undefined without a price or above what a run may reserve.
  function answerPrice(
    account: (typeof modelProviders)[number],
    config: NonNullable<VisibilityProviders[(typeof modelProviders)[number]]>,
    now: number,
    fixed: boolean,
  ) {
    const { spec, model, webSearch, outputTokens } = modelSettings(account, config)
    const stored = operator[account]?.tariffs?.[model]
    const tariff = fixed ? undefined : currentTariff(stored, now)
    const simulated = Boolean(config.simulated ?? normalized.simulated)
    const maximumUsd =
      simulated && !stored ? spec.maximumUsd : ceiling(account, model, outputTokens, webSearch, tariff)
    const eurPerUsd = config.eurPerUsd ?? normalized.eurPerUsd ?? DEFAULT_EUR_PER_USD
    if (!maximumUsd || (tariff && !fitsAnswerPrice(maximumUsd, eurPerUsd, channel))) return undefined
    return { model, webSearch, outputTokens, stored, tariff, simulated, maximumUsd, eurPerUsd }
  }

  function modelOffer(
    provider: (typeof modelProviders)[number],
    priceVersion: number | null,
    now: number,
    fixed = false,
  ): VisibilityOffer | undefined {
    const route = routed(provider)
    const account = route ? 'openrouter' : provider
    const config = route ?? normalized[provider]
    if (!config) return undefined
    const via = account === 'openrouter' && linked?.models ? 'connect' : route && 'openrouter'
    const binding = operator[account]?.binding
    if (binding?.validUntil != null && binding.validUntil <= now) return undefined
    const price = answerPrice(account, config, now, fixed)
    if (!price) return undefined
    const { model, webSearch, outputTokens, stored, tariff, simulated, maximumUsd, eurPerUsd } = price
    const identity = {
      provider,
      model,
      binding: binding && { ...binding, tariffAt: undefined },
      ...(via && { via }),
      ...providerOptions(provider, account),
      webSearch,
      origin: config.origin ?? null,
      simulated,
    }
    const offer = buildProviderOffer({
      ...payer(account),
      channel,
      account,
      ...(via && { via }),
      provider,
      model,
      outputTokens,
      maximumUsd,
      ...(account === 'openrouter' && {
        estimatedUsd: openRouterTariff(model)?.estimatedUsd ?? null,
      }),
      ...(tariff && { estimatedUsd: typicalPrice(tariff), searchUsd: tariff.searchUsd }),
      webSearch,
      eurPerUsd,
      validUntil: tariff
        ? Math.min(binding?.validUntil ?? Infinity, tariff.fetchedAt + tariffAge)
        : binding?.validUntil,
      priceVersion,
      profileInput: {
        ...identity,
        ...(tariff && { tariff: { ...tariff, fetchedAt: undefined } }),
      },
    })
    scheduled.set(offer, {
      profile: digest(JSON.stringify([{ ...identity, binding: binding?.grantId }, outputTokens])),
      tariffAt: stored && binding?.tariffAt,
      proof: stored && (tariff ?? { model, maximumUsd, fixed: true }),
    })
    return offer
  }

  // Before public prices, a single plan signed the exact fixed offer. Rebuild that
  // signature with today's account and options, only for matching those plans.
  function planOffers(offers: readonly VisibilityOffer[]) {
    const accepted = [...offers]
    for (const offer of offers) {
      if (!offer.model.includes('/') || !operator.openrouter?.tariffs?.[offer.model]) continue
      const provider = modelProviders.find((key) => key === offer.provider)
      if (!provider || !openRouterTariff(offer.model)) continue
      const prior = modelOffer(provider, offer.priceVersion, Date.now(), true)
      if (
        prior &&
        prior.profile !== offer.profile &&
        prior.model === offer.model &&
        prior.maximumUsd &&
        offer.maximumUsd &&
        units(offer.maximumUsd) <= units(prior.maximumUsd)
      )
        accepted.push({ ...offer, profile: prior.profile, maximumCents: prior.maximumCents })
    }
    return accepted
  }

  function offersForScope(
    scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
    priceVersion: number | null = 1,
    now = Date.now(),
  ): VisibilityOffer[] {
    const offers: VisibilityOffer[] = []
    const defaultFx = normalized.eurPerUsd ?? DEFAULT_EUR_PER_USD

    for (const provider of modelProviders) {
      const offer = modelOffer(provider, priceVersion, now)
      if (offer) offers.push(offer)
    }
    const dfs = dataForSeoFor(scope, now)
    if (dfs) {
      for (const [provider, enabled, configured] of [
        ['google_ai_overview', normalized.googleAiOverview?.enabled, dfs.overviewModel],
        ['google_ai_mode', normalized.googleAiMode?.enabled, dfs.aiModeModel],
      ] as const) {
        if (enabled === false) continue
        const spec = VISIBILITY_MODEL_DEFAULTS[provider]
        const model = configured ?? spec.defaultModel
        offers.push(
          buildProviderOffer({
            ...payer(provider),
            channel,
            ...(linked?.google && { via: 'connect' as const }),
            provider,
            model,
            outputTokens: spec.outputTokens,
            webSearch: true,
            eurPerUsd: dfs.eurPerUsd ?? defaultFx,
            validUntil: dfs.binding?.validUntil,
            priceVersion,
            profileInput: {
              provider,
              ...(linked?.google && { via: 'connect' }),
              binding: dfs.binding,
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

  // The account that fetches the answers of Google and orders those of the apps. An installation has
  // its own one, the Cloud its hosted one.
  function googleAccount(
    scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
    now = Date.now(),
  ): Omit<AppAccount, 'login' | 'password'> | undefined {
    if (channel === 'selfhost') {
      const account = normalized.dataforseo && dataForSeoFor(scope, now)
      if (!account) return undefined
      const { binding } = account
      return {
        hash: installationAccount(binding?.grantId ?? 'configured', account.login),
        eurPerUsd: account.eurPerUsd ?? DEFAULT_EUR_PER_USD,
        priceVersion: binding?.priceVersion ?? 1,
        validUntil: binding?.validUntil ?? null,
        simulated: account.simulated,
        ...(operator.dataforseo && { binding }),
      }
    }
    const source = typeof supplier === 'function' ? scope && supplier(scope) : supplier
    const account = supplierToDataForSeo(source, scope, now)
    if (!source || !account) return undefined
    return {
      hash: accountScope(source),
      eurPerUsd: account.eurPerUsd ?? DEFAULT_EUR_PER_USD,
      priceVersion: source.priceVersion,
      validUntil: source.validUntil,
      simulated: source.simulated,
    }
  }
  function appAccount(scope: Pick<Scope, 'site' | 'org' | 'customer'>, now: number) {
    if (channel === 'connect' || apps === false) return undefined
    if (apps) return apps.validUntil && apps.validUntil > now ? apps : undefined
    return linked?.google ? undefined : googleAccount(scope, now)
  }
  // Only for runs of many questions. Every other way uses offersForScope, which has no apps.
  function appOffers(
    scope: Pick<Scope, 'site' | 'org' | 'customer'>,
    queue: visibilityApp.AppQueue,
    priceVersion: number,
    now = Date.now(),
  ) {
    const account = appAccount(scope, now)
    if (!account) return null
    return {
      account: account.hash,
      offers: appProviders.map((provider) =>
        appOffer(account, provider, queue, { channel, priceVersion }),
      ),
    }
  }

  const bindingOf = (kind: OperatorKind | 'connect') =>
    kind === 'connect' ? linked?.binding : operator[kind]?.binding

  async function available(tx: Tx, lines: VisibilityOffer[], quantity: number) {
    // Both Google search modes draw from one installation account.
    const totals = new Map<OperatorKind | 'connect' | 'visibility_app', number>()
    let appUsd = 0n
    for (const line of lines) {
      const kind =
        line.via === 'connect' && isAppProvider(line.provider)
          ? 'visibility_app'
          : (line.via ?? meterKind(line.provider))
      if (kind === 'local' || line.payer !== 'operator') continue
      if (kind === 'visibility_app') {
        if (!apps || !line.maximumUsd || line.eurPerUsd !== apps.eurPerUsd) return false
        appUsd += units(line.maximumUsd) * BigInt(quantity)
        totals.set(kind, usdToMaximumCents(decimal(appUsd), apps.eurPerUsd))
        continue
      }
      // One order holds many questions and is rounded once.
      const cents =
        isAppProvider(line.provider) && line.maximumUsd && line.eurPerUsd
          ? usdToMaximumCents(decimal(units(line.maximumUsd) * BigInt(quantity)), line.eurPerUsd)
          : (line.externalMaximumCents ?? 0) * quantity
      totals.set(kind, (totals.get(kind) ?? 0) + cents)
    }
    for (const [kind, maximum] of totals) {
      const binding = kind === 'visibility_app' ? apps && apps.binding : bindingOf(kind)
      if (binding && !(await meter?.available?.(kind, maximum, binding, tx))) return false
    }
    return true
  }

  async function ask(
    provider: VisibilityProvider,
    prompt: Prompt,
    requestId: string,
    authorize: () => Promise<boolean>,
    scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
    expectedProfile?: string,
    expiresAt = Infinity,
  ): Promise<ProviderOutcome> {
    const current = () => offersForScope(scope).find((item) => item.provider === provider)
    // Answers from the apps are ordered by the market worker, never asked here.
    const offer = isAppProvider(provider) ? undefined : current()
    if (!offer || (expectedProfile !== undefined && offer.profile !== expectedProfile))
      return { kind: 'failed', issue: 'access', confirmedUnbilled: true }
    const matches = () => Date.now() < expiresAt && current()?.profile === offer.profile
    const active = async () => (await authorize()) && matches()
    const kind = offer.via ?? meterKind(provider)
    const proof = scheduled.get(offer)?.proof
    async function send(authorized: () => Promise<boolean>, through?: Transport) {
      const result = await dispatch(provider, prompt, requestId, authorized, scope, through)
      if (proof && result.receipt) result.receipt.tariff = proof
      return result
    }
    const walletRouter = kind === 'openrouter' && offer.payer !== 'operator' && channel !== 'selfhost'
    if (kind === 'local' || (!walletRouter && offer.payer !== 'operator')) return send(active)
    const cap =
      walletRouter && offer.maximumUsd && offer.eurPerUsd
        ? usdToMaximumCents(offer.maximumUsd, offer.eurPerUsd)
        : offer.externalMaximumCents
    const account = meter
    const binding = bindingOf(kind)
    if (
      !account ||
      !offer.eurPerUsd ||
      cap === undefined ||
      (binding && !expectedProfile) ||
      (walletRouter && !binding)
    )
      return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
    let line: AnswerLine | undefined
    if (kind === 'connect') {
      const link = linked
      if (!link || !binding || !account.connect)
        return { kind: 'failed', issue: 'unavailable', confirmedUnbilled: true }
      const seller = sellerOf(provider)
      const place = await account.connect.open(requestId, seller, cap, binding)
      if (place === 'stale')
        return {
          kind: 'failed',
          issue: staleAnswer.issue,
          confirmedUnbilled: true,
          receipt: { payer: 'operator', ...staleAnswer.receipt },
        }
      if (typeof place === 'string') return refusedBy(place)
      line = link.account.buy(seller, place)
    } else {
      const decision = await account.reserve(kind, requestId, cap, binding)
      if (walletRouter && decision === 'limit')
        return { kind: 'failed', issue: 'provider_limit', confirmedUnbilled: true }
      if (decision !== 'ok') return refusedBy(decision)
    }
    const authorized = async () =>
      (await active()) &&
      (!walletRouter || binding?.tariffAt === undefined || (await account.priced?.(binding)) === true) &&
      (!binding || (await account.current?.(kind, requestId, cap, binding)) === true) &&
      matches()
    const outcome: ProviderOutcome = matches()
      ? await send(authorized, line?.send)
      : { kind: 'failed', issue: 'access', confirmedUnbilled: true }
    return settleOperator(
      account,
      requestId,
      certain(outcome, line),
      offer.eurPerUsd,
      cap,
      provider,
      offer.maximumUsd,
    )
  }

  type AnswerLine = ReturnType<ReturnType<typeof answerAccount>['buy']>
  const sellerOf = (provider: VisibilityProvider): AnswerSeller =>
    meterKind(provider) === 'dataforseo' ? 'dataforseo' : 'openrouter'
  const refusedBy = (limit: string): ProviderOutcome => ({
    kind: 'failed',
    issue: 'unavailable',
    confirmedUnbilled: true,
    receipt: { payer: 'operator', limit },
  })
  // Crawl Foundry says for certain when nothing was bought. The adapter only sees a missing reply.
  function certain(outcome: ProviderOutcome, line?: AnswerLine): ProviderOutcome {
    const nothing = line?.nothing()
    return nothing && outcome.kind === 'failed'
      ? { kind: 'failed', confirmedUnbilled: true, ...nothing }
      : outcome
  }

  async function settleOperator(
    meter: VisibilityMeter,
    requestId: string,
    outcome: ProviderOutcome,
    eurPerUsd: string,
    cap: number,
    provider: VisibilityProvider,
    maximumUsd: string | null,
  ): Promise<ProviderOutcome> {
    const proof = { ...outcome.receipt, provider, requestId, payer: 'operator' }
    function pending(settlement: string, details = proof): ProviderOutcome {
      return {
        kind: 'failed',
        issue: 'unavailable',
        confirmedUnbilled: false,
        receipt: { ...details, settlement },
      }
    }

    // Supplier evidence stays separate from a tariff calculation or a cap.
    let costBasis = 'unbilled'
    let costCents = 0
    if (outcome.kind === 'failed' && !outcome.confirmedUnbilled) {
      const usd = proof.supplier?.usd
      if (
        outcome.receipt?.liveNoAnswer !== true ||
        proof.supplier?.provider !== 'dataforseo' ||
        !usd ||
        !maximumUsd ||
        units(usd) === 0n
      )
        return { ...outcome, receipt: proof }
      if (units(usd) > units(maximumUsd)) return pending('over_limit')
      costCents = usdCostCents(usd, eurPerUsd)
      costBasis = 'reported'
      outcome = { ...outcome, billedNoAnswerUsd: usd }
    } else if (outcome.kind === 'completed') {
      const reported = proof.supplier?.usd
      const usd = reported ?? outcome.actualUsd
      try {
        costCents = usd === null ? cap : usdCostCents(usd, eurPerUsd)
      } catch {
        return pending('invalid_amount')
      }
      // Missing token counts default to zero in some response formats.
      if (reported != null) costBasis = 'reported'
      else if (usd !== null && costCents > 0) costBasis = 'estimate'
      else {
        costBasis = 'maximum'
        costCents = cap
        outcome = { ...outcome, actualUsd: null }
      }
    }
    const receipt = {
      ...proof,
      costCents,
      costBasis,
      ...(costBasis === 'maximum' && { costUsd: null }),
    }
    if (costCents > cap) return pending('over_limit', receipt)
    // The installation meter is committed in the same SQL transaction as the
    // verified answer. A rejected or duplicate result must not settle a hold.
    if (meter.settlesWithResult) return { ...outcome, receipt: { ...receipt, settlesWithResult: true } }
    try {
      if ((await meter.settle(requestId, costCents)) === true) return { ...outcome, receipt }
    } catch {
      // The reply may have been lost. Never retry a charge here.
    }
    return pending('unresolved', receipt)
  }

  async function dispatch(
    provider: VisibilityProvider,
    prompt: Prompt,
    requestId: string,
    authorize: () => Promise<boolean>,
    scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
    through?: Transport,
  ): Promise<ProviderOutcome> {
    const send = through ?? normalized.transports?.[provider]
    const simulated = normalized.simulated
    const route = routed(provider)
    if (route) {
      const outcome = await askOpenRouterVisibility(
        { ...route, simulated: route.simulated ?? simulated },
        prompt,
        requestId,
        authorize,
        through ?? normalized.transports?.openrouter,
      )
      return outcome.kind === 'completed' ? { ...outcome, provider } : outcome
    }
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
      case 'chatgpt_app':
      case 'gemini_app':
        return { kind: 'failed', issue: 'access', confirmedUnbilled: true }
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

  // Reads what Crawl Foundry stored for this answer. It never buys anything.
  async function lookAgain(
    provider: VisibilityProvider,
    prompt: Prompt,
    requestId: string,
    authorize: () => Promise<boolean>,
    scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
    expectedProfile?: string,
  ): Promise<ProviderOutcome | 'pending'> {
    const current = () => offersForScope(scope).find((o) => o.provider === provider)
    const offer = current()
    const link = linked
    const account = meter
    const cap = offer?.externalMaximumCents
    if (!offer?.eurPerUsd || offer.profile !== expectedProfile || !link || cap === undefined)
      return 'pending'
    const part = await account?.connect?.find(requestId)
    if (!account || !part) return 'pending'
    const line = link.account.look(part)
    const authorized = async () =>
      (await authorize()) &&
      (await account.current?.('connect', requestId, cap, link.binding)) === true &&
      current()?.profile === offer.profile
    const outcome = certain(
      await dispatch(provider, prompt, requestId, authorized, scope, line.send),
      line,
    )
    // Without a reply of Crawl Foundry the answer stays open.
    if (outcome.kind === 'failed' && !line.nothing()) return 'pending'
    return settleOperator(account, requestId, outcome, offer.eurPerUsd, cap, provider, offer.maximumUsd)
  }

  async function reconcile(
    provider: VisibilityProvider,
    prompt: Prompt,
    requestId: string,
    startedAtMs: number,
    authorize: () => Promise<boolean>,
    scope?: Pick<Scope, 'site' | 'org' | 'customer'>,
    expectedProfile?: string,
    sent?: SentOptions,
  ): Promise<ProviderOutcome | 'pending' | null> {
    if (offersForScope(scope).find((o) => o.provider === provider)?.via === 'connect')
      return lookAgain(provider, prompt, requestId, authorize, scope, expectedProfile)
    if (provider !== 'google_ai_overview' && provider !== 'google_ai_mode') return null
    const dfs = dataForSeoFor(scope)
    if (!dfs) return null
    const send = normalized.transports?.[provider]
    const current = () => offersForScope(scope).find((o) => o.provider === provider)
    const offer = current()
    if (!offer || (expectedProfile !== undefined && offer.profile !== expectedProfile)) return 'pending'
    const originalMeter = meter
    const binding = operator.dataforseo?.binding
    const cap = offer.externalMaximumCents
    if (binding && !expectedProfile) return 'pending'
    const result = await reconcileDataForSeoVisibility(
      dfs,
      provider,
      prompt,
      requestId,
      startedAtMs,
      async () =>
        (await authorize()) &&
        (!binding ||
          (cap !== undefined &&
            (await originalMeter?.current?.('dataforseo', requestId, cap, binding)) === true)) &&
        current()?.profile === offer.profile,
      send,
      sent,
    )
    if (result === 'pending' || offer.payer !== 'operator') return result
    if (!originalMeter || !offer.eurPerUsd || cap === undefined) return 'pending'
    return settleOperator(
      originalMeter,
      requestId,
      result,
      offer.eurPerUsd,
      cap,
      provider,
      offer.maximumUsd,
    )
  }

  return {
    hasAny: () =>
      Boolean(
        modelProviders.some((key) => normalized[key]) ||
        normalized.dataforseo ||
        normalized.local ||
        supplier,
      ),
    hasScheduledCapable: () =>
      Boolean(
        modelProviders.some((key) => normalized[key]) ||
        normalized.dataforseo ||
        supplier ||
        localRunner,
      ),
    googleLinked: () => linked?.google === true,
    setSupplier,
    configure,
    offersForScope,
    planOffers,
    scheduleProfile,
    tariffAt: (offer: VisibilityOffer) => scheduled.get(offer)?.tariffAt,
    appOffers,
    googleAccount,
    available,
    ask,
    reconcile,
  }
}
