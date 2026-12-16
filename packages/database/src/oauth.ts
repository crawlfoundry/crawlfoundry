import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { type Site, WorkspaceId } from '@crawlfoundry/contracts/access'
import { MeasurementFeature, PeriodBinding } from '@crawlfoundry/contracts/settings'
import {
  OAuthClientId,
  OAuthClientName,
  OAuthConnectionInfo,
  type OAuthTokenAuthMethod,
} from '@crawlfoundry/contracts/oauth'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

const sha256Hex = z.string().regex(/^[a-f0-9]{64}$/)

const registerResult = z.strictObject({
  client_id: OAuthClientId,
  client_id_issued_at: z.int().nonnegative(),
})

const beginResult = z.union([
  z.strictObject({ ok: z.literal(true), client_name: OAuthClientName }),
  z.strictObject({ error: z.enum(['invalid_request', 'invalid_client', 'invalid_redirect_uri']) }),
])

const previewResult = z.union([
  z.strictObject({ error: z.enum(['not_found', 'expired']) }),
  z.strictObject({
    clientId: OAuthClientId,
    clientName: OAuthClientName,
    redirectUri: z.string().min(1).max(512),
    resource: z.string().min(1).max(512),
    scope: z.string().min(1).max(256),
    expiresAt: z.int().positive(),
  }),
])

const ownerSiteRow = z.strictObject({
  site: WorkspaceId,
  displayName: z.string().min(1).max(100).nullable(),
})

const siteMeasurementRow = z.strictObject({
  feature: MeasurementFeature,
  binding: z.union([z.literal(true), PeriodBinding]),
})

const decideResult = z.union([
  z.strictObject({ error: z.enum(['not_found', 'expired', 'limit_reached']) }),
  z.strictObject({
    decision: z.literal('deny'),
    redirect_uri: z.string().min(1).max(512),
    state: z.string().nullable(),
  }),
  z.strictObject({
    decision: z.literal('approve'),
    grant_id: z.uuid(),
    redirect_uri: z.string().min(1).max(512),
    state: z.string().nullable(),
  }),
])

const tokenExchangeResult = z.union([
  z.strictObject({
    error: z.enum([
      'invalid_request',
      'invalid_client',
      'invalid_grant',
      'invalid_target',
      'invalid_scope',
    ]),
  }),
  z.strictObject({
    ok: z.literal(true),
    expires_in: z.int().positive(),
    scope: z.string().min(1).max(256),
  }),
])

const revokeResult = z.union([
  z.strictObject({ error: z.enum(['invalid_request', 'invalid_client']) }),
  z.strictObject({ ok: z.literal(true) }),
])

const tokenLookupRow = z.strictObject({
  grantId: z.uuid(),
  client: z.string().regex(/^[A-Za-z0-9._-]{1,80}$/),
  resource: z.string().min(1).max(512),
})

export async function registerClient(
  tx: Tx,
  params: {
    clientId: string
    clientName: string
    secretHash: string | null
    authMethod: OAuthTokenAuthMethod
    redirectUris: string[]
    grantTypes: string[]
    responseTypes: string[]
    scope: string
    metadata: Record<string, unknown>
  },
) {
  const result = await tx.execute(
    sql`SELECT app.oauth_register_client(
      ${params.clientId},
      ${params.clientName},
      ${params.secretHash},
      ${params.authMethod},
      ${JSON.stringify(params.redirectUris)}::jsonb,
      ${JSON.stringify(params.grantTypes)}::jsonb,
      ${JSON.stringify(params.responseTypes)}::jsonb,
      ${params.scope},
      ${JSON.stringify(params.metadata)}::jsonb
    ) AS value`,
  )
  return registerResult.parse(result.rows[0]?.value)
}

export async function beginAuthorize(
  tx: Tx,
  params: {
    requestHash: string
    clientId: string
    redirectUri: string
    resource: string
    scope: string
    state: string | null
    codeChallenge: string
    codeChallengeMethod: 'S256'
    expiresAt: number
  },
) {
  const result = await tx.execute(
    sql`SELECT app.oauth_begin_authorize(
      ${params.requestHash},
      ${params.clientId},
      ${params.redirectUri},
      ${params.resource},
      ${params.scope},
      ${params.state},
      ${params.codeChallenge},
      ${params.codeChallengeMethod},
      ${params.expiresAt}::bigint
    ) AS value`,
  )
  return beginResult.parse(result.rows[0]?.value)
}

export async function previewRequest(tx: Tx, requestHash: string) {
  const hash = sha256Hex.parse(requestHash)
  const result = await tx.execute(sql`SELECT app.oauth_preview_request(${hash}) AS value`)
  const value = result.rows[0]?.value
  if (!value) return undefined
  return previewResult.parse(value)
}

