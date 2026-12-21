import { hkdfSync } from 'node:crypto'
import { z } from 'zod'
import {
  AiProviderKind,
  AiSettings,
  AutocompleteSettings,
  DataForSeoSettings,
  ProviderKind,
  ProviderSettingsInput,
  RemoveProviderSettings,
  TestProviderSettings,
  type ProviderResult,
  type ProviderSettings,
  type ProviderTest,
  type ProviderTestOutcome,
  type ServiceMode,
} from '@crawlfoundry/contracts/provider-settings'
import { providerSettings as store, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, ProviderError } from './fault.ts'
import { digest } from './digest.ts'
import { openSealed, seal } from './sources.ts'
import { AutocompleteConfig, autocomplete } from './providers/autocomplete.ts'
import { nativeConfig } from './providers/dataforseo-config.ts'
import { apiRoot } from './providers/dataforseo-products.ts'
import { MarketSupplier, supplierScope } from './providers/market-supplier.ts'
import { keywordRates } from './providers/dataforseo-config.ts'
import { ProviderResponse, providerHttp, type Transport } from './providers/provider-http.ts'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { rateScope } from './keyword-quote.ts'
import { logError, logEvent } from './log.ts'
import type { InstallationVisibility, VisibilityMeter } from './providers/visibility-providers.ts'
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
    kind === 'dataforseo' ? settings.login : kind === 'autocomplete' ? settings.address : kind
  return { key, aad: Buffer.from(JSON.stringify([context, kind, identity ?? null])) }
}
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
export type AiProfile = {
  settings: AiSettings
  apiKey: string
  grantId: string
  version: number
  agentReady?: boolean
}
export type InstallationProfile = {
  dataforseo?: DataForSeoProfile
  autocomplete?: AutocompleteConfig
  ai: Partial<Record<AiProviderKind, AiProfile>>
}
export type ProviderScope = { org: string; site: string; customer: string }

