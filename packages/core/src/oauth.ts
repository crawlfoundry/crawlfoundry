import { randomBytes } from 'node:crypto'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AuthorizationServerMetadata,
  OAuthAccessToken,
  OAuthClientId,
  OAuthClientRegistrationRequest,
  OAuthClientRegistrationResponse,
  OAuthCode,
  OAuthCodeChallenge,
  OAuthCodeVerifier,
  OAuthConnections,
  OAuthDecisionResult,
  OAuthRefreshToken,
  OAuthRequestDecision,
  OAuthRequestPreview,
  OAuthRequestTicket,
  OAuthState,
  OAuthTokenResponse,
  ProtectedResourceMetadata,
  isAllowedRedirectUri,
  oauthAccessTokenPrefix,
  oauthAccessTtlSeconds,
  oauthClientIdPrefix,
  oauthConnectionScopes,
  oauthCodePrefix,
  oauthCodeTtlMs,
  oauthRefreshTokenPrefix,
  oauthRefreshTtlMs,
  oauthRequestTtlMs,
  oauthScopesSupported,
  parseOAuthScopes,
  type OAuthConsentOrganization,
  type OAuthTokenAuthMethod,
} from '@crawlfoundry/contracts/oauth'
import { bind, listScopes, oauth, settings, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, digest, resolveScope, workspaceQuery } from './access.ts'

export type OAuthProtocolFailure = {
  ok: false
  status: 400 | 401
  error:
    | 'invalid_request'
    | 'invalid_client'
    | 'invalid_grant'
    | 'invalid_scope'
    | 'invalid_target'
    | 'invalid_redirect_uri'
    | 'invalid_client_metadata'
    | 'unsupported_grant_type'
    | 'unauthorized_client'
  error_description: string
}

export type ClientCredentials = {
  clientId: string | null
  authMethod: OAuthTokenAuthMethod
  secret: string | null
  malformed?: boolean
}

// The address of the MCP server. With a customer it only takes connections of this one,
// so a program can hold one server entry per customer.
export function mcpAddress(origin: string, customer?: string) {
  if (new URL(origin).origin !== origin) throw new Error('Invalid origin')
  return origin + '/mcp' + (customer ? '/' + customer : '')
}
export const customerOf = (path: string) =>
  /\/mcp\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(path)?.[1]
// A resource named by a client, or the plain address. Null for any other. Which tools a program
// loads at once is a wish in its address and changes nothing about the access.
function requestedAddress(origin: string, raw: string | null) {
  if (raw === null) return mcpAddress(origin)
  const plain = raw.replace(/\?tools=(?:full|compact)$/, '')
  return plain === mcpAddress(origin, customerOf(plain)) ? plain : null
}

export function protectedResourceMetadata(origin: string, customer?: string): ProtectedResourceMetadata {
  return ProtectedResourceMetadata.parse({
    resource: mcpAddress(origin, customer),
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    scopes_supported: [...(customer ? oauthConnectionScopes : oauthScopesSupported)],
    resource_name: 'Crawl Foundry MCP',
  })
}

export function authorizationServerMetadata(origin: string): AuthorizationServerMetadata {
  if (new URL(origin).origin !== origin) throw new Error('Invalid origin')
  return AuthorizationServerMetadata.parse({
    issuer: origin,
    authorization_endpoint: origin + '/oauth/authorize',
    token_endpoint: origin + '/oauth/token',
    registration_endpoint: origin + '/oauth/register',
    revocation_endpoint: origin + '/oauth/revoke',
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: [...oauthScopesSupported],
  })
}

const connectionScope = oauthConnectionScopes.join(' ')
function normalizeScopeString(raw?: string | null) {
  if (!raw || raw.trim() === '') return connectionScope
  const parsed = parseOAuthScopes(raw)
  if (!parsed) return null
  // Two different kinds of access. Nobody can approve both at once.
  if (parsed.includes('mcp'))
    return parsed.every((item) => item === 'mcp' || item === 'offline_access') ? connectionScope : null
  const normalized = new Set<string>(['audit:read'])
  for (const item of parsed) normalized.add(item === 'mcp:read' ? 'audit:read' : item)
  if (parsed.includes('offline_access')) normalized.add('offline_access')
  return [...normalized].join(' ')
}

