import { hkdfSync } from 'node:crypto'
import { z } from 'zod'
import {
  AiProviderKind,
  AiSettings,
  AutocompleteSettings,
  BingSettings,
  DataForSeoSettings,
  ProgramConsentInput,
  ProviderKind,
  ProviderSettingsInput,
  RemoveProviderSettings,
  SeRankingSettings,
  TestProviderSettings,
  consentWording,
  type ProviderResult,
  type ProviderSettings,
  type ProviderTest,
  type ProviderTestOutcome,
  type ServiceMode,
} from '@crawlfoundry/contracts/provider-settings'
import {
  connectInstallation,
  providerSettings as store,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { marketProviders } from '@crawlfoundry/database/market-wait'
import { Fault, ProviderError } from './fault.ts'
import { digest } from './digest.ts'
import { openSealed, seal } from './sources.ts'
import { AutocompleteConfig, autocomplete } from './providers/autocomplete.ts'
import { isLinkLogin, LinkSecret } from './connect-relay/account.ts'
import { installationAccount, nativeConfig } from './providers/dataforseo-config.ts'
import type { AppAccount } from './providers/visibility-app.ts'
export type { AppAccount }
import { apiRoot } from './providers/dataforseo-products.ts'
import { MarketSupplier, supplierScope } from './providers/market-supplier.ts'
import { checkAccount } from './providers/check-account.ts'
import { seRankingBalance, seRankingHttp } from './providers/seranking.ts'
import { chromeHistory } from './providers/chrome-ux.ts'
import { keywordRates } from './providers/dataforseo-config.ts'
import { ProviderResponse, providerHttp, type Transport } from './providers/provider-http.ts'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { rateScope } from './keyword-quote.ts'
import { logError, logEvent } from './log.ts'
import { marketServiceState } from './market-service.ts'
import type {
  InstallationVisibility,
  LinkedAnswers,
  VisibilityMeter,
} from './providers/visibility-providers.ts'
import { DEFAULT_EUR_PER_USD, VISIBILITY_MODEL_DEFAULTS } from './providers/visibility-models.ts'

// The standard model and rate for a new AI provider setting.
export const standardModels = Object.fromEntries(
  AiProviderKind.options.map((kind) => [kind, VISIBILITY_MODEL_DEFAULTS[kind].defaultModel]),
) as Record<AiProviderKind, string>
export const standardEurPerUsd = DEFAULT_EUR_PER_USD

// A separate key for installation provider secrets, derived like the mail key.
export function providerKey(connectionKey: Buffer) {
  return Buffer.from(hkdfSync('sha256', connectionKey, '', 'crawl-foundry/providers/v1', 32))
}
// An opt-in sibling of the provider key. The market worker cannot derive it.
export function agentKeyMode() {
  return z.enum(['shared', 'isolated']).parse(process.env.CF_AGENT_KEY_MODE ?? 'shared')
}
export function agentKey(connectionKey: Buffer) {
  return agentKeyMode() === 'isolated'
    ? Buffer.from(hkdfSync('sha256', connectionKey, '', 'crawl-foundry/agent-openrouter/v1', 32))
    : providerKey(connectionKey)
}
type ProfileKeys = Buffer | { providerKey?: Buffer; agentKey: Buffer }
function installationKeys(connectionKey: Buffer): ProfileKeys {
  const key = providerKey(connectionKey)
  return agentKeyMode() === 'isolated' ? { providerKey: key, agentKey: agentKey(connectionKey) } : key
}
// The sealed secret is bound to its kind and account. Moving it to another
// kind, login or gateway address fails authentication when it is opened.
function credential(keys: ProfileKeys, kind: ProviderKind, settings: Record<string, unknown>) {
  const isolated = !Buffer.isBuffer(keys) && kind === 'openrouter'
  const key = Buffer.isBuffer(keys) ? keys : isolated ? keys.agentKey : keys.providerKey
  if (!key) throw new Error('Missing provider key')
  // A mistaken mount of the shared key cannot reopen a legacy row in isolated mode.
  const context = isolated ? 'crawl-foundry/agent-secret/v1' : 'crawl-foundry/provider-secret/v1'
  const identity =
    kind === 'dataforseo'
      ? settings.login
      : kind === 'autocomplete'
        ? settings.address
        : kind === 'bing'
          ? settings.clientId
          : kind
  return { key, aad: Buffer.from(JSON.stringify([context, kind, identity ?? null])) }
}
export { rankingPreview, rankingProbe } from './ranking-sale.ts'
export function sealRankingKey(key: Buffer, apiKey: string) {
  return seal(key, apiKey, credential(key, 'seranking', {}).aad)
}

// The key of a Connect link. It is created before the link has an ID.
const linkKeyContext = Buffer.from(JSON.stringify(['crawl-foundry/connect-key/v1']))
export const sealLinkKey = (key: Buffer, secret: string) => seal(key, secret, linkKeyContext)
export const openLinkKey = (key: Buffer, sealed: string) =>
  z.string().parse(openSealed(key, sealed, linkKeyContext))
const LinkTerms = z.strictObject({
  installation: z.uuid(),
  epoch: z.uuid(),
  priceVersion: z.int().positive(),
})
function hint(secret: string) {
  return secret.length >= 16 ? secret.slice(-4) : null
}

export type DataForSeoProfile = {
  settings: DataForSeoSettings
  password: string
  // False in processes without the installation key. They price and admit,
  // but never send a request.
  opened: boolean
  grantId: string
  priceVersion: number
  validUntil: number
  version: number
}
export type SeRankingProfile = Pick<
  DataForSeoProfile,
  'grantId' | 'priceVersion' | 'validUntil' | 'version'
> & { settings: SeRankingSettings; apiKey: string }
export type AiProfile = {
  settings: AiSettings
  apiKey: string
  grantId: string
  version: number
  agentReady?: boolean
}
export type InstallationProfile = {
  dataforseo?: DataForSeoProfile
  seranking?: SeRankingProfile
  autocomplete?: AutocompleteConfig
  ai: Partial<Record<AiProviderKind, AiProfile>>
  // Free services: the Chrome UX Report and Bing Webmaster Tools.
  chrome?: { key: string }
  bing?: { clientId: string; clientSecret: string }
  // Where AI answers come from. Missing outside the web server.
  answers?: { own: boolean; link?: LinkedAnswers }
}
export type ProviderScope = { org: string; site: string; customer: string }

const Secret = z.string().min(1).max(4096)
// Satisfies the profile schema where the password is not available. It never
// leaves this module because such a profile yields no supplier.
const withheld = '*'
// Without the key no secret is opened. Only the DataForSEO prices and a
// suggestion source that has no secret are read.
export function openProfile(
  rows: store.RuntimeRow[],
  keys?: ProfileKeys,
  kinds: readonly ProviderKind[] = ProviderKind.options,
): InstallationProfile {
  const profile: InstallationProfile = { ai: {} }
  for (const row of rows) {
    if (!kinds.includes(row.kind)) continue
    if (!keys && row.kind !== 'dataforseo' && (row.kind !== 'autocomplete' || row.sealed)) continue
    // A row that cannot be opened, for example after a key change, stays off.
    try {
      let secret = null
      // While SEO data comes from Crawl Foundry the row holds the terms of the
      // link. The password then carries what a signed call needs.
      const { link, ...settings } = row.settings
      if (row.sealed && keys && link !== undefined) {
        const terms = LinkTerms.parse(link)
        const shared = Buffer.isBuffer(keys) ? keys : keys.providerKey
        if (!shared) throw new Error('Missing provider key')
        const key = openLinkKey(shared, row.sealed)
        secret = JSON.stringify(LinkSecret.parse({ link: row.grantId, ...terms, key }))
      } else if (row.sealed && keys) {
        const { key, aad } = credential(keys, row.kind, row.settings)
        secret = Secret.parse(openSealed(key, row.sealed, aad))
      }
      if (
        row.kind === 'dataforseo' &&
        (secret || (!keys && row.sealed)) &&
        row.priceVersion &&
        row.validUntil
      )
        profile.dataforseo = {
          settings: DataForSeoSettings.parse(settings),
          password: secret ?? withheld,
          opened: secret !== null,
          grantId: row.grantId,
          priceVersion: row.priceVersion,
          validUntil: row.validUntil,
          version: row.version,
        }
      else if (row.kind === 'autocomplete') {
        const settings = AutocompleteSettings.parse(row.settings)
        profile.autocomplete = AutocompleteConfig.parse(
          settings.mode === 'direct'
            ? { direct: 'google-web' }
            : { address: settings.address, token: secret },
        )
      } else if (row.kind === 'seranking') {
        if (secret && row.priceVersion && row.validUntil)
          profile.seranking = {
            settings: SeRankingSettings.parse(row.settings),
            apiKey: secret,
            grantId: row.grantId,
            priceVersion: row.priceVersion,
            validUntil: row.validUntil,
            version: row.version,
          }
      } else if (row.kind === 'crux') {
        if (secret) profile.chrome = { key: secret }
      } else if (row.kind === 'bing') {
        if (secret) profile.bing = { ...BingSettings.parse(row.settings), clientSecret: secret }
      } else if (row.kind !== 'dataforseo' && secret)
        profile.ai[row.kind] = {
          ...(row.kind === 'openrouter' && { agentReady: row.agentReady === true }),
          settings: AiSettings.parse(row.settings),
          apiKey: secret,
          grantId: row.grantId,
          version: row.version,
        }
    } catch {
      // The operator saves the setting again. The cause may quote the secret.
      logEvent('warn', 'provider_setting.unreadable', { kind: row.kind })
    }
  }
  return profile
}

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

// Free, read-only checks. None of them starts a billable request.
const accountReply = z.object({ status_code: z.int(), tasks_error: z.int().optional() })
export async function probeProvider(
  kind: ProviderKind,
  profile: InstallationProfile,
  given?: Transport,
): Promise<ProviderTestOutcome> {
  const send = given ?? providerHttp()
  try {
    if (kind === 'dataforseo') {
      const account = profile.dataforseo
      if (!account) return 'invalid'
      const authorization =
        'Basic ' + Buffer.from(account.settings.login + ':' + account.password).toString('base64')
      const raw = await send({
        method: 'GET',
        url: apiRoot + 'appendix/user_data',
        headers: { authorization },
      })
      const reply = accountReply.parse(JSON.parse(raw))
      return reply.status_code === 20000 ? 'ok' : reply.status_code === 40100 ? 'auth' : 'unavailable'
    }
    if (kind === 'seranking') {
      if (!profile.seranking) return 'invalid'
      const { active } = await seRankingBalance(given ?? seRankingHttp(), profile.seranking.apiKey)
      return active ? 'ok' : 'unavailable'
    }
    if (kind === 'autocomplete') {
      const config = profile.autocomplete
      if (!config) return 'invalid'
      await autocomplete(config, send).suggest({
        ...('direct' in config ? { direct: config.direct } : {}),
        phrase: 'crawl foundry',
        language: 'en',
        market: 'US',
        vertical: 'web',
      })
      return 'ok'
    }
    if (kind === 'crux') {
      if (!profile.chrome) return 'invalid'
      // A website Chrome always knows. The question is free like every other.
      await chromeHistory(send, profile.chrome.key, { origin: 'https://web.dev' }, 'all')
      return 'ok'
    }
    // Microsoft describes no way to test a client. The first sign-in proves it.
    if (kind === 'bing') return 'invalid'
    const ai = profile.ai[kind]
    if (!ai) return 'invalid'
    const request = {
      openai: {
        url: 'https://api.openai.com/v1/models',
        headers: { authorization: 'Bearer ' + ai.apiKey },
      },
      gemini: {
        url: 'https://generativelanguage.googleapis.com/v1beta/models',
        headers: { 'x-goog-api-key': ai.apiKey },
      },
      anthropic: {
        url: 'https://api.anthropic.com/v1/models',
        headers: { 'x-api-key': ai.apiKey, 'anthropic-version': '2023-06-01' },
      },
      // No free listing. An empty request is refused after authentication and never billed.
      perplexity: {
        url: 'https://api.perplexity.ai/v1/agent',
        headers: { authorization: 'Bearer ' + ai.apiKey, 'content-type': 'application/json' },
        body: '{}',
      },
      // Reads the key's own limit and usage. https://openrouter.ai/docs/api/reference/limits
      openrouter: {
        url: 'https://openrouter.ai/api/v1/key',
        headers: { authorization: 'Bearer ' + ai.apiKey },
      },
    }[kind]
    let raw: string
    try {
      raw = await send({ method: 'body' in request ? 'POST' : 'GET', ...request })
    } catch (error) {
      if (
        kind === 'perplexity' &&
        error instanceof ProviderResponse &&
        [400, 422].includes(error.status)
      )
        return 'ok'
      throw error
    }
    z.object({}).passthrough().parse(JSON.parse(raw))
    return 'ok'
  } catch (error) {
    if (error instanceof ProviderError)
      return error.issue === 'access' || (kind === 'crux' && error.issue === 'setup')
        ? 'auth'
        : 'unavailable'
    return 'unavailable'
  }
}

function operator(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return actor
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
      ]),
      answers,
    ])
    if (next === signature) return false
    if (worker?.task === 'agent') {
      const models = rows.filter((row) => row.kind === 'openrouter')
      profile = { ...openProfile(rows), ai: openProfile(models, key).ai }
    } else profile = openProfile(rows, key, worker && marketProviders)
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
    former: () => former,
    subscribe(listen: (next: InstallationProfile) => void) {
      listeners.add(listen)
      return () => listeners.delete(listen)
    },
    installation: () => !!profile.dataforseo,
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
            }
          : undefined
      const file = fallback.marketSupplier
      if (!file?.dataforseo || file.simulated || file.organizationId !== org) return undefined
      const { login, password } = file.dataforseo
      return { key: ['file', file.grantId, file.priceVersion].join(':'), login, password }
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
        if (!account?.opened || linked(account)) return []
        const { login, eurPerUsd } = account.settings
        const { password, priceVersion, validUntil } = account
        const hash = installationAccount(account.grantId, login)
        const binding = store.priceBinding(account)
        const orders = account === profile.dataforseo && account.settings.aiSearch && validUntil > now
        const own = { hash, login, password, eurPerUsd, priceVersion, validUntil, binding }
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
      // Checks are not sold through Connect yet, so none is offered.
      if (linked(own)) return undefined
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
        ...(fallback.autocomplete ? (['autocomplete'] as const) : []),
      ]
    },
  }
}
const nil = '00000000-0000-4000-8000-000000000000'

