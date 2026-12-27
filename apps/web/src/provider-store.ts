import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { ProvidersApi } from '@crawlfoundry/server/providers'
import {
  ProviderResult,
  ProviderSettings,
  ProviderSettingsInput,
  accountProblem,
  standardEurPer1000Units,
  type ProviderKind,
  type ProviderSetting,
} from '@crawlfoundry/contracts/provider-settings'
import { read } from './api.ts'
import type { Label, Locale } from './messages.ts'
import { problemStates } from './provider-problem.ts'

// The external accounts of the installation: how they are read, filled in and stored.
export const providersApi = hc<ProvidersApi>('/').api.v1.operator.providers
export const providerKinds: ProviderKind[] = [
  'dataforseo',
  'seranking',
  'openai',
  'gemini',
  'anthropic',
  'perplexity',
  'openrouter',
  'autocomplete',
  'crux',
]
export const providerNames = {
  dataforseo: 'prvDataforseo',
  seranking: 'prvSeranking',
  autocomplete: 'prvAutocomplete',
  openai: 'prvOpenai',
  gemini: 'prvGemini',
  anthropic: 'prvAnthropic',
  perplexity: 'prvPerplexity',
  openrouter: 'prvOpenrouter',
  crux: 'prvCrux',
  bing: 'prvBing',
  google: 'prvGoogle',
} as const satisfies Record<ProviderKind, Label>
const defaultModels: Partial<Record<GuidedProvider, string>> = {
  openai: 'gpt-6-luna',
  gemini: 'gemini-2.5-flash-lite',
  anthropic: 'claude-sonnet-5-6',
  perplexity: 'perplexity/sonar',
  // The fanout standard pair: discovery asks exactly openai/gpt-6-luna and google/gemini-3.8-flash.
  openrouter: 'openai/gpt-6-luna',
}
// What a new account starts with, before anybody has chosen.
export const isDefaultModel = (kind: GuidedProvider, models: readonly string[]) =>
  models.length === 1 && models[0] === defaultModels[kind]
// Answers to an entered pair of ID and secret.
export const refusedPairs = {
  invalid_client: 'oauthClient',
  check_unavailable: 'oauthCheckUnavailable',
  check_inconclusive: 'oauthCheckInconclusive',
} as const
export const issues = {
  ...refusedPairs,
  conflict: 'prvConflict',
  secret_required: 'prvSecretRequired',
  not_configured: 'prvNotConfigured',
  invalid: 'prvInvalid',
} as const satisfies Record<string, Label>

// Bing and Google are clients for signing in and have windows of their own.
export type GuidedProvider = Exclude<ProviderKind, 'bing' | 'google'>
export type ProviderDraft = {
  login: string
  rate: string
  keywords: boolean
  domains: boolean
  domainRows: string
  links: boolean
  linkRows: string
  aiSearch: boolean
  day: string
  month: string
  mode: 'direct' | 'gateway'
  address: string
  models: string[]
}
const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback)
const texts = (value: unknown) =>
  Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : undefined
const decimal = (value: string) => value.trim().replace(',', '.')
// An amount in euros as somebody types it, in cents. -1 is not an amount.
export const cents = (value: string) => {
  const amount = decimal(value)
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(amount)) return -1
  const [whole = '0', fraction = ''] = amount.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}
const amount = (value: number) => (value % 100 ? (value / 100).toFixed(2) : String(value / 100))
// An amount of a draft without needless decimals, such as 20 €.
export const wholeEuro = (value: string, locale: Locale) =>
  new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'EUR',
    trailingZeroDisplay: 'stripIfInteger',
  }).format(Math.max(cents(value), 0) / 100)
export const limitOf = (item: ProviderSetting | undefined, period: 'daily' | 'monthly') => {
  const value = item?.settings[`${period}LimitCents`]
  return typeof value === 'number' ? value : undefined
}