export async function registerClient(
  db: Database,
  raw: unknown,
): Promise<{ ok: true; client: OAuthClientRegistrationResponse } | OAuthProtocolFailure> {
  const parsed = OAuthClientRegistrationRequest.safeParse(raw)
  if (!parsed.success) {
    const redirectIssue = parsed.error.issues.some((issue) => issue.path[0] === 'redirect_uris')
    return {
      ok: false,
      status: 400,
      error: redirectIssue ? 'invalid_redirect_uri' : 'invalid_client_metadata',
      error_description: 'Invalid client registration metadata',
    }
  }
  const data = parsed.data
  const grantTypes = [...new Set(data.grant_types ?? ['authorization_code', 'refresh_token'])]
  const responseTypes = data.response_types ?? (['code'] as const)
  const authMethod = data.token_endpoint_auth_method ?? 'none'
  const clientName = data.client_name ?? 'MCP Client'
  const scope = normalizeScopeString(data.scope)
  if (!scope)
    return {
      ok: false,
      status: 400,
      error: 'invalid_client_metadata',
      error_description: 'Unsupported scope',
    }

  const clientId = oauthClientIdPrefix + randomBytes(16).toString('hex')
  const clientSecret = authMethod === 'none' ? undefined : randomBytes(32).toString('hex')
  const secretHash = clientSecret ? digest(clientSecret) : null
  const metadata: Record<string, unknown> = {}
  if (data.application_type !== undefined) metadata.application_type = data.application_type
  if (data.client_uri !== undefined) metadata.client_uri = data.client_uri
  if (data.logo_uri !== undefined) metadata.logo_uri = data.logo_uri
  if (data.tos_uri !== undefined) metadata.tos_uri = data.tos_uri
  if (data.policy_uri !== undefined) metadata.policy_uri = data.policy_uri
  if (data.contacts !== undefined) metadata.contacts = data.contacts
  if (data.software_id !== undefined) metadata.software_id = data.software_id
  if (data.software_version !== undefined) metadata.software_version = data.software_version

  const created = await db.entry((tx) =>
    oauth.registerClient(tx, {
      clientId,
      clientName,
      secretHash,
      authMethod,
      redirectUris: data.redirect_uris,
      grantTypes,
      responseTypes: [...responseTypes],
      scope,
      metadata,
    }),
  )

  return {
    ok: true,
    client: OAuthClientRegistrationResponse.parse({
      client_id: created.client_id,
      ...(data.application_type ? { application_type: data.application_type } : {}),
      client_id_issued_at: created.client_id_issued_at,
      client_name: clientName,
      redirect_uris: data.redirect_uris,
      grant_types: grantTypes,
      response_types: ['code'],
      token_endpoint_auth_method: authMethod,
      scope,
      ...(clientSecret !== undefined
        ? { client_secret: clientSecret, client_secret_expires_at: 0 as const }
        : {}),
    }),
  }
}