// Validates one setting and seals its secret. The operator view and the
// installation import store exactly this.
function prepareSetting(keys: ProfileKeys, raw: unknown) {
  const input = ProviderSettingsInput.parse(raw)
  if (
    input.kind === 'autocomplete' &&
    input.settings.mode === 'gateway' &&
    !AutocompleteConfig.safeParse({
      address: input.settings.address,
      token: input.secret ?? 'x'.repeat(32),
    }).success
  )
    return undefined
  const settings = input.settings as Record<string, unknown>
  const { key, aad } = credential(keys, input.kind, settings)
  const secret =
    input.kind === 'autocomplete' && input.settings.mode === 'direct' ? undefined : input.secret
  return {
    kind: input.kind,
    version: input.version,
    settings: input.settings,
    sealed: secret === undefined ? null : seal(key, secret, aad),
    hint: secret === undefined ? null : hint(secret),
  }
}

export type ProviderImportOutcome = {
  kind: ProviderKind
  issue: 'ok' | 'exists' | 'conflict' | 'secret_required' | 'invalid'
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
): Promise<ProviderImportOutcome[]> {
  const { importProviders } = await import('@crawlfoundry/database/operator')
  const key = installationKeys(connectionKey)
  const skipped: ProviderImportOutcome[] = []
  const stored = await importProviders(migrateUrl, epoch, (current, mode) => {
    if (mode !== expectedMode) throw new Fault('forbidden')
    return entries.flatMap((entry) => {
      if (mode !== 'selfhost' && (entry.kind === 'dataforseo' || entry.kind === 'seranking'))
        throw new Fault('forbidden')
      const version = current.get(entry.kind) ?? 0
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
      return [{ ...prepared, sealed: prepared.sealed }]
    })
  })
  const issue = z.enum(['ok', 'conflict', 'secret_required'])
  return [
    ...stored.map((item) => ({ kind: ProviderKind.parse(item.kind), issue: issue.parse(item.issue) })),
    ...skipped,
  ]
}

