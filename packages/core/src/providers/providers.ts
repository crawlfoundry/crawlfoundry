import type { MarketSupplier } from './market-supplier.ts'
import type { MarketLibrary } from '../market-publications.ts'
import { z } from 'zod'
import { LocalVisibility } from './visibility.ts'
export { LocalVisibility }
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { checkScript } from './script-check.ts'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import type { DirectAutocomplete } from '@crawlfoundry/contracts/keywords'
import { ProviderError, seal, openSealed, type SourceRuntime } from '../sources.ts'
import type { Provider, Login } from '@crawlfoundry/contracts/sources'
import { providerHttp, transportFor, type Transport } from './provider-http.ts'
import { ga4 } from './ga4.ts'
import { dashboardWindows } from './periods.ts'
import { searchConsole } from './search-console.ts'
import type { GoogleConfig } from '@crawlfoundry/contracts/google'
export { GoogleConfig } from '@crawlfoundry/contracts/google'
import { matomo } from './matomo.ts'
import { plausible } from './plausible.ts'
import { cloudflare } from './cloudflare.ts'
import { umami, type ManagedUmami } from './umami.ts'
export type { Transport, ProviderRequest } from './provider-http.ts'
export { ProviderResponse, authorizationError, providerHttp } from './provider-http.ts'

const httpsOrigin = z
  .url()
  .refine((value) => new URL(value).origin === value && value.startsWith('https://'))
export const LinkedUmami = z.strictObject({
  workspaceId: z.uuid(),
  domain: WebsiteDomain,
  id: z.uuid(),
  address: httpsOrigin,
  scriptOrigin: httpsOrigin,
  token: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[!-~]+$/),
})
export type LinkedUmami = z.infer<typeof LinkedUmami>
export const LinkedSites = z
  .array(LinkedUmami)
  .min(1)
  .refine(
    (sites) =>
      new Set(sites.map((s) => s.workspaceId)).size === sites.length &&
      new Set(sites.map((s) => s.address + '/' + s.id)).size === sites.length,
  )