export async function beginAuthorize(
  db: Database,
  origin: string,
  params: URLSearchParams,
): Promise<{ ok: true; requestToken: string } | OAuthProtocolFailure> {
  const clientId = params.get('client_id')
  const redirectUri = params.get('redirect_uri')
  const responseType = params.get('response_type')
  const codeChallenge = params.get('code_challenge')
  const codeChallengeMethod = params.get('code_challenge_method')
  const rawResource = params.get('resource')
  const rawState = params.get('state')
  const rawScope = params.get('scope')

  if (!clientId || !OAuthClientId.safeParse(clientId).success)
    return { ok: false, status: 400, error: 'invalid_client', error_description: 'Unknown client' }
  if (!redirectUri || !isAllowedRedirectUri(redirectUri))
    return {
      ok: false,
      status: 400,
      error: 'invalid_redirect_uri',
      error_description: 'Invalid redirect_uri',
    }
  if (responseType !== 'code')
    return {
      ok: false,
      status: 400,
      error: 'invalid_request',
      error_description: 'response_type=code is required',
    }
  if (codeChallengeMethod !== 'S256')
    return {
      ok: false,
      status: 400,
      error: 'invalid_request',
      error_description: 'PKCE S256 is required',
    }
  if (!codeChallenge || !OAuthCodeChallenge.safeParse(codeChallenge).success)
    return {
      ok: false,
      status: 400,
      error: 'invalid_request',
      error_description: 'Invalid code_challenge',
    }
  if (rawState !== null && !OAuthState.safeParse(rawState).success)
    return {
      ok: false,
      status: 400,
      error: 'invalid_request',
      error_description: 'Invalid state parameter',
    }
  const resource = requestedAddress(origin, rawResource)
  if (!resource)
    return {
      ok: false,
      status: 400,
      error: 'invalid_target',
      error_description: 'Invalid resource indicator',
    }
  const customer = customerOf(resource) !== undefined
  const scope = normalizeScopeString(rawScope ?? (customer ? connectionScope : null))
  if (!scope || (customer && scope !== connectionScope))
    return {
      ok: false,
      status: 400,
      error: 'invalid_scope',
      error_description: 'Unsupported scope requested',
    }

  const requestToken = randomBytes(32).toString('base64url')
  const result = await db.entry((tx) =>
    oauth.beginAuthorize(tx, {
      requestHash: digest(requestToken),
      clientId,
      redirectUri,
      resource,
      scope,
      state: rawState,
      codeChallenge,
      codeChallengeMethod: 'S256',
      expiresAt: Date.now() + oauthRequestTtlMs,
    }),
  )
  if ('error' in result)
    return {
      ok: false,
      status: 400,
      error: result.error,
      error_description:
        result.error === 'invalid_redirect_uri'
          ? 'Redirect URI does not match registered client'
          : 'Authorization request rejected',
    }
  return { ok: true, requestToken }
}

export async function previewRequest(db: Database, actor: Principal, raw: OAuthRequestTicket) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const { request } = OAuthRequestTicket.parse(raw)
  const requestHash = digest(request)
  return db.read(actor, async (tx) => {
    const preview = await oauth.previewRequest(tx, requestHash)
    if (!preview) throw new Fault('forbidden')
    if ('error' in preview) throw new Fault(preview.error === 'expired' ? 'detail_expired' : 'not_found')

    const ownerRows = await oauth.ownerSites(tx)
    const scopes = await listScopes(tx)
    const displayNames = new Map(ownerRows.map((row) => [row.site, row.displayName]))
    const byOrg = new Map<string, OAuthConsentOrganization>()

    for (const s of scopes) {
      if (!s.writable || !displayNames.has(s.site)) continue
      await bind(tx, s, 'read')
      const measurements = await oauth.siteMeasurements(tx, s.site)
      const approvals: Record<string, string | true> = {}
      for (const m of measurements) approvals[m.feature] = m.binding
      let org = byOrg.get(s.org)
      if (!org) {
        org = { organizationId: s.org, name: s.organization, sites: [] }
        byOrg.set(s.org, org)
      }
      org.sites.push({
        workspaceId: s.site,
        domain: s.domain,
        displayName: displayNames.get(s.site) ?? null,
        modules: measurements.map((m) => m.feature),
        approvals,
      })
    }

    return OAuthRequestPreview.parse({
      ...preview,
      organizations: [...byOrg.values()],
    })
  })
}

