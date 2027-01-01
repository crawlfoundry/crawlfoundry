import { hkdfSync } from 'node:crypto'
import { z } from 'zod'
import {
  AiSettings,
  AutocompleteSettings,
  BingSettings,
  DataForSeoSettings,
  GoogleSettings,
  ProviderKind,
  type ProviderSettingsInput,
  SeRankingSettings,
  type AiProviderKind,
} from '@crawlfoundry/contracts/provider-settings'
import type { GoogleConfig } from '@crawlfoundry/contracts/google'
import type { providerSettings as store } from '@crawlfoundry/database'
import { LinkSecret } from './connect-relay/account.ts'
import { logEvent } from './log.ts'
import { AutocompleteConfig } from './providers/autocomplete.ts'
import type { LinkedAnswers } from './providers/visibility-providers.ts'
import type { ClientBinding } from './sign-in.ts'
import { openSealed, seal } from './sources.ts'

// What an installation knows of its providers: how a setting is sealed, and what opening it yields.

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
export type ProfileKeys = Buffer | { providerKey?: Buffer; agentKey: Buffer }
export function installationKeys(connectionKey: Buffer): ProfileKeys {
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
        : kind === 'bing' || kind === 'google'
          ? settings.clientId
          : kind
  return { key, aad: Buffer.from(JSON.stringify([context, kind, identity ?? null])) }
}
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
  checkApps?: boolean
  checkAi?: boolean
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
  tariffAt?: number | undefined
  tariffs?: store.RuntimeRow['tariffs']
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
  bing?: { clientId: string; clientSecret: string } & ClientBinding
  google?: GoogleConfig & ClientBinding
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
          ...(row.checkApps && { checkApps: true }),
          ...(row.checkAi && { checkAi: true }),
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
      } else if (row.kind === 'bing' || row.kind === 'google') {
        if (secret) {
          const binding = { grantId: row.grantId, version: row.version, clientSecret: secret }
          if (row.kind === 'bing') profile.bing = { ...BingSettings.parse(row.settings), ...binding }
          else profile.google = { ...GoogleSettings.parse(row.settings), ...binding }
        }
      } else if (row.kind !== 'dataforseo' && secret)
        profile.ai[row.kind] = {
          ...(row.kind === 'openrouter' && { agentReady: row.agentReady === true }),
          settings: AiSettings.parse(row.settings),
          tariffs: row.tariffs,
          tariffAt: row.tariffAt,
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

export const nil = '00000000-0000-4000-8000-000000000000'

// Validates one setting and seals its secret. The operator view and the
// installation import store exactly this.
export function prepareSetting(keys: ProfileKeys, input: ProviderSettingsInput) {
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
    ...('impact' in input && input.impact && { impact: input.impact }),
    hint: secret === undefined || input.kind === 'google' || input.kind === 'bing' ? null : hint(secret),
  }
}

export function candidateProfile(key: ProfileKeys, { kind, settings, sealed, version }: store.Stored) {
  return openProfile(
    [
      {
        kind,
        settings,
        sealed,
        version: version + 1,
        grantId: nil,
        priceVersion: 1,
        validUntil: Date.now() + 60000,
      },
    ],
    key,
  )
}

// Whether a setting brings the secret that is stored already, for the same account.
export function sealsSame(keys: ProfileKeys, { kind, settings, sealed }: store.Stored, stored: string) {
  const { key, aad } = credential(keys, kind, settings)
  try {
    return !!sealed && openSealed(key, stored, aad) === openSealed(key, sealed, aad)
  } catch {
    return false
  }
}