const linkedContext = Buffer.from('crawl-foundry/linked-umami/v1')
export function sealLinkedUmami(key: Buffer, input: unknown) {
  return seal(key, LinkedUmami.parse(input), linkedContext)
}
export function openLinkedUmami(key: Buffer, data: string) {
  return LinkedUmami.parse(openSealed(key, data, linkedContext))
}
export type ProviderOptions = {
  marketSupplier?: MarketSupplier
  marketLibrary?: MarketLibrary
  visibility?: LocalVisibility
  // One binding per workspace. Each grants only its own workspace and domain.
  linkedUmami?: readonly LinkedUmami[]
  keywordRates?: RateCard
  tracking?: ManagedUmami
  proxyVisitor?: boolean
  suggestionsEnabled?: boolean
  suggestionSet?: string
  suggestionDirect?: DirectAutocomplete
  external?: boolean
  cloudGoogle?: boolean
  google?: GoogleConfig | undefined
  localGoogle?: { callback: string; prepare: (state: string) => Promise<void> }
  externalSend?: Transport
  trackingSend?: Transport
  now?: () => number
}
export function googleEnabled(options?: ProviderOptions) {
  return options?.external === true || options?.cloudGoogle === true
}
export function adapters(
  options: ProviderOptions,
  googleNetwork?: (authorize?: () => Promise<boolean>) => Transport,
) {
  const { tracking, external, externalSend, trackingSend } = options
  const remote = () => externalSend ?? providerHttp()
  const atGoogle =
    googleNetwork ?? ((authorize?: () => Promise<boolean>) => transportFor(authorize)(externalSend))
  const linked = options.linkedUmami?.length ? LinkedSites.parse(options.linkedUmami) : []
  const linkedOnly = !external && linked.length > 0
  const link = (identity: { site: string; domain: string }) =>
    linked.find((site) => site.workspaceId === identity.site && site.domain === identity.domain)
  function own(
    login: Extract<Login, { provider: 'umami' }>,
    identity: { site: string; domain: string },
    target: string,
    send: Transport,
  ) {
    if (login.auth.kind !== 'linked') {
      if (!external) throw new ProviderError('setup')
      return umami(login.auth, send)
    }
    const site = link(identity)
    if (!site || target !== site.id) throw new ProviderError('mismatch')
    return umami({ kind: 'session', address: site.address, token: site.token }, send)
  }
  const providers: Provider[] = []
  if (tracking) providers.push('tracking')
  if (external) providers.push('umami', 'matomo', 'plausible', 'cloudflare')
  if (linkedOnly) providers.push('umami')
  // The operator can add or remove a client without restarting.
  const googleReady = () => googleEnabled(options) && !!options.google
  if (googleReady()) providers.push('gsc', 'ga4')
  const candidates: SourceRuntime['candidates'] = async (login, identity, token) => {
    if (login.provider === 'gsc' && token && googleReady())
      return searchConsole(token, atGoogle()).sites(identity.domain)
    if (login.provider === 'ga4' && token && googleReady())
      return ga4(token, atGoogle()).sites(identity.domain)
    if (!external && !(linkedOnly && login.provider === 'umami' && login.auth.kind === 'linked'))
      throw new ProviderError('setup')
    if (login.provider === 'umami') {
      if (login.auth.kind !== 'linked') return umami(login.auth, remote()).sites()
      const site = link(identity)
      if (!site) throw new ProviderError('access')
      await own(login, identity, site.id, remote()).ensure(site.id, identity.domain, false)
      return [{ id: site.id, name: site.domain, domain: site.domain }]
    }
    if (login.provider === 'matomo') return matomo(login, remote()).sites(identity.domain)
    if (login.provider === 'plausible') return plausible(login, remote()).sites(identity.domain)
    if (login.provider === 'cloudflare') return cloudflare(login, remote()).sites(identity.domain)
    throw new ProviderError('setup')
  }
  const read: SourceRuntime['read'] = async (
    { identity, login, target, token, searchAiDays },
    authorize,
  ) => {
    const guarded = transportFor(authorize)
    const now = options.now?.() ?? Date.now()
    if (login.provider === 'tracking' && tracking) {
      const send = guarded(trackingSend, tracking.address)
      return umami({ kind: 'server', ...tracking }, send).report(target, identity.domain, true, now)
    }
    if (login.provider === 'gsc' && token && googleReady())
      return searchConsole(token, atGoogle(authorize)).report(
        target,
        identity.domain,
        now,
        searchAiDays ?? [],
      )
    if (login.provider === 'ga4' && token && googleReady())
      return ga4(token, atGoogle(authorize)).report(target, identity.domain, now)
    if (external && login.provider === 'matomo')
      return matomo(login, guarded(externalSend)).report(target, identity.domain, now)
    if (external && login.provider === 'plausible')
      return plausible(login, guarded(externalSend)).report(target, identity.domain, now)
    if (external && login.provider === 'cloudflare')
      return cloudflare(login, guarded(externalSend)).report(target, identity.domain, now)
    if (login.provider === 'umami')
      return own(login, identity, target, guarded(externalSend)).report(
        target,
        identity.domain,
        false,
        now,
      )
    throw new ProviderError('setup')
  }
  const vitals: NonNullable<SourceRuntime['vitals']> = async (
    { identity, login, target },
    now,
    path,
  ) => {
    if (login.provider === 'tracking' && tracking) {
      const send = trackingSend ?? providerHttp(tracking.address)
      return umami({ kind: 'server', ...tracking }, send).vitals(
        target,
        identity.domain,
        true,
        now,
        path,
      )
    }
    if (login.provider === 'umami')
      return own(login, identity, target, remote()).vitals(target, identity.domain, false, now, path)
    throw new ProviderError('setup')
  }
  const period: NonNullable<SourceRuntime['period']> = async (
    { identity, login, target, token },
    through,
    now,
    span,
    authorize,
    match,
    goals,
  ) => {
    const guarded = transportFor(authorize)
    if (login.provider === 'tracking' && tracking) {
      const send = guarded(trackingSend, tracking.address)
      return umami({ kind: 'server', ...tracking }, send).history(
        target,
        identity.domain,
        true,
        through,
        now,
        span,
      )
    }
    if (login.provider === 'umami')
      return own(login, identity, target, guarded(externalSend)).history(
        target,
        identity.domain,
        false,
        through,
        now,
        span,
        options.now?.() ?? Date.now(),
      )
    if (login.provider === 'gsc' && token && googleReady())
      return searchConsole(token, atGoogle(authorize)).history(
        target,
        identity.domain,
        through,
        span,
        options.now?.() ?? Date.now(),
        match,
      )
    if (login.provider === 'ga4' && token && googleReady())
      return ga4(token, atGoogle(authorize)).history(
        target,
        identity.domain,
        dashboardWindows(through, span),
        goals,
      )
    if (external) {
      const windows = dashboardWindows(through, span)
      const send = guarded(externalSend)
      if (login.provider === 'matomo')
        return matomo(login, send).history(target, identity.domain, windows)
      if (login.provider === 'plausible')
        return plausible(login, send).history(target, identity.domain, windows)
      if (login.provider === 'cloudflare')
        return cloudflare(login, send).history(target, identity.domain, now, windows)
    }
    throw new ProviderError('setup')
  }
  const impact: NonNullable<SourceRuntime['impact']> = (
    { identity, login, target, token },
    input,
    authorize,
  ) => {
    if (login.provider !== 'gsc' || !token || !googleReady()) throw new ProviderError('setup')
    return searchConsole(token, atGoogle(authorize)).impact(
      target,
      identity.domain,
      input,
      options.now?.() ?? Date.now(),
    )
  }
  const termDays: NonNullable<SourceRuntime['termDays']> = (
    { identity, login, target, token },
    input,
    authorize,
  ) => {
    if (login.provider !== 'gsc' || !token || !googleReady()) throw new ProviderError('setup')
    return searchConsole(token, atGoogle(authorize)).termDays(
      target,
      identity.domain,
      input,
      options.now?.() ?? Date.now(),
    )
  }
  const live: NonNullable<SourceRuntime['live']> = async (
    { identity, login, target },
    offset,
    authorize,
  ) => {
    const guarded = transportFor(authorize)
    const now = options.now?.() ?? Date.now()
    if (login.provider === 'tracking' && tracking)
      return umami({ kind: 'server', ...tracking }, guarded(trackingSend, tracking.address)).current(
        target,
        identity.domain,
        true,
        now,
        offset,
      )
    if (login.provider === 'umami')
      return own(login, identity, target, guarded(externalSend)).current(
        target,
        identity.domain,
        false,
        now,
        offset,
      )
    throw new ProviderError('setup')
  }
  const check: NonNullable<SourceRuntime['check']> = async (
    { identity, login, target, token },
    expected,
    authorize,
  ) => {
    const send = transportFor(authorize)(externalSend)
    if (login.provider === 'gsc' && token && googleReady()) {
      return (await searchConsole(token, atGoogle(authorize)).owner(target, identity.domain))
        ? 'google'
        : 'permission'
    }
    if (!expected) throw new ProviderError('setup')
    const installed =
      login.provider === 'umami' && login.auth.kind === 'linked' ? link(identity) : undefined
    const script =
      login.provider === 'tracking'
        ? expected
        : installed?.id === target
          ? {
              url: installed.scriptOrigin + '/api/website-analytics/script',
              proof: expected.proof,
              linked: true,
            }
          : null
    if (!script) throw new ProviderError('setup')
    const markup = await send({
      url: 'https://' + identity.domain + '/',
      html: true,
      headers: { accept: 'text/html' },
    })
    return checkScript(markup, { ...script, id: target, domain: identity.domain })
  }
  return {
    providers,
    async existingCounter(id: string, domain: string, authorize: () => Promise<boolean>) {
      if (!tracking) throw new ProviderError('setup')
      const send = transportFor(authorize)(trackingSend, tracking.address)
      await umami({ kind: 'server', ...tracking }, send).ensure(id, domain, true)
    },
    candidates,
    read,
    vitals,
    period,
    live,
    impact,
    termDays,
    check,
    linkedOnly,
    linkedOrigin: (origin: string) => linked.some((site) => site.scriptOrigin === origin),
    linkedSite: (identity: { site: string; domain: string }) => link(identity)?.id,
  }
}

export { locationCodes } from './dataforseo-products.ts'
export * from './keyword-data.ts'
export { autocomplete, AutocompleteConfig } from './autocomplete.ts'
export { ga4 } from './ga4.ts'
export { searchConsole } from './search-console.ts'
export {
  chatCatalog,
  chatPrice,
  chatTiers,
  openRouterChatStream,
  operates,
  prepareChat,
  type ChatEvent,
  type ChatTier,
  type RouterStreamOptions,
  type StreamOptions,
  type StreamingChatModel,
} from './chat-model.ts'
export { connectLocalChat, type LocalChatSettings } from './chat-model-local.ts'