export function providerSettingsService(
  db: Database,
  connectionKey: Buffer,
  hub: ProviderHub,
  send?: Transport,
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
    const fallback = hub.fallback()
    if (direct) {
      const market = await db.read(actor, (tx) => marketServiceState(db, tx))
      return {
        ...{ items, fallback, ...(market && { market }) },
        ...(programs !== null && { programs }),
        ...(second !== null && { secondPrograms: second }),
      }
    }
    return {
      directMarket: false,
      items: items.filter((i) => i.kind !== 'dataforseo'),
      fallback: fallback.filter((k) => k !== 'dataforseo'),
    }
  }
  async function view(actor: Principal): Promise<ProviderSettings> {
    return visible(actor, await store.settings(db, operator(actor)))
  }
  async function save(actor: Principal, raw: unknown): Promise<ProviderResult> {
    permit(raw)
    const prepared = prepareSetting(key, raw)
    if (!prepared) return { ok: false, issue: 'invalid' }
    const { issue, settings: stored } = await store.save(db, operator(actor), prepared)
    if (issue !== 'ok') return { ok: false, issue }
    await hub.refresh()
    return { ok: true, settings: await visible(actor, stored) }
  }
  async function remove(actor: Principal, raw: unknown): Promise<ProviderResult> {
    permit(raw)
    const input = RemoveProviderSettings.parse(raw)
    const { issue, settings } = await store.remove(db, operator(actor), input.kind, input.version)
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
    const rows = (await store.runtime(db)).filter(
      (row) => row.kind === input.kind && row.version === input.version,
    )
    const outcome = await probeProvider(input.kind, openProfile(rows, key), send)
    const { settings } = await store.recordTest(db, who, input.kind, input.version, outcome)
    return { outcome, settings: await visible(actor, settings) }
  }
  return { view, save, remove, allowPrograms, test }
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
      binding: store.priceBinding(entry),
      apiKey: entry.apiKey,
      ...(entry.settings.models[0] && { model: entry.settings.models[0] }),
      ...(entry.settings.webSearch !== undefined && { webSearch: entry.settings.webSearch }),
      eurPerUsd: entry.settings.eurPerUsd,
    }
  }
  const account = profile.dataforseo
  if (account?.opened && account.settings.aiSearch)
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
