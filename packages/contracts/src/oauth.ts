import { z } from 'zod'
import { OrganizationId, Site, WorkspaceId } from './access.ts'
import { MeasurementFeature, PeriodBinding, ReaderLifetime, approvedFeatures } from './settings.ts'

export const oauthClientIdPrefix = 'cfc_'
export const oauthAccessTokenPrefix = 'cfoa_'
export const oauthRefreshTokenPrefix = 'cfor_'
export const oauthCodePrefix = 'cfoc_'

export const oauthAccessTtlSeconds = 900
export const oauthRefreshTtlMs = 30 * 24 * 60 * 60 * 1000
export const oauthCodeTtlMs = 60 * 1000
export const oauthRequestTtlMs = 10 * 60 * 1000

// Announced to every client. Programs ask for all of them, and nobody can approve two
// kinds of access at once, so audit:read is no longer announced. It keeps working for
// programs that ask for it by name (docs/adr/0020-agent-access.md).
export const oauthConnectionScopes = ['mcp', 'offline_access'] as const
export const oauthScopesSupported = oauthConnectionScopes
export const oauthAllowedRequestScopes = ['audit:read', 'mcp:read', 'mcp', 'offline_access'] as const

// Installed programs return to a scheme of their own. Those of the system and the browser open
// something else, and a person ends up there after a refusal as well.
const forbiddenSchemes = new Set([
  'http:',
  'https:',
  'javascript:',
  'data:',
  'vbscript:',
  'file:',
  'blob:',
  'about:',
  'ftp:',
  'ftps:',
  'ws:',
  'wss:',
  'mailto:',
  'tel:',
  'sms:',
  ...['search:', 'search-ms:', 'shell:', 'intent:', 'ssh:', 'smb:', 'ldap:', 'ldaps:', 'telnet:'],
  ...['view-source:', 'filesystem:', 'jar:', 'res:', 'chrome:', 'chrome-extension:', 'edge:'],
  ...['moz-extension:', 'resource:'],
])
const systemScheme = /^ms-/

export function isAllowedRedirectUri(raw: string): boolean {
  if (!raw || raw.length > 512 || /[\p{Cc}\s]/u.test(raw)) return false
  const parsed = URL.parse(raw)
  if (!parsed || parsed.hash !== '' || parsed.username !== '' || parsed.password !== '') return false
  if (parsed.protocol === 'https:') return parsed.hostname.length > 0
  if (parsed.protocol === 'http:')
    return (
      parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]'
    )
  if (
    !/^[a-z][a-z0-9+.-]{1,31}:$/.test(parsed.protocol) ||
    forbiddenSchemes.has(parsed.protocol) ||
    systemScheme.test(parsed.protocol)
  )
    return false
  return parsed.hostname.length > 0 || parsed.pathname.length > 0
}

export function isAllowedPublicUrl(raw: string): boolean {
  if (!raw || raw.length > 256 || /[\p{Cc}\s]/u.test(raw)) return false
  const parsed = URL.parse(raw)
  if (!parsed || parsed.hash !== '' || parsed.username !== '' || parsed.password !== '') return false
  if (parsed.protocol === 'https:') return parsed.hostname.length > 0
  return (
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
  )
}

export function parseOAuthScopes(raw: string): string[] | null {
  const tokens = raw.trim().split(/\s+/).filter(Boolean)
  if (!tokens.length || tokens.length > 10) return null
  const unique = [...new Set(tokens)]
  if (!unique.every((token) => (oauthAllowedRequestScopes as readonly string[]).includes(token)))
    return null
  return unique
}

export const OAuthClientId = z.string().regex(/^cfc_[a-f0-9]{32}$/)
export const OAuthAccessToken = z.string().regex(/^cfoa_[a-f0-9]{64}$/)
export const OAuthRefreshToken = z.string().regex(/^cfor_[a-f0-9]{64}$/)
export const OAuthCode = z.string().regex(/^cfoc_[a-f0-9]{64}$/)
export const OAuthRequestToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const OAuthCodeChallenge = z.string().regex(/^[A-Za-z0-9_-]{43,128}$/)
export const OAuthCodeVerifier = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/)
export const OAuthState = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[\x20-\x7e]+$/)
export const OAuthClientName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}]+$/u)
export const OAuthTokenAuthMethod = z.enum(['none', 'client_secret_post', 'client_secret_basic'])
export type OAuthTokenAuthMethod = z.infer<typeof OAuthTokenAuthMethod>