export async function ownerSites(tx: Tx) {
  const result = await tx.execute(
    sql`SELECT site, display_name AS "displayName" FROM app.oauth_owner_sites()`,
  )
  return z.array(ownerSiteRow).parse(result.rows)
}

export async function siteMeasurements(tx: Tx, workspaceId: WorkspaceId) {
  const result = await tx.execute(
    sql`SELECT feature, binding FROM app.oauth_site_measurements(${workspaceId})`,
  )
  return z.array(siteMeasurementRow).parse(result.rows)
}

export async function decideRequest(
  tx: Tx,
  params: {
    requestHash: string
    decision: 'approve' | 'deny'
    workspaceId: WorkspaceId | null
    organizationId: string | null
    domain: z.output<typeof Site.shape.domain> | null
    market: boolean
    approvals: Record<string, unknown> | null
    lifetimeDays: number | null
    grantSalt: string | null
    codeHash: string | null
    codeExpiresAt: number | null
  },
) {
  const result = await tx.execute(
    sql`SELECT app.oauth_decide_request(
      ${sha256Hex.parse(params.requestHash)},
      ${params.decision},
      ${params.workspaceId}::uuid,
      ${params.organizationId}::uuid,
      ${params.domain},
      ${params.market},
      ${params.approvals === null ? null : JSON.stringify(params.approvals)}::jsonb,
      ${params.lifetimeDays}::integer,
      ${params.grantSalt},
      ${params.codeHash},
      ${params.codeExpiresAt}::bigint
    ) AS value`,
  )
  return decideResult.parse(result.rows[0]?.value)
}

export async function exchangeCode(
  tx: Tx,
  params: {
    codeHash: string
    clientId: string
    authMethod: OAuthTokenAuthMethod
    secretHash: string | null
    redirectUri: string
    resource: string | null
    codeVerifier: string
    accessHash: string
    refreshHash: string
    accessTtlSeconds: number
    refreshTtlMs: number
  },
) {
  const result = await tx.execute(
    sql`SELECT app.oauth_exchange_code(
      ${params.codeHash},
      ${params.clientId},
      ${params.authMethod},
      ${params.secretHash},
      ${params.redirectUri},
      ${params.resource},
      ${params.codeVerifier},
      ${params.accessHash},
      ${params.refreshHash},
      ${params.accessTtlSeconds}::integer,
      ${params.refreshTtlMs}::bigint
    ) AS value`,
  )
  return tokenExchangeResult.parse(result.rows[0]?.value)
}

export async function refreshTokens(
  tx: Tx,
  params: {
    refreshHash: string
    clientId: string | null
    authMethod: OAuthTokenAuthMethod
    secretHash: string | null
    resource: string | null
    scope: string | null
    newAccessHash: string
    newRefreshHash: string
    accessTtlSeconds: number
    refreshTtlMs: number
  },
) {
  const result = await tx.execute(
    sql`SELECT app.oauth_refresh(
      ${params.refreshHash},
      ${params.clientId},
      ${params.authMethod},
      ${params.secretHash},
      ${params.resource},
      ${params.scope},
      ${params.newAccessHash},
      ${params.newRefreshHash},
      ${params.accessTtlSeconds}::integer,
      ${params.refreshTtlMs}::bigint
    ) AS value`,
  )
  return tokenExchangeResult.parse(result.rows[0]?.value)
}

export async function revokeToken(
  tx: Tx,
  params: {
    tokenHash: string
    clientId: string | null
    authMethod: OAuthTokenAuthMethod
    secretHash: string | null
  },
) {
  const result = await tx.execute(
    sql`SELECT app.oauth_revoke_token(
      ${params.tokenHash},
      ${params.clientId},
      ${params.authMethod},
      ${params.secretHash}
    ) AS value`,
  )
  return revokeResult.parse(result.rows[0]?.value)
}

export async function lookupAccessToken(tx: Tx, tokenHash: string, resource: string) {
  const hash = sha256Hex.safeParse(tokenHash)
  if (!hash.success) return undefined
  const result = await tx.execute(
    sql`SELECT grant_id AS "grantId", client, resource FROM app.oauth_lookup_token(${hash.data}, ${resource})`,
  )
  const row = result.rows[0]
  if (!row) return undefined
  return tokenLookupRow.parse(row)
}

export async function connections(tx: Tx, s: Scope) {
  const result = await tx.execute(
    sql`SELECT grant_id AS "grantId", client_id AS "clientId", client_name AS "clientName"
      FROM app.oauth_connections(${s.site})`,
  )
  return z.array(OAuthConnectionInfo).parse(result.rows)
}