const Secret = z.string().min(1).max(4096)
// Satisfies the profile schema where the password is not available. It never
// leaves this module because such a profile yields no supplier.
const withheld = '*'
// Without the key only the DataForSEO prices are read and no secret is opened.
export function openProfile(
  rows: store.RuntimeRow[],
  keys?: ProfileKeys,
  dataforseoOnly = false,
): InstallationProfile {
  const profile: InstallationProfile = { ai: {} }
  for (const row of rows) {
    if ((!keys || dataforseoOnly) && row.kind !== 'dataforseo') continue
    // A row that cannot be opened, for example after a key change, stays off.
    try {
      let secret = null
      if (row.sealed && keys) {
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
          settings: DataForSeoSettings.parse(row.settings),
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
  send: Transport = providerHttp(),
): Promise<ProviderTestOutcome> {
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
    if (error instanceof ProviderError) return error.issue === 'access' ? 'auth' : 'unavailable'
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
// The market worker opens DataForSEO only. The agent needs its prices
// without the password and opens only the OpenRouter setting.
export function providerHub(
  db: Database,
  connectionKey:
    Buffer | { providerKey: Buffer; task?: 'agent' } | { agentKey: Buffer; task: 'agent' } | undefined,
  fallback: {
    marketSupplier?: MarketSupplier | undefined
    keywordRates?: RateCard | undefined
    autocomplete?: boolean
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
  let signature = ''
  let derived = new Map<string, { supplier: MarketSupplier; rates: RateCard | undefined } | null>()
  let sites = new Map<string, ProviderScope>()
  let loadedAt = 0
  let loading: Promise<void> | undefined
  const listeners = new Set<(next: InstallationProfile) => void>()
  async function refresh() {
    const rows = await store.runtime(db)
    if (!direct && rows.some((row) => row.kind === 'dataforseo')) throw new Fault('forbidden')
    const next = JSON.stringify(
      rows.map((row) => [row.kind, row.grantId, row.version, row.sealed, row.agentReady]),
    )
    if (next === signature) return false
    if (worker?.task === 'agent') {
      const models = rows.filter((row) => row.kind === 'openrouter')
      profile = { ...openProfile(rows), ai: openProfile(models, key).ai }
    } else profile = openProfile(rows, key, !!worker)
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
  function forScope(s: ProviderScope) {
    const account = profile.dataforseo
    if (!account || account.validUntil <= Date.now()) return undefined
    const id = [s.org, s.site, s.customer].join(':')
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
  const supplier = (s: ProviderScope) =>
    profile.dataforseo
      ? profile.dataforseo.opened
        ? forScope(s)?.supplier
        : undefined
      : fallback.marketSupplier
  const rates = (s: ProviderScope) => (profile.dataforseo ? forScope(s)?.rates : fallback.keywordRates)
  return {
    refresh,
    loadSites,
    profile: () => profile,
    subscribe(listen: (next: InstallationProfile) => void) {
      listeners.add(listen)
      return () => listeners.delete(listen)
    },
    installation: () => !!profile.dataforseo,
    supplier,
    rates,
    // All workspace grants of the installation account share this scope.
    marketScope() {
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
      if (!profile.dataforseo?.opened) return undefined
      for (const attempt of [0, 1]) {
        if (attempt) await loadSites()
        for (const scope of sites.values()) {
          const found = forScope(scope)?.supplier
          if (found?.grantId === grantId) return found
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
      if (mode !== 'selfhost' && entry.kind === 'dataforseo') throw new Fault('forbidden')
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
    if (!direct && raw && typeof raw === 'object' && 'kind' in raw && raw.kind === 'dataforseo')
      throw new Fault('forbidden')
  }
  function visible({ items }: Pick<ProviderSettings, 'items'>): ProviderSettings {
    const fallback = hub.fallback()
    if (direct) return { items, fallback }
    return {
      directMarket: false,
      items: items.filter((i) => i.kind !== 'dataforseo'),
      fallback: fallback.filter((k) => k !== 'dataforseo'),
    }
  }
  async function view(actor: Principal): Promise<ProviderSettings> {
    return visible(await store.settings(db, operator(actor)))
  }
  async function save(actor: Principal, raw: unknown): Promise<ProviderResult> {
    permit(raw)
    const prepared = prepareSetting(key, raw)
    if (!prepared) return { ok: false, issue: 'invalid' }
    const { issue, settings: stored } = await store.save(db, operator(actor), prepared)
    if (issue !== 'ok') return { ok: false, issue }
    await hub.refresh()
    return { ok: true, settings: visible(stored) }
  }
  async function remove(actor: Principal, raw: unknown): Promise<ProviderResult> {
    permit(raw)
    const input = RemoveProviderSettings.parse(raw)
    const { issue, settings } = await store.remove(db, operator(actor), input.kind, input.version)
    if (issue !== 'ok') return { ok: false, issue }
    await hub.refresh()
    return { ok: true, settings: visible(settings) }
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
    return { outcome, settings: visible(settings) }
  }
  return { view, save, remove, test }
}

// The AI providers of the installation for prompt runs, the Prompt Explorer
// and AI tracking. The first allowed model is the one in use.
export function installationVisibility(profile: InstallationProfile): InstallationVisibility {
  const result: InstallationVisibility = {}
  for (const kind of ['openai', 'gemini', 'perplexity', 'anthropic', 'openrouter'] as const) {
    const entry = profile.ai[kind]
    if (!entry) continue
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
  return result
}

export function installationMeter(db: Database): VisibilityMeter {
  return {
    available: store.available,
    current: (kind, ref, maximumCents, binding) => store.current(db, kind, ref, maximumCents, binding),
    settlesWithResult: true,
    reserve: (kind, ref, maximumCents, binding) => store.reserve(db, kind, ref, maximumCents, binding),
    settle: (ref, costCents) => store.settle(db, ref, costCents),
  }
}
