import { betterAuth } from 'better-auth'
import { hashPassword } from 'better-auth/crypto'
import { authConnection, StorageError } from '@crawlfoundry/database'
import type { Database, Principal } from '@crawlfoundry/database'
import { digest, Fault, oauth, policy, touchReader } from '@crawlfoundry/core'

export { hashPassword }
export type Credentials = { email: string; password: string }
export type Sessions = {
  login: (body: Credentials, headers: Headers) => Promise<string[]>
  logout: (headers: Headers) => Promise<string[]>
  actor: (headers: Headers) => Promise<Principal>
  close: () => Promise<void>
}

export async function sessions(
  url: string,
  origin: string,
  secret: string,
  epoch: string,
  cookiePrefix: 'cf' | 'cfdev' = 'cf',
): Promise<Sessions> {
  if (secret.length < 32) throw new Error('Missing local authentication secret')
  const { db, duringLogin, close } = await authConnection(url, epoch, policy)
  const auth = betterAuth({
    baseURL: origin,
    secret,
    database: db,
    emailAndPassword: { enabled: true, disableSignUp: true },
    trustedOrigins: [origin],
    telemetry: { enabled: false },
    logger: { disabled: true },
    session: { expiresIn: 7200, disableSessionRefresh: true, cookieCache: { enabled: false } },
    advanced: { cookiePrefix, useSecureCookies: origin.startsWith('https://') },
  })
  return {
    login: (body, headers) =>
      duringLogin(async () => {
        const response = await auth.api.signInEmail({ body, headers, asResponse: true })
        if (!response.ok) throw new Fault('unauthorized')
        if (headers.get('cookie')) {
          const prior = await auth.api.getSession({ headers, query: { disableCookieCache: true } })
          if (prior) await auth.api.signOut({ headers })
        }
        return response.headers.getSetCookie()
      }),
    async logout(headers) {
      const response = await auth.api.signOut({ headers, asResponse: true })
      if (!response.ok) throw new Fault('unauthorized')
      return response.headers.getSetCookie()
    },
    async actor(headers) {
      const session = await auth.api.getSession({ headers, query: { disableCookieCache: true } })
      if (!session) throw new Fault('unauthorized')
      return {
        kind: 'session',
        subject: session.user.id,
        name: session.user.name,
        sessionId: session.session.id,
      }
    },
    close,
  }
}

export function bearer(request: Request, kind: 'api' | 'mcp', origin: string): Principal {
  // Keys issued before the cfk_ prefix stay readable until their own end date.
  const token = /^Bearer ((?:cfk_)?[a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1]
  const client = request.headers.get('x-crawl-client')
  if (!token || !client || client.length > 120) throw new Fault('unauthorized')
  return {
    kind,
    digest: digest(token),
    client,
    resource: origin + (kind === 'mcp' ? '/mcp' : '/api/v1'),
  }
}

export async function resolveMcpActor(
  db: Database,
  request: Request,
  origin: string,
): Promise<Principal> {
  const header = request.headers.get('authorization') ?? ''
  const oauthToken = /^Bearer (cfoa_[a-f0-9]{64})$/.exec(header)?.[1]
  if (oauthToken) {
    const resolved = await oauth.lookupAccessToken(db, oauthToken, origin)
    if (!resolved) throw new Fault('unauthorized')
    return {
      kind: 'mcp',
      digest: `oauth:${resolved.grantId}:${resolved.tokenHash}`,
      client: resolved.client,
      resource: resolved.resource,
    }
  }
  return bearer(request, 'mcp', origin)
}

function guardKey(actor: Exclude<Principal, { kind: 'session' }>) {
  if (!actor.digest.startsWith('oauth:')) return actor.digest
  const grantId = actor.digest.split(':')[1]
  return grantId ? `oauth:${grantId}` : actor.digest
}

// Durable keys need a per-key request budget. Only keys that resolved to a
// live grant are tracked, so unknown tokens cannot crowd out real ones. Last
// use is written at most once a minute per key.
export function readerGuard(
  db: Database,
  { limit = 300, window = 60000, now = Date.now, touch = touchReader } = {},
) {
  const keys = new Map<string, { start: number; count: number; touched: number }>()
  return async (actor: Principal) => {
    if (actor.kind === 'session') return actor
    const key = guardKey(actor)
    const time = now()
    const prior = keys.get(key)
    const entry =
      prior && time - prior.start < window
        ? prior
        : { start: time, count: 0, touched: prior?.touched ?? -Infinity }
    if (entry.count >= limit) throw new Fault('limit_reached')
    if (time - entry.touched >= window) {
      try {
        await touch(db, actor)
      } catch (error) {
        // The route rejects an unknown or mismatched key with its usual status.
        if ((error instanceof Fault || error instanceof StorageError) && error.code === 'unauthorized')
          return actor
        throw error
      }
      entry.touched = time
    }
    entry.count++
    keys.set(key, entry)
    if (keys.size > 10000)
      for (const [entryKey, value] of keys) if (time - value.start >= window) keys.delete(entryKey)
    return actor
  }
}