export async function decideRequest(db: Database, actor: Principal, raw: OAuthRequestDecision) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const decision = OAuthRequestDecision.parse(raw)
  const requestHash = digest(decision.request)

  return db.write(actor, async (tx) => {
    if (decision.decision === 'deny') {
      const result = await oauth.decideRequest(tx, {
        requestHash,
        decision: 'deny',
        workspaceId: null,
        organizationId: null,
        domain: null,
        market: false,
        approvals: null,
        lifetimeDays: null,
        grantSalt: null,
        codeHash: null,
        codeExpiresAt: null,
      })
      if ('error' in result)
        throw new Fault(
          result.error === 'expired'
            ? 'detail_expired'
            : result.error === 'limit_reached'
              ? 'limit_reached'
              : 'not_found',
        )
      const target = new URL(result.redirect_uri)
      target.searchParams.set('error', 'access_denied')
      if (result.state !== null) target.searchParams.set('state', result.state)
      return OAuthDecisionResult.parse({ redirectTo: target.toString() })
    }

    const scope = await resolveScope(tx, WorkspaceId.parse(decision.workspaceId), 'start')
    if (scope.org !== OrganizationId.parse(decision.organizationId)) throw new Fault('forbidden')
    if (scope.domain !== decision.domain) throw new Fault('conflict')

    const code = oauthCodePrefix + randomBytes(32).toString('hex')
    const result = await oauth.decideRequest(tx, {
      requestHash,
      decision: 'approve',
      workspaceId: scope.site,
      organizationId: scope.org,
      domain: scope.domain,
      market: decision.scope === 'audit:read market:read',
      approvals: decision.measurements ?? null,
      lifetimeDays: decision.lifetimeDays ?? null,
      grantSalt: randomBytes(16).toString('hex'),
      codeHash: digest(code),
      codeExpiresAt: Date.now() + oauthCodeTtlMs,
    })
    if ('error' in result)
      throw new Fault(
        result.error === 'expired'
          ? 'detail_expired'
          : result.error === 'limit_reached'
            ? 'limit_reached'
            : 'not_found',
      )
    const target = new URL(result.redirect_uri)
    target.searchParams.set('code', code)
    if (result.state !== null) target.searchParams.set('state', result.state)
    return OAuthDecisionResult.parse({ redirectTo: target.toString() })
  })
}

export async function tokenEndpoint(
  db: Database,
  origin: string,
  params: Record<string, string | undefined>,
  clientAuth: ClientCredentials,
): Promise<{ ok: true; token: OAuthTokenResponse } | OAuthProtocolFailure> {
  if (clientAuth.malformed)
    return {
      ok: false,
      status: 400,
      error: 'invalid_request',
      error_description: 'Malformed client authentication',
    }
  const grantType = params.grant_type
  // SQL compares it with the address that the person approved.
  const named = params.resource !== undefined
  const requestedResource = named ? requestedAddress(origin, params.resource ?? null) : null
  const foreignResource = named && !requestedResource

  if (grantType === 'authorization_code') {
    const code = params.code
    const redirectUri = params.redirect_uri
    const codeVerifier = params.code_verifier
    const clientId = clientAuth.clientId
    if (!clientId || !OAuthClientId.safeParse(clientId).success)
      return { ok: false, status: 400, error: 'invalid_client', error_description: 'Invalid client_id' }
    if (!redirectUri || typeof redirectUri !== 'string' || redirectUri.length > 512)
      return {
        ok: false,
        status: 400,
        error: 'invalid_request',
        error_description: 'Missing redirect_uri',
      }
    if (!code || !OAuthCode.safeParse(code).success)
      return { ok: false, status: 400, error: 'invalid_grant', error_description: 'Invalid code' }
    if (!codeVerifier || !OAuthCodeVerifier.safeParse(codeVerifier).success)
      return {
        ok: false,
        status: 400,
        error: 'invalid_grant',
        error_description: 'Invalid code_verifier',
      }
    if (foreignResource)
      return {
        ok: false,
        status: 400,
        error: 'invalid_target',
        error_description: 'Invalid resource indicator',
      }

    const accessToken = oauthAccessTokenPrefix + randomBytes(32).toString('hex')
    const refreshToken = oauthRefreshTokenPrefix + randomBytes(32).toString('hex')
    const result = await db.entry((tx) =>
      oauth.exchangeCode(tx, {
        codeHash: digest(code),
        clientId,
        authMethod: clientAuth.authMethod,
        secretHash: clientAuth.secret ? digest(clientAuth.secret) : null,
        redirectUri,
        resource: requestedResource,
        codeVerifier,
        accessHash: digest(accessToken),
        refreshHash: digest(refreshToken),
        accessTtlSeconds: oauthAccessTtlSeconds,
        refreshTtlMs: oauthRefreshTtlMs,
      }),
    )
    if ('error' in result)
      return {
        ok: false,
        status:
          result.error === 'invalid_client' && clientAuth.authMethod === 'client_secret_basic'
            ? 401
            : 400,
        error: result.error,
        error_description: 'Token exchange failed',
      }
    return {
      ok: true,
      token: OAuthTokenResponse.parse({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: result.expires_in,
        refresh_token: refreshToken,
        scope: result.scope,
      }),
    }
  }

  if (grantType === 'refresh_token') {
    const refreshToken = params.refresh_token
    if (clientAuth.clientId !== null && !OAuthClientId.safeParse(clientAuth.clientId).success)
      return { ok: false, status: 400, error: 'invalid_client', error_description: 'Invalid client_id' }
    if (!refreshToken || !OAuthRefreshToken.safeParse(refreshToken).success)
      return {
        ok: false,
        status: 400,
        error: 'invalid_grant',
        error_description: 'Invalid refresh_token',
      }
    if (foreignResource)
      return {
        ok: false,
        status: 400,
        error: 'invalid_target',
        error_description: 'Invalid resource indicator',
      }

    const accessToken = oauthAccessTokenPrefix + randomBytes(32).toString('hex')
    const nextRefreshToken = oauthRefreshTokenPrefix + randomBytes(32).toString('hex')
    const result = await db.entry((tx) =>
      oauth.refreshTokens(tx, {
        refreshHash: digest(refreshToken),
        clientId: clientAuth.clientId,
        authMethod: clientAuth.authMethod,
        secretHash: clientAuth.secret ? digest(clientAuth.secret) : null,
        resource: requestedResource,
        scope: params.scope ?? null,
        newAccessHash: digest(accessToken),
        newRefreshHash: digest(nextRefreshToken),
        accessTtlSeconds: oauthAccessTtlSeconds,
        refreshTtlMs: oauthRefreshTtlMs,
      }),
    )
    if ('error' in result)
      return {
        ok: false,
        status:
          result.error === 'invalid_client' && clientAuth.authMethod === 'client_secret_basic'
            ? 401
            : 400,
        error: result.error,
        error_description: 'Token refresh failed',
      }
    return {
      ok: true,
      token: OAuthTokenResponse.parse({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: result.expires_in,
        refresh_token: nextRefreshToken,
        scope: result.scope,
      }),
    }
  }

  return {
    ok: false,
    status: 400,
    error: 'unsupported_grant_type',
    error_description: 'Unsupported grant_type',
  }
}

