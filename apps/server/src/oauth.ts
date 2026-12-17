import { Hono } from 'hono'
import { z } from 'zod'
import {
  AuthorizationServerMetadata,
  OAuthErrorResponse,
  OAuthTokenResponse,
  ProtectedResourceMetadata,
  type OAuthTokenAuthMethod,
} from '@crawlfoundry/contracts/oauth'
import { addresses, oauth } from '@crawlfoundry/core'
import type { Services } from './services.ts'
import { checked, codeFor } from './transport.ts'

function decodeBasicPart(raw: string) {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '))
  } catch {
    return undefined
  }
}

function parseBasicAuth(header: string | undefined) {
  if (!header) return undefined
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header.trim())
  if (!match?.[1] || match[1].length % 4 !== 0) return { malformed: true as const }
  const decoded = Buffer.from(match[1], 'base64').toString('utf8')
  if (Buffer.from(decoded, 'utf8').toString('base64') !== match[1]) return { malformed: true as const }
  const sep = decoded.indexOf(':')
  if (sep < 0) return { malformed: true as const }
  const clientId = decodeBasicPart(decoded.slice(0, sep))
  const secret = decodeBasicPart(decoded.slice(sep + 1))
  if (clientId === undefined || secret === undefined || !clientId || !secret)
    return { malformed: true as const }
  return { malformed: false as const, clientId, secret }
}

function extractClientCredentials(
  header: string | undefined,
  body: Record<string, string | undefined>,
): oauth.ClientCredentials {
  const basic = parseBasicAuth(header)
  if (basic?.malformed) return { clientId: null, authMethod: 'none', secret: null, malformed: true }
  if (basic) {
    if (
      body.client_secret !== undefined ||
      (body.client_id !== undefined && body.client_id !== basic.clientId)
    )
      return { clientId: null, authMethod: 'client_secret_basic', secret: null, malformed: true }
    return { clientId: basic.clientId, authMethod: 'client_secret_basic', secret: basic.secret }
  }
  if (body.client_secret !== undefined) {
    if (!body.client_id)
      return { clientId: null, authMethod: 'client_secret_post', secret: null, malformed: true }
    return {
      clientId: body.client_id,
      authMethod: 'client_secret_post',
      secret: body.client_secret,
    }
  }
  const authMethod: OAuthTokenAuthMethod = 'none'
  return { clientId: body.client_id ?? null, authMethod, secret: null }
}

async function parseTokenBody(request: Request): Promise<Record<string, string | undefined> | null> {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim()
  if (type === 'application/x-www-form-urlencoded') {
    const text = await request.text()
    const search = new URLSearchParams(text)
    const out: Record<string, string | undefined> = {}
    for (const key of new Set(search.keys())) {
      const values = search.getAll(key)
      if (values.length !== 1) return null
      out[key] = values[0]
    }
    return out
  }
  if (type === 'application/json') {
    let raw: unknown
    try {
      raw = JSON.parse(await request.text())
    } catch {
      return null
    }
    const parsed = z.record(z.string(), z.string()).safeParse(raw)
    return parsed.success ? parsed.data : null
  }
  return null
}

function noStore(c: { header: (name: string, value: string) => void }) {
  c.header('Cache-Control', 'no-store')
  c.header('Pragma', 'no-cache')
}

export function oauthEndpoints({ db }: Services, origin: string) {
  return new Hono()
    .get('/.well-known/oauth-protected-resource/mcp', (c) =>
      c.json(checked(ProtectedResourceMetadata, oauth.protectedResourceMetadata(origin)), 200),
    )
    .get('/.well-known/oauth-protected-resource', (c) =>
      c.json(checked(ProtectedResourceMetadata, oauth.protectedResourceMetadata(origin)), 200),
    )
    .get('/.well-known/oauth-authorization-server', (c) =>
      c.json(checked(AuthorizationServerMetadata, oauth.authorizationServerMetadata(origin)), 200),
    )
    .post('/oauth/register', async (c) => {
      noStore(c)
      let body: unknown
      try {
        body = await c.req.json<unknown>()
      } catch {
        return c.json(
          checked(OAuthErrorResponse, {
            error: 'invalid_client_metadata',
            error_description: 'Invalid JSON request body',
          }),
          400,
        )
      }
      const result = await oauth.registerClient(db, body, 'register')
      if (!result.ok) {
        return c.json(
          checked(OAuthErrorResponse, {
            error: result.error,
            error_description: result.error_description,
          }),
          result.status,
        )
      }
      return c.json(result.client, 201)
    })
    .all('/oauth/register', (c) => {
      c.header('Allow', 'POST')
      return c.body(null, 405)
    })
    .get('/oauth/authorize', async (c) => {
      noStore(c)
      const params = new URL(c.req.url).searchParams
      const result = await oauth.beginAuthorize(db, origin, params)
      if (!result.ok) {
        return c.json(
          checked(OAuthErrorResponse, {
            error: result.error,
            error_description: result.error_description,
          }),
          result.status,
        )
      }
      return c.redirect(addresses.appPaths.consent(encodeURIComponent(result.requestToken)), 303)
    })
    .all('/oauth/authorize', (c) => {
      c.header('Allow', 'GET')
      return c.body(null, 405)
    })
    .post('/oauth/token', async (c) => {
      noStore(c)
      const params = await parseTokenBody(c.req.raw)
      if (!params) {
        return c.json(
          checked(OAuthErrorResponse, {
            error: 'invalid_request',
            error_description: 'Invalid token request body',
          }),
          400,
        )
      }
      const creds = extractClientCredentials(c.req.header('Authorization'), params)
      try {
        const result = await oauth.tokenEndpoint(db, origin, params, creds)
        if (!result.ok) {
          if (result.status === 401) c.header('WWW-Authenticate', 'Basic realm="crawl-foundry"')
          return c.json(
            checked(OAuthErrorResponse, {
              error: result.error,
              error_description: result.error_description,
            }),
            result.status,
          )
        }
        return c.json(checked(OAuthTokenResponse, result.token), 200)
      } catch (error) {
        if (codeFor(error) === 'recovery_required') throw error
        return c.json(
          checked(OAuthErrorResponse, {
            error: 'invalid_request',
            error_description: 'Token request failed',
          }),
          400,
        )
      }
    })
    .all('/oauth/token', (c) => {
      c.header('Allow', 'POST')
      return c.body(null, 405)
    })
    .post('/oauth/revoke', async (c) => {
      noStore(c)
      const params = await parseTokenBody(c.req.raw)
      if (!params) {
        return c.json(
          checked(OAuthErrorResponse, {
            error: 'invalid_request',
            error_description: 'Invalid revocation request body',
          }),
          400,
        )
      }
      const creds = extractClientCredentials(c.req.header('Authorization'), params)
      const result = await oauth.revokeToken(db, params, creds)
      if (!result.ok) {
        if (result.status === 401) c.header('WWW-Authenticate', 'Basic realm="crawl-foundry"')
        return c.json(
          checked(OAuthErrorResponse, {
            error: result.error,
            error_description: result.error_description,
          }),
          result.status,
        )
      }
      return c.body(null, 200)
    })
    .all('/oauth/revoke', (c) => {
      c.header('Allow', 'POST')
      return c.body(null, 405)
    })
}