// Sensible values, so that connecting only needs the key. A limit of 0 means switched off.
export function draftOf(kind: GuidedProvider, item?: ProviderSetting): ProviderDraft {
  const s = item?.settings ?? {}
  const domainRows = typeof s.domainRows === 'number' ? s.domainRows : null
  const linkRows = typeof s.linkRows === 'number' ? s.linkRows : null
  return {
    login: text(s.login),
    rate:
      kind === 'seranking'
        ? text(s.eurPer1000Units, standardEurPer1000Units)
        : text(s.eurPerUsd, '0.92'),
    keywords: s.keywords !== false,
    domains: !item || domainRows !== null,
    domainRows: String(domainRows ?? 1000),
    links: !item || linkRows !== null,
    linkRows: String(linkRows ?? 100),
    aiSearch: s.aiSearch === true,
    day: amount(limitOf(item, 'daily') || 500),
    month: amount(limitOf(item, 'monthly') || (kind === 'dataforseo' ? 5000 : 2000)),
    mode: s.mode === 'gateway' ? 'gateway' : 'direct',
    address: text(s.address),
    models: texts(s.models) ?? [defaultModels[kind] ?? ''],
  }
}
// The same with the limits as they are stored, for a change of something else.
export const storedDraft = (kind: GuidedProvider, item?: ProviderSetting): ProviderDraft => ({
  ...draftOf(kind, item),
  day: amount(limitOf(item, 'daily') ?? 0),
  month: amount(limitOf(item, 'monthly') ?? 0),
})

function settingsOf(kind: GuidedProvider, d: ProviderDraft) {
  const limits = { dailyLimitCents: cents(d.day), monthlyLimitCents: cents(d.month) }
  if (kind === 'crux') return {}
  if (kind === 'autocomplete')
    return d.mode === 'direct' ? { mode: 'direct' } : { mode: 'gateway', address: d.address.trim() }
  if (kind === 'seranking') return { eurPer1000Units: decimal(d.rate), ...limits }
  if (kind === 'dataforseo')
    return {
      login: d.login.trim(),
      eurPerUsd: decimal(d.rate),
      keywords: d.keywords,
      domainRows: d.domains ? Number(d.domainRows) : null,
      linkRows: d.links ? Number(d.linkRows) : null,
      aiSearch: d.aiSearch,
      ...limits,
    }
  return {
    models: d.models,
    eurPerUsd: decimal(d.rate),
    monthlyLimitCents: limits.monthlyLimitCents,
  }
}
export const inputOf = (kind: GuidedProvider, version: number, draft: ProviderDraft, secret?: string) =>
  ProviderSettingsInput.safeParse({
    kind,
    version,
    settings: settingsOf(kind, draft),
    ...(secret && { secret }),
  })

export function useProviderSettings(session: string) {
  const headers = { 'X-Crawl-Session': session }
  const queryKey = ['operator-providers', session]
  const queries = useQueryClient()
  const settings = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      read(providersApi.$get({}, { init: { signal }, headers }), ProviderSettings),
    refetchInterval: ({ state }) =>
      state.data?.renderer === 'ready' || state.data?.renderer === 'stopped' ? 60_000 : false,
    retry: false,
  })
  return {
    settings,
    headers,
    stored: (next: ProviderSettings) => queries.setQueryData(queryKey, next),
    reload: () => settings.refetch().then(() => undefined),
  }
}

// An own account in place of the balance. It counts only once the supplier accepted it. Otherwise
// the answer says why not.
export async function ownAccount(
  session: string,
  kind: 'dataforseo' | 'openrouter',
  login: string,
  secret: string,
): Promise<Label | undefined> {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Provider': kind }
  const known = await read(providersApi.$get({}, { headers }), ProviderSettings)
  const item = known.items.find((entry) => entry.kind === kind)
  const input = inputOf(kind, item?.version ?? 0, { ...draftOf(kind, item), login }, secret)
  if (!input.success) return issues.invalid
  const saved = await read(providersApi.$post({ json: input.data }, { headers }), ProviderResult)
  if (!saved.ok) return issues[saved.issue]
  const stored = saved.settings.items.find((entry) => entry.kind === kind)
  if (stored?.testOutcome === 'ok') return undefined
  return problemStates[(stored && accountProblem(stored)) ?? 'unavailable']
}