export const ProtectedResourceMetadata = z.strictObject({
  resource: z.url().max(512),
  authorization_servers: z.array(z.url().max(512)).min(1).max(10),
  bearer_methods_supported: z.tuple([z.literal('header')]),
  scopes_supported: z.array(z.string().min(1).max(64)).min(1).max(20),
  resource_name: z.string().min(1).max(120),
})
export type ProtectedResourceMetadata = z.infer<typeof ProtectedResourceMetadata>

export const AuthorizationServerMetadata = z.strictObject({
  issuer: z.url().max(512),
  authorization_endpoint: z.url().max(512),
  token_endpoint: z.url().max(512),
  registration_endpoint: z.url().max(512),
  revocation_endpoint: z.url().max(512),
  response_types_supported: z.tuple([z.literal('code')]),
  response_modes_supported: z.tuple([z.literal('query')]),
  grant_types_supported: z
    .array(z.enum(['authorization_code', 'refresh_token']))
    .min(2)
    .max(2),
  token_endpoint_auth_methods_supported: z.array(OAuthTokenAuthMethod).min(1).max(3),
  code_challenge_methods_supported: z.tuple([z.literal('S256')]),
  scopes_supported: z.array(z.string().min(1).max(64)).min(1).max(20),
})
export type AuthorizationServerMetadata = z.infer<typeof AuthorizationServerMetadata>

// A name stands in the sentence that asks a person for access. Marks that turn the direction
// of the text, hide in it or pile up over the lines around it could disguise that sentence.
const disguise =
  /[\p{Bidi_Control}\p{Co}\p{Cs}\p{Zl}\p{Zp}]|(?!\u200c|\u200d|\ufe0e|\ufe0f)\p{Default_Ignorable_Code_Point}|\p{M}{4,}/u
const visible = /[^\s\p{Default_Ignorable_Code_Point}\p{M}]/u
const ProgramName = OAuthClientName.refine((name) => !disguise.test(name) && visible.test(name))

// Registration metadata only. Both client types use the same redirect and consent checks.
const applicationType = z.enum(['native', 'web']).optional()
const OAuthRedirectUri = z.string().max(512).refine(isAllowedRedirectUri)
const OAuthPublicUrl = z.string().max(256).refine(isAllowedPublicUrl)

export const OAuthClientRegistrationRequest = z.strictObject({
  application_type: applicationType,
  client_name: ProgramName.optional(),
  redirect_uris: z.array(OAuthRedirectUri).min(1).max(10),
  grant_types: z
    .array(z.enum(['authorization_code', 'refresh_token']))
    .min(1)
    .max(2)
    .refine((items) => items.includes('authorization_code'))
    .optional(),
  response_types: z.array(z.literal('code')).min(1).max(1).optional(),
  token_endpoint_auth_method: OAuthTokenAuthMethod.optional(),
  scope: z
    .string()
    .max(256)
    .refine((value) => parseOAuthScopes(value) !== null)
    .optional(),
  client_uri: OAuthPublicUrl.optional(),
  logo_uri: OAuthPublicUrl.optional(),
  tos_uri: OAuthPublicUrl.optional(),
  policy_uri: OAuthPublicUrl.optional(),
  contacts: z.array(z.email().max(254)).max(5).optional(),
  software_id: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[^\p{Cc}]+$/u)
    .optional(),
  software_version: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\p{Cc}]+$/u)
    .optional(),
})
export type OAuthClientRegistrationRequest = z.infer<typeof OAuthClientRegistrationRequest>

