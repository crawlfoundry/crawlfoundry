import { z } from 'zod'
import { LocalChange } from '@crawlfoundry/contracts/chat'
import { connectLocalChat } from './providers/chat-model-local.ts'
import {
  AiProviderKind,
  AiSettings,
  ProgramConsentInput,
  ProviderKind,
  ProviderSettingsInput,
  RendererInactive,
  RemoveProviderSettings,
  TestProviderSettings,
  consentWording,
  type ProviderResult,
  type ProviderSettings,
  type ProviderTest,
  type ServiceMode,
  type SignInProvider,
} from '@crawlfoundry/contracts/provider-settings'
import {
  connectInstallation,
  installation,
  providerSettings as store,
  suggestions,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { marketProviders } from '@crawlfoundry/database/market-wait'
import { Fault } from './fault.ts'
import { requireSuggestions, suggestionTransport } from './suggestions.ts'
import type { GoogleConfig } from '@crawlfoundry/contracts/google'
import { callbackFor, checkClient, revisionFor, signInRequest, validCallback } from './sign-in.ts'
import { digest } from './digest.ts'
import type { AutocompleteConfig } from './providers/autocomplete.ts'
import { isLinkLogin, LinkSecret } from './connect-relay/account.ts'
import { installationAccount, keywordRates, nativeConfig } from './providers/dataforseo-config.ts'
import type { AppAccount } from './providers/visibility-app.ts'
export type { AppAccount }
import { MarketSupplier, supplierScope } from './providers/market-supplier.ts'
import { checkAccount } from './providers/check-account.ts'
import { operator, setupService } from './provider-setup.ts'
import { checkNewKey, checkProvider, probeProvider, validKey } from './provider-check.ts'
export { probeProvider }
export { receiveGithubHook } from './github-hook.ts'
import {
  candidateProfile,
  installationKeys,
  nil,
  openLinkKey,
  openProfile,
  prepareSetting,
  sealsSame,
  type DataForSeoProfile,
  type InstallationProfile,
  type ProviderScope,
} from './provider-profile.ts'
export {
  agentKey,
  agentKeyMode,
  openLinkKey,
  openProfile,
  providerKey,
  sealLinkKey,
  sealRankingKey,
} from './provider-profile.ts'
export type {
  AiProfile,
  DataForSeoProfile,
  InstallationProfile,
  ProviderScope,
  SeRankingProfile,
} from './provider-profile.ts'
import type { Transport } from './providers/provider-http.ts'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { rateScope } from './keyword-quote.ts'
import { logError, logEvent } from './log.ts'
import { marketServiceState } from './market-service.ts'
import type { InstallationVisibility, VisibilityMeter } from './providers/visibility-providers.ts'
import {
  checkSelection,
  modelList,
  modelTransport,
  refreshModels,
} from './providers/provider-model-lists.ts'
import { DEFAULT_EUR_PER_USD, VISIBILITY_MODEL_DEFAULTS } from './providers/visibility-models.ts'

// The standard model and rate for a new AI provider setting.
export const standardModels = Object.fromEntries(
  AiProviderKind.options.map((kind) => [kind, VISIBILITY_MODEL_DEFAULTS[kind].defaultModel]),
) as Record<AiProviderKind, string>
export const standardEurPerUsd = DEFAULT_EUR_PER_USD

export { rankingPreview, rankingProbe } from './ranking-sale.ts'

// Opens the key of the link for AI answers. An unreadable key only switches them off.
function openAnswers(
  row: connectInstallation.Answers,
  key: Buffer,
): NonNullable<InstallationProfile['answers']> {
  const { own, link } = row
  if (!link) return { own }
  const { binding, eurPerUsd, google, models, installation, epoch, sealed } = link
  try {
    const secret = JSON.stringify(
      LinkSecret.parse({
        link: binding.grantId,
        installation,
        epoch,
        priceVersion: binding.priceVersion,
        key: openLinkKey(key, sealed),
      }),
    )
    return { own, link: { binding, eurPerUsd, google, models, secret } }
  } catch {
    logEvent('warn', 'provider_setting.unreadable', { kind: 'connect' })
    return { own }
  }
}

function uuid8(hash: string) {
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-')
}
// Each workspace receives its own grant of the installation account. The
// purchase path, budgets and receipts stay bound to that workspace exactly as
// with a file profile. Removing and re-adding the provider starts new grants.
export const workspaceCeilingCents = 100_000_000
export function workspaceSupplier(profile: DataForSeoProfile, s: ProviderScope): MarketSupplier {
  const { settings } = profile
  return MarketSupplier.parse({
    ...nativeConfig.parse({
      provider: 'dataforseo',
      organizationId: s.org,
      workspaceId: s.site,
      customerId: s.customer,
      grantId: uuid8(
        digest(
          JSON.stringify([
            'crawl-foundry/provider-grant/v1',
            profile.grantId,
            s.org,
            s.site,
            s.customer,
          ]),
        ),
      ),
      keepCopy: true,
      validUntil: profile.validUntil,
      priceVersion: profile.priceVersion,
      // The installation limits are checked live in SQL. This ceiling stays
      // constant so that a changed limit keeps existing approvals valid.
      dailyBudgetCents: workspaceCeilingCents,
      login: settings.login,
      password: profile.password,
      eurPerUsd: settings.eurPerUsd,
      keywords: settings.keywords,
      ...(settings.domainRows && { domainSnapshot: { rows: settings.domainRows } }),
      ...(settings.linkRows && { marketLinks: { rows: settings.linkRows } }),
    }),
    account: profile.grantId,
  })
}

export type ProviderHub = ReturnType<typeof providerHub>
// Holds the opened installation profile in the processes that own the key.
// Settings saved here apply immediately. Other processes poll for changes.
// While no installation profile exists, a file profile keeps working.
// Without a connection key the hub only prices, for example in the schedule
// worker. It then returns no supplier and never holds a secret.
// The market worker opens the DataForSEO account and the suggestion source, never
// the key of an AI model. The agent needs the prices without the password and
// opens only the OpenRouter setting.
export function providerHub(
  db: Database,
  connectionKey:
    Buffer | { providerKey: Buffer; task?: 'agent' } | { agentKey: Buffer; task: 'agent' } | undefined,
  fallback: {
    marketSupplier?: MarketSupplier | undefined
    keywordRates?: RateCard | undefined
    autocomplete?: boolean
    origin?: string
    external?: boolean
    cloudGoogle?: boolean
    google?: GoogleConfig | undefined
    localGoogle?: { callback: string } | undefined
    // The hosted account of the Cloud, paid from the balance of each customer.
    hosted?: { scope: string; supplier: (s: ProviderScope) => MarketSupplier } | undefined
  } = {},
) {
  const direct = (db.serviceMode ?? 'selfhost') === 'selfhost'
  if (!direct && (fallback.marketSupplier || fallback.keywordRates)) throw new Fault('forbidden')
  const worker = connectionKey && !Buffer.isBuffer(connectionKey) ? connectionKey : undefined
  const key = Buffer.isBuffer(connectionKey)
    ? installationKeys(connectionKey)
    : worker && 'agentKey' in worker
      ? worker
      : worker?.providerKey
  let profile: InstallationProfile = { ai: {} }
  let linkChecks = false
  // The account that was used before. It finishes the orders bought with it.
  let former: DataForSeoProfile | undefined
  let signature = ''
  // Until the settings are read, one may be stored.
  let ownSuggestions = true
  let derived = new Map<string, { supplier: MarketSupplier; rates: RateCard | undefined } | null>()
  let sites = new Map<string, ProviderScope>()
  let loadedAt = 0
  let loading: Promise<void> | undefined
  const listeners = new Set<(next: InstallationProfile) => void>()
  async function refresh() {
    // Agents buy no SEO data, so they never ask for the resting account.
    const { rows, resting } =
      worker?.task === 'agent'
        ? { rows: await store.runtime(db), resting: [] }
        : await store.accounts(db)
    // Only the web server asks for AI answers.
    const answers = direct && key && !worker ? await connectInstallation.answers(db) : null
    if (!direct && rows.some((row) => row.kind === 'dataforseo')) throw new Fault('forbidden')
    const next = JSON.stringify([
      [...rows, ...resting].map((row) => [
        row.kind,
        row.grantId,
        row.version,
        row.sealed,
        row.agentReady,
        row.checkAi,
        row.checkApps,
        row.tariffs,
        row.tariffAt,
      ]),
      answers,
    ])
    if (next === signature) return false
    if (worker?.task === 'agent') {
      const models = rows.filter((row) => row.kind === 'openrouter')
      profile = { ...openProfile(rows), ai: openProfile(models, key).ai }
    } else profile = openProfile(rows, key, worker && marketProviders)
    linkChecks = rows.some((row) => row.kind === 'dataforseo' && row.checkAi)
    if (
      !worker &&
      key &&
      fallback.external !== false &&
      fallback.google &&
      !rows.some((row) => row.kind === 'google')
    )
      profile.google = fallback.google
    ownSuggestions = rows.some((row) => row.kind === 'autocomplete')
    const shared = Buffer.isBuffer(key) ? key : key && 'providerKey' in key ? key.providerKey : undefined
    if (answers && shared) profile.answers = openAnswers(answers, shared)
    former = openProfile(resting, key, ['dataforseo']).dataforseo
    signature = next
    derived = new Map()
    for (const listen of listeners) listen(profile)
    return true
  }
  function loadSites() {
    loading ??= store
      .scopes(db)
      .then((rows) => {
        sites = new Map(rows.map((row) => [row.site, row]))
        loadedAt = Date.now()
      })
      .catch((error: unknown) => logError('provider_settings.scopes_failed', error))
      .finally(() => {
        loading = undefined
      })
    return loading
  }
  function forScope(s: ProviderScope, account = profile.dataforseo) {
    if (!account || account.validUntil <= Date.now()) return undefined
    const id = [account.grantId, s.org, s.site, s.customer].join(':')
    let entry = derived.get(id)
    if (entry === undefined) {
      try {
        const supplier = workspaceSupplier(account, s)
        entry = { supplier, rates: keywordRates(supplier) }
      } catch {
        // No purchasable module is enabled.
        entry = null
      }
      derived.set(id, entry)
    }
    return entry ?? undefined
  }
  // Only to collect what was bought: neither an expired price nor a product that was
  // switched off makes the account that bought it disappear.
  const collectors = new Map<string, MarketSupplier>()
  function collector(s: ProviderScope, throughLink: boolean) {
    const account = [profile.dataforseo, former].find((a) => a?.opened && linked(a) === throughLink)
    if (!account) return undefined
    const id = JSON.stringify([account.grantId, account.version, s.org, s.site, s.customer])
    const known = collectors.get(id)
    if (known) return known
    const settings = { ...account.settings, keywords: true }
    const found = workspaceSupplier({ ...account, settings }, s)
    if (collectors.size >= 1000) collectors.clear()
    collectors.set(id, found)
    return found
  }
  const { hosted } = fallback
  if (hosted && db.serviceMode !== 'cloud') throw new Fault('forbidden')
  const supplier = (s: ProviderScope) =>
    hosted
      ? hosted.supplier(s)
      : profile.dataforseo
        ? profile.dataforseo.opened
          ? forScope(s)?.supplier
          : undefined
        : fallback.marketSupplier
  const formerSupplier = (s: ProviderScope) =>
    former?.opened ? forScope(s, former)?.supplier : undefined
  const linked = (account?: DataForSeoProfile) => !!account && isLinkLogin(account.settings.login)
  const rates = (s: ProviderScope) => (profile.dataforseo ? forScope(s)?.rates : fallback.keywordRates)
  return {
    refresh,
    loadSites,
    profile: () => profile,
    fileClient: () => (fallback.external === false ? undefined : fallback.google?.clientId),
    callback: (kind: SignInProvider) =>
      callbackFor(kind, fallback.origin ?? 'http://localhost', fallback.localGoogle),
    googleEnabled: fallback.external !== false || fallback.cloudGoogle === true,
    former: () => former,
    subscribe(listen: (next: InstallationProfile) => void) {
      listeners.add(listen)
      return () => listeners.delete(listen)
    },
    installation: () => !!profile.dataforseo,
    suggestionsConfigured: () => !!profile.autocomplete || (!ownSuggestions && !!fallback.autocomplete),
    async suggestionsRunning(actor: Principal) {
      // Live typing uses the dedicated queue. A source entered only in the app
      // serves research on the market worker, or in process on a local setup.
      if (fallback.autocomplete) return db.read(actor, installation.suggestionsRunning)
      return !db.marketService || db.read(actor, installation.marketRunning)
    },
    // No real account: every price is an example and comes off the balance.
    onlyExamples: () => {
      const { marketSupplier: market, keywordRates: card } = fallback
      const known = [market, card].filter((source) => source !== undefined)
      if (hosted || profile.dataforseo || !known.length) return false
      return known.every((source) => source.simulated) && card?.channel !== 'selfhost'
    },
    // The source of the installation files counts only while none is stored. A stored
    // one that cannot be opened is unavailable: search terms never go to a source the
    // operator did not choose.
    suggestions: (files?: AutocompleteConfig) =>
      profile.autocomplete ?? (ownSuggestions ? undefined : files),
    spendingRate: (org: string) => {
      const own = profile.dataforseo
      if (own)
        return own.opened && !linked(own) && own.validUntil > Date.now()
          ? own.settings.eurPerUsd
          : undefined
      const file = fallback.marketSupplier
      if (file?.organizationId === org && file.validUntil > Date.now())
        return file.dataforseo?.eurPerUsd ?? file.eurPerUsd
      return undefined
    },
    // The account whose prepaid balance pays for this organization. The key changes
    // with the account and its login, never with the secret itself.
    payingAccount(org: string) {
      const own = profile.dataforseo
      if (own)
        return own.opened && !linked(own)
          ? {
              key: ['installation', own.grantId, own.version].join(':'),
              login: own.settings.login,
              password: own.password,
              eurPerUsd: own.settings.eurPerUsd,
            }
          : undefined
      const file = fallback.marketSupplier
      if (!file?.dataforseo || file.simulated || file.organizationId !== org) return undefined
      const { login, password, eurPerUsd } = file.dataforseo
      return { key: ['file', file.grantId, file.priceVersion].join(':'), login, password, eurPerUsd }
    },
    supplier,
    rates,
    // SEO data is bought from the balance with Crawl Foundry.
    linked: () => linked(profile.dataforseo),
    formerSupplier,
    // An order ends with the account it was bought with.
    supplierOf: (s: ProviderScope, throughLink: boolean) =>
      profile.dataforseo && linked(profile.dataforseo) === throughLink ? supplier(s) : formerSupplier(s),
    collector,
    formerScope() {
      const found = formerSupplier({ org: nil, site: nil, customer: nil })
      return found && supplierScope(found)
    },
    hosted: hosted?.supplier,
    // The accounts for answers from the apps, for every website. They need no tariff for other data.
    // current orders, and only while it is open. known also fetches what a resting account ordered.
    appAccounts(): { current?: AppAccount | undefined; known: AppAccount[] } {
      const now = Date.now()
      const nobody = { org: nil, site: nil, customer: nil }
      if (hosted) {
        const { dataforseo, wallet, priceVersion, validUntil } = hosted.supplier(nobody)
        if (!dataforseo || !wallet) return { known: [] }
        const { login, password, eurPerUsd } = dataforseo
        const own = { hash: wallet.scope, login, password, eurPerUsd, priceVersion, validUntil }
        return { ...(validUntil > now && { current: own }), known: [own] }
      }
      const known = [profile.dataforseo, former].flatMap((account) => {
        if (!account?.opened) return []
        const { login, eurPerUsd } = account.settings
        const { password, priceVersion, validUntil } = account
        const hash = installationAccount(account.grantId, login)
        const binding = store.priceBinding(account)
        const connect = linked(account)
        const offered = connect ? account.checkApps : account.settings.aiSearch
        const orders = account === profile.dataforseo && offered && validUntil > now
        const own = { hash, login, password, eurPerUsd, priceVersion, validUntil, binding, connect }
        return [{ orders, own }]
      })
      return { current: known.find((row) => row.orders)?.own, known: known.map((row) => row.own) }
    },
    // The account that pays a check without a website. The installation account and the
    // hosted one serve every organization, a file only the one it names. Without an
    // organization the worker asks for whatever account it may use.
    checkAccount: (org?: string) => {
      const scope = { org: org ?? nil, site: nil, customer: nil }
      const own = profile.dataforseo
      if (hosted) return checkAccount(hosted.supplier(scope), true)
      if (own && linked(own)) {
        const supplier = forScope(scope)?.supplier
        if (supplier) return checkAccount(supplier, linkChecks)
        if (!org) return checkAccount(collector(scope, true), linkChecks, true)
        if (!linkChecks) return undefined
        // A visibility-only link has no market tariff. Use the same isolated
        // account as the collector, without publishing any keyword rates.
        return checkAccount(collector(scope, true), true)
      }
      if (own) return checkAccount(forScope(scope)?.supplier, own.settings.aiSearch)
      const file = fallback.marketSupplier
      return !org || file?.organizationId === org ? checkAccount(file, false) : undefined
    },
    // All workspace grants of the installation account share this scope.
    marketScope() {
      if (hosted) return hosted.scope
      const found =
        profile.dataforseo?.opened && forScope({ org: nil, site: nil, customer: nil })?.supplier
      return found ? supplierScope(found) : undefined
    },
    // The workspaces known to this process, reloaded on demand.
    async scopes() {
      if (Date.now() - loadedAt > 60000) await loadSites()
      return [...sites.values()]
    },
    async scopeOf(site: string) {
      if (!sites.has(site)) await loadSites()
      return sites.get(site)
    },
    // Market orders name the derived workspace grant. A grant of a changed
    // or removed profile resolves to nothing.
    async supplierByGrant(grantId: string) {
      if (!hosted && !profile.dataforseo?.opened && !former?.opened) return undefined
      for (const attempt of [0, 1]) {
        if (attempt) await loadSites()
        for (const scope of sites.values()) {
          const found = [supplier(scope), formerSupplier(scope)].find((s) => s?.grantId === grantId)
          if (found) return found
        }
      }
      return undefined
    },
    // For callers that only know the workspace. A new workspace is found
    // after the next reload, which a miss starts.
    lookupRates(s?: { site?: string; org?: string; customer?: string }) {
      if (!profile.dataforseo) return fallback.keywordRates
      if (!s?.site) return undefined
      const known =
        s.org && s.customer ? { site: s.site, org: s.org, customer: s.customer } : sites.get(s.site)
      if (!known) {
        loadSites().catch(() => undefined)
        return undefined
      }
      return rates(known)
    },
    // The link offer for scheduled checks, the same in the web server and the planner. The
    // planner reads only the installation account, so a supplier file or Connect has none.
    // Its price needs no opened account, only the supplier worker sends the order.
    lookupMarket: (s: ProviderScope) =>
      hosted
        ? hosted.supplier(s)
        : profile.dataforseo
          ? forScope(s)?.supplier
          : fallback.marketSupplier?.simulated
            ? fallback.marketSupplier
            : undefined,
    // The keyword reading profile of the account, shared by all workspaces.
    keywordProfile(): { scope: string; channel: RateCard['channel']; grant?: string } | undefined {
      const card = profile.dataforseo
        ? forScope({ org: nil, site: nil, customer: nil })?.rates
        : fallback.keywordRates
      if (!card) return undefined
      return {
        scope: rateScope(card),
        channel: card.channel,
        ...(card.connectTest && { grant: card.accountId }),
      }
    },
    fallback(): ProviderKind[] {
      return [
        ...(fallback.marketSupplier || fallback.keywordRates ? (['dataforseo'] as const) : []),
        ...(fallback.google && fallback.external !== false ? (['google'] as const) : []),
        ...(fallback.autocomplete ? (['autocomplete'] as const) : []),
      ]
    },
  }
}

export type ProviderImportOutcome = {
  kind: ProviderKind
  issue: 'ok' | 'exists' | 'conflict' | 'secret_required' | 'invalid' | 'check_failed'
}
// Stores settings from the installation command line through the migration
// role. An existing setting stays unless replace is set. Running processes
// pick the change up like a save in the operator view.
export async function importProviderSettings(
  migrateUrl: string,
  epoch: string,
  connectionKey: Buffer,
  entries: readonly (Omit<ProviderSettingsInput, 'version' | 'secret'> & { secret: string })[],
  replace: boolean,
  expectedMode: ServiceMode = 'selfhost',
  send?: Transport,
): Promise<ProviderImportOutcome[]> {
  const { importProviders } = await import('@crawlfoundry/database/operator')
  const key = installationKeys(connectionKey)
  const skipped: ProviderImportOutcome[] = []
  const stored = await importProviders(migrateUrl, epoch, (current, mode) => {
    if (mode !== expectedMode) throw new Fault('forbidden')
    return entries.flatMap((entry) => {
      if (mode !== 'selfhost' && (entry.kind === 'dataforseo' || entry.kind === 'seranking'))
        throw new Fault('forbidden')
      if (entry.kind === 'google') throw new Fault('forbidden')
      const known = current.get(entry.kind)
      const version = known?.version ?? 0
      if (version > 0 && !replace) {
        skipped.push({ kind: entry.kind, issue: 'exists' })
        return []
      }
      const parsed = ProviderSettingsInput.safeParse({ ...entry, version })
      const prepared = parsed.success ? prepareSetting(key, parsed.data) : undefined
      if (!prepared?.sealed) {
        skipped.push({ kind: entry.kind, issue: 'invalid' })
        return []
      }
      // The stored key again: its limits count without asking, like a save in the operator view.
      const kept = known?.sealed && sealsSame(key, prepared, known.sealed) ? known.sealed : undefined
      return [
        {
          ...prepared,
          sealed: kept ?? prepared.sealed,
          ...(version > 0 &&
            !kept && {
              check: async () => {
                const found = await checkProvider(entry.kind, candidateProfile(key, prepared), send)
                return validKey(found) ? found : null
              },
            }),
        },
      ]
    })
  })
  const issue = z.enum(['ok', 'conflict', 'secret_required', 'check_failed'])
  return [
    ...stored.map((item) => ({
      kind: ProviderKind.parse(item.kind),
      issue: issue.parse(item.issue),
    })),
    ...skipped,
  ]
}

export function providerSettingsService(
  db: Database,
  connectionKey: Buffer,
  hub: ProviderHub,
  send?: Transport,
  signInSend = send,
) {
  const key = installationKeys(connectionKey)
  const direct = (db.serviceMode ?? 'selfhost') === 'selfhost'
  function permit(raw: unknown) {
    const kind = raw && typeof raw === 'object' && 'kind' in raw ? raw.kind : null
    if (!direct && (kind === 'dataforseo' || kind === 'seranking')) throw new Fault('forbidden')
  }
  async function visible(
    actor: Principal,
    { items, programs, second }: Awaited<ReturnType<typeof store.settings>>,
  ): Promise<ProviderSettings> {
    // Only a login with the current OAuth client revision proves access.
    if (items.some(({ kind }) => kind === 'google' || kind === 'bing')) {
      await hub.refresh()
      const requests = items.flatMap((item) => {
        const { kind } = item
        if (kind !== 'google' && kind !== 'bing') return []
        const { current, stamp, target } = signInRequest(connectionKey, hub, kind, item)
        return current?.version === item.version && current.clientId === item.settings.clientId
          ? [{ kind, stamp, target }]
          : []
      })
      for (const { kind, checks } of await store.signInStatuses(db, actor, requests)) {
        const item = items.find((entry) => entry.kind === kind)
        if (item && checks.login) {
          item.testedAt = checks.login.checkedAt
          item.testOutcome = 'ok'
        }
      }
    }
    for (const item of items) {
      if (item.kind !== 'google' && item.kind !== 'bing') continue
      const { clientId, testing } = item.settings
      item.settings = item.kind === 'google' ? { clientId, testing } : { clientId }
      item.hint = null
    }
    const fallback = hub.fallback()
    const renderer =
      process.env.CF_RENDER_ENABLED === '1'
        ? (await db.read(actor, installation.rendererRunning))
          ? 'ready'
          : 'stopped'
        : RendererInactive.safeParse(process.env.CF_JAVASCRIPT_STATE).data
    if (direct) {
      const market = await db.read(actor, (tx) => marketServiceState(db, tx))
      return {
        ...{ items, fallback, ...(market && { market }) },
        ...(renderer && { renderer }),
        ...(programs !== null && { programs }),
        ...(second !== null && { secondPrograms: second }),
      }
    }
    return {
      directMarket: false,
      ...(db.serviceMode === 'cloud' && { cloudMarket: hub.hosted ? 'configured' : 'missing' }),
      ...(renderer && { renderer }),
      items: items.filter((i) => i.kind !== 'dataforseo'),
      fallback: fallback.filter((k) => k !== 'dataforseo'),
    }
  }
  async function view(actor: Principal): Promise<ProviderSettings> {
    return visible(actor, await store.settings(db, operator(actor)))
  }
  async function suggestionSetting(actor: Principal, active?: boolean) {
    const who = operator(actor)
    const enabled =
      active === undefined
        ? await db.read(who, (tx) => suggestions.operatorSwitch(tx, null))
        : await db.write(who, (tx) => suggestions.operatorSwitch(tx, active))
    await hub.refresh()
    const configured = hub.suggestionsConfigured()
    const stopped = enabled && configured && !(await hub.suggestionsRunning(who))
    return { enabled, configured, ...(stopped && { stopped: true as const }) }
  }
  async function models(actor: Principal, kind: AiProviderKind, manual = false) {
    const who = operator(actor)
    if (manual) {
      await store.settings(db, who)
      const access = openProfile(await store.runtime(db), key, [kind]).ai[kind]
      if (!access) throw new Fault('not_configured')
      await refreshModels(db, who, kind, access, send)
      await hub.refresh()
    }
    return modelList(db, who, kind)
  }
  async function dueModels() {
    const { ai } = hub.profile()
    const shared = modelTransport(send)
    for (const kind of AiProviderKind.options) {
      const access = ai[kind]
      if (!access) continue
      // One broken list must not hold back the others.
      await refreshModels(db, undefined, kind, access, shared).catch((error: unknown) =>
        logError('provider_settings.models_failed', error),
      )
    }
    await hub.refresh()
  }
  async function checkTransport(kind: ProviderKind, profile: InstallationProfile) {
    if (kind !== 'autocomplete' || !profile.autocomplete) return send
    requireSuggestions(await db.entry(suggestions.state))
    return suggestionTransport(db.entry, profile.autocomplete, send)
  }
  // Checks the chosen models and a new key. What is known of a kept key stays as it is.
  async function verify(who: Principal, prepared: store.Stored): Promise<store.Verified | 'conflict'> {
    const { kind, version, sealed, settings } = prepared
    const ai = AiProviderKind.safeParse(kind)
    const snapshot = ai.success ? await store.models(db, who, ai.data) : null
    const current = snapshot
      ? snapshot.current
      : (await store.settings(db, who)).items.find((item) => item.kind === kind)
    if ((current?.version ?? 0) !== version) return 'conflict'
    const offered = snapshot?.list?.fetchedAt ? snapshot.list.models : undefined
    const choose = (models: Parameters<typeof checkSelection>[3], checkingKey: boolean) => {
      if (!ai.success) return
      const saved = current ? AiSettings.parse(current.settings).models : []
      checkSelection(ai.data, AiSettings.parse(settings).models, saved, models, checkingKey)
    }
    choose(offered, Boolean(sealed))
    if (!sealed) return {}
    // Opened with the same binding as a stored credential.
    const profile = candidateProfile(key, prepared)
    const { check, list } = await checkNewKey(kind, profile, await checkTransport(kind, profile))
    if (list) choose(list.models ?? offered, false)
    return { check, ...(list && { list }) }
  }
  // Asks the provider about the stored key, for free. Only the version it was asked for keeps the answer.
  async function recheck(who: Principal, kind: ProviderKind, version: number) {
    const rows = (await store.runtime(db)).filter((row) => row.kind === kind && row.version === version)
    // The terms of a Connect link are no access of a supplier.
    if (rows[0]?.settings.link !== undefined) throw new Fault('conflict')
    const profile = openProfile(rows, key)
    const { outcome, result } = await checkProvider(kind, profile, await checkTransport(kind, profile))
    const grant = rows[0]?.grantId
    return { outcome, ...(await store.recordTest(db, who, kind, version, outcome, result, grant)) }
  }
  async function save(actor: Principal, raw: unknown): Promise<ProviderResult> {
    permit(raw)
    const input = ProviderSettingsInput.parse(raw)
    const who = operator(actor)
    const { kind, version, secret } = input
    const oauth = kind === 'google' || kind === 'bing'
    if (oauth) {
      const { items } = await store.settings(db, who)
      if ((items.find((item) => item.kind === kind)?.version ?? 0) !== version)
        return { ok: false, issue: 'conflict' }
      if (kind === 'google' && !hub.googleEnabled) throw new Fault('not_configured')
      const callback = hub.callback(kind)
      if (!validCallback(callback)) return { ok: false, issue: 'invalid' }
      if (secret !== undefined) {
        await hub.refresh()
        const revision = revisionFor(connectionKey, kind, callback, hub.profile()[kind])
        // An unreadable setting can still be replaced with a verified pair.
        if (version && !revision.grantId) {
          const row = (await store.runtime(db)).find((item) => item.kind === kind)
          if (row) Object.assign(revision, { grantId: row.grantId, version: row.version })
        }
        if ((revision.version ?? 0) !== version) return { ok: false, issue: 'conflict' }
        const reason = await checkClient(kind, callback, input.settings.clientId, secret, signInSend)
        if (reason) {
          const recorded = await db.write(who, (tx) =>
            store.observeSignIn(tx, revision, 'client', reason),
          )
          return { ok: false, issue: recorded ? reason : 'conflict' }
        }
      }
    }
    const prepared = prepareSetting(key, input)
    if (!prepared) return { ok: false, issue: 'invalid' }
    const fileClient = prepared.kind === 'google' ? hub.fileClient() : undefined
    const verified = oauth ? {} : await verify(who, prepared)
    if (verified === 'conflict') return { ok: false, issue: 'conflict' }
    const { issue, settings: stored } = await store.save(
      db,
      who,
      { ...prepared, ...(fileClient && { fileClient }) },
      verified,
    )
    if (issue !== 'ok') return { ok: false, issue }
    await hub.refresh()
    // A limit counts from here on, whatever the provider answers. Without a proven key it is asked now.
    const item = stored.items.find((entry) => entry.kind === kind)
    if (!item || prepared.sealed || oauth || item.testOutcome === 'ok')
      return { ok: true, settings: await visible(actor, stored) }
    if (kind === 'autocomplete') {
      const state = await db.entry(suggestions.state)
      if (!state.enabled || state.retryAfter) return { ok: true, settings: await visible(actor, stored) }
    }
    const { settings } = await recheck(who, kind, item.version)
    await hub.refresh()
    return { ok: true, settings: await visible(actor, settings) }
  }
  async function remove(actor: Principal, raw: unknown): Promise<ProviderResult> {
    permit(raw)
    const input = RemoveProviderSettings.parse(raw)
    const { issue, settings } = await store.remove(
      db,
      operator(actor),
      input.kind,
      input.version,
      input.kind === 'google' ? hub.fileClient() : undefined,
      input.impact,
    )
    if (issue !== 'ok') return { ok: false, issue }
    await hub.refresh()
    return { ok: true, settings: await visible(actor, settings) }
  }
  // Only the own account of a self-hosted installation. SQL checks both again.
  async function allowPrograms(actor: Principal, raw: unknown): Promise<ProviderResult> {
    if (!direct) throw new Fault('forbidden')
    const { version, allowed, language, supplier = 'dataforseo' } = ProgramConsentInput.parse(raw)
    const { allow, confirm } = consentWording(language, supplier)
    const words = `${allow}. ${confirm}`
    const who = operator(actor)
    const { issue, settings } = await store.allowPrograms(db, who, supplier, allowed, version, words)
    if (issue !== 'ok') return { ok: false, issue }
    return { ok: true, settings: await visible(actor, settings) }
  }
  async function test(actor: Principal, raw: unknown): Promise<ProviderTest> {
    permit(raw)
    const input = TestProviderSettings.parse(raw)
    const who = operator(actor)
    // Authorizes the operator before any secret is opened or sent.
    const { items } = await store.settings(db, who)
    if (!items.some((item) => item.kind === input.kind && item.version === input.version))
      throw new Fault('conflict')
    if (input.kind === 'google' || input.kind === 'bing') throw new Fault('invalid_request')
    const { outcome, settings, recorded } = await recheck(who, input.kind, input.version)
    if (!recorded) throw new Fault('conflict')
    // A failed check closes the account at once, not only with the next page.
    await hub.refresh()
    return { outcome, settings: await visible(actor, settings) }
  }
  async function localChat(actor: Principal, change?: LocalChange) {
    if (!direct) throw new Fault('forbidden')
    const who = operator(actor)
    const current = () => store.localChat(db, who)
    const before = await current()
    if (!before) throw new Fault('forbidden')
    if (!change) return before
    const input = LocalChange.parse(change)
    if (before.version !== input.version) throw new Fault('conflict')
    const authorize = async () => (await current())?.version === input.version
    const probe = input.endpoint && (await connectLocalChat(input.endpoint, authorize, send))
    const result = await store.localChat(db, who, input, probe?.contextTokens)
    if (!result) throw new Fault('conflict')
    return result
  }
  return {
    localChat,
    view,
    suggestions: suggestionSetting,
    save,
    remove,
    allowPrograms,
    test,
    models,
    dueModels,
    ...setupService(db, connectionKey, hub, direct, permit),
  }
}

// The AI providers of the installation for prompt runs, the Prompt Explorer
// and AI tracking. The first allowed model is the one in use.
// files: what the installation files configure. While they name an account, the market worker serves only that
// (deploy/providers.ts), so nobody would order answers from the apps.
export function installationVisibility(
  profile: InstallationProfile,
  files?: { marketSupplier?: Pick<MarketSupplier, 'simulated'> | undefined },
): InstallationVisibility {
  const { answers } = profile
  const result: InstallationVisibility = { ...(answers?.link && { connect: answers.link }) }
  for (const kind of ['openai', 'gemini', 'perplexity', 'anthropic', 'openrouter'] as const) {
    const entry = profile.ai[kind]
    if (!entry) continue
    // The chosen source answers for these makers. An outage never changes it.
    if (answers?.own === false && kind !== 'openai' && kind !== 'gemini') continue
    result[kind] = {
      binding: { ...store.priceBinding(entry), tariffAt: entry.tariffAt ?? 0 },
      ...(entry.tariffs && { tariffs: entry.tariffs }),
      apiKey: entry.apiKey,
      ...(entry.settings.models[0] && { model: entry.settings.models[0] }),
      ...(entry.settings.webSearch !== undefined && { webSearch: entry.settings.webSearch }),
      eurPerUsd: entry.settings.eurPerUsd,
    }
  }
  const account = profile.dataforseo
  if (account?.opened && isLinkLogin(account.settings.login)) {
    const { login, eurPerUsd } = account.settings
    result.apps = account.checkApps
      ? {
          hash: installationAccount(account.grantId, login),
          eurPerUsd,
          priceVersion: account.priceVersion,
          validUntil: account.validUntil,
          binding: store.priceBinding(account),
          connect: true,
        }
      : false
  } else if (account?.opened && account.settings.aiSearch)
    result.dataforseo = {
      binding: store.priceBinding(account),
      login: account.settings.login,
      password: account.password,
      eurPerUsd: account.settings.eurPerUsd,
    }
  if (result.dataforseo && files?.marketSupplier && !files.marketSupplier.simulated) result.apps = false
  return result
}

export function installationMeter(db: Database): VisibilityMeter {
  return {
    priced: (binding) => store.priced(db, binding),
    available: store.available,
    current: (kind, ref, maximumCents, binding) => store.current(db, kind, ref, maximumCents, binding),
    settlesWithResult: true,
    reserve: (kind, ref, maximumCents, binding) => store.reserve(db, kind, ref, maximumCents, binding),
    settle: (ref, costCents) => store.settle(db, ref, costCents),
    connect: {
      open: (ref, seller, maximumCents, binding) =>
        connectInstallation.openAnswer(db, ref, seller, maximumCents, binding),
      find: (ref) => connectInstallation.findAnswer(db, ref),
    },
  }
}