export async function revokeToken(
  db: Database,
  params: Record<string, string | undefined>,
  clientAuth: ClientCredentials,
): Promise<{ ok: true } | OAuthProtocolFailure> {
  if (clientAuth.malformed)
    return {
      ok: false,
      status: 400,
      error: 'invalid_request',
      error_description: 'Malformed client authentication',
    }
  const token = params.token
  if (!token || typeof token !== 'string' || token.length > 512)
    return { ok: false, status: 400, error: 'invalid_request', error_description: 'Missing token' }
  if (clientAuth.clientId !== null && !OAuthClientId.safeParse(clientAuth.clientId).success)
    return { ok: false, status: 400, error: 'invalid_client', error_description: 'Invalid client_id' }

  const result = await db.entry((tx) =>
    oauth.revokeToken(tx, {
      tokenHash: digest(token),
      clientId: clientAuth.clientId,
      authMethod: clientAuth.authMethod,
      secretHash: clientAuth.secret ? digest(clientAuth.secret) : null,
    }),
  )
  if ('error' in result)
    return {
      ok: false,
      status:
        result.error === 'invalid_client' && clientAuth.authMethod === 'client_secret_basic' ? 401 : 400,
      error: result.error,
      error_description: 'Token revocation rejected',
    }
  return { ok: true }
}

export async function lookupAccessToken(
  db: Database,
  accessToken: string,
  origin: string,
  customer?: string,
) {
  const parsed = OAuthAccessToken.safeParse(accessToken)
  if (!parsed.success) return undefined
  const resource = mcpAddress(origin, customer)
  const tokenHash = digest(parsed.data)
  const resolved = await db.entry((tx) => oauth.lookupAccessToken(tx, tokenHash, resource))
  if (!resolved) return undefined
  return { ...resolved, tokenHash }
}

export function listConnections(db: Database, actor: Principal, id: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, WorkspaceId.parse(id), OAuthConnections, async (tx, s) => {
    if (!(await settings.preferences(tx, s)).owner) throw new Fault('forbidden')
    return { workspaceId: s.site, connections: await oauth.connections(tx, s) }
  })
}