export const OAuthClientRegistrationResponse = z.strictObject({
  application_type: applicationType,
  client_id: OAuthClientId,
  client_id_issued_at: z.int().nonnegative(),
  client_name: OAuthClientName,
  redirect_uris: z.array(OAuthRedirectUri).min(1).max(10),
  grant_types: z
    .array(z.enum(['authorization_code', 'refresh_token']))
    .min(1)
    .max(2),
  response_types: z.tuple([z.literal('code')]),
  token_endpoint_auth_method: OAuthTokenAuthMethod,
  scope: z.string().min(1).max(256),
  client_secret: z.string().min(32).max(128).optional(),
  client_secret_expires_at: z.literal(0).optional(),
})
export type OAuthClientRegistrationResponse = z.infer<typeof OAuthClientRegistrationResponse>

export const OAuthTokenResponse = z.strictObject({
  access_token: OAuthAccessToken,
  token_type: z.literal('Bearer'),
  expires_in: z.int().positive(),
  refresh_token: OAuthRefreshToken,
  scope: z.string().min(1).max(256),
})
export type OAuthTokenResponse = z.infer<typeof OAuthTokenResponse>

export const OAuthErrorResponse = z.strictObject({
  error: z.string().min(1).max(64),
  error_description: z.string().min(1).max(300).optional(),
})
export type OAuthErrorResponse = z.infer<typeof OAuthErrorResponse>

export const OAuthApprovals = z.strictObject({
  googleSearch: PeriodBinding.optional(),
  monitoring: PeriodBinding.optional(),
  visibility: z.literal(true).optional(),
  content: z.literal(true).optional(),
})
export type OAuthApprovals = z.infer<typeof OAuthApprovals>

export const OAuthRequestTicket = z.strictObject({
  request: OAuthRequestToken,
})
export type OAuthRequestTicket = z.infer<typeof OAuthRequestTicket>

export const OAuthConsentSite = z.strictObject({
  workspaceId: WorkspaceId,
  domain: Site.shape.domain,
  displayName: z.string().min(1).max(100).nullable(),
  modules: z.array(MeasurementFeature),
  approvals: OAuthApprovals,
})
export type OAuthConsentSite = z.infer<typeof OAuthConsentSite>

export const OAuthConsentOrganization = z.strictObject({
  organizationId: OrganizationId,
  name: Site.shape.organization,
  sites: z.array(OAuthConsentSite).max(500),
})
export type OAuthConsentOrganization = z.infer<typeof OAuthConsentOrganization>

export const OAuthRequestPreview = z.strictObject({
  clientId: OAuthClientId,
  clientName: OAuthClientName,
  redirectUri: OAuthRedirectUri,
  resource: z.url().max(512),
  scope: z.string().min(1).max(256),
  expiresAt: z.int().positive(),
  organizations: z.array(OAuthConsentOrganization).max(200),
})
export type OAuthRequestPreview = z.infer<typeof OAuthRequestPreview>

export const OAuthRequestDecision = z.discriminatedUnion('decision', [
  z.strictObject({
    request: OAuthRequestToken,
    decision: z.literal('deny'),
  }),
  z.strictObject({
    request: OAuthRequestToken,
    decision: z.literal('approve'),
    organizationId: OrganizationId,
    workspaceId: WorkspaceId,
    domain: Site.shape.domain,
    scope: z.enum(['audit:read', 'audit:read market:read']),
    measurements: OAuthApprovals.refine((value) => approvedFeatures(value).length > 0).optional(),
    lifetimeDays: ReaderLifetime.optional(),
    confirmed: z.literal(true),
  }),
])
export type OAuthRequestDecision = z.infer<typeof OAuthRequestDecision>

export const OAuthDecisionResult = z.strictObject({
  redirectTo: z.string().min(1).max(2048),
})
export type OAuthDecisionResult = z.infer<typeof OAuthDecisionResult>

export const OAuthConnectionInfo = z.strictObject({
  grantId: z.uuid(),
  clientId: OAuthClientId,
  clientName: OAuthClientName,
})
export type OAuthConnectionInfo = z.infer<typeof OAuthConnectionInfo>

export const OAuthConnections = z.strictObject({
  workspaceId: WorkspaceId,
  connections: z.array(OAuthConnectionInfo).max(100),
})
export type OAuthConnections = z.infer<typeof OAuthConnections>
