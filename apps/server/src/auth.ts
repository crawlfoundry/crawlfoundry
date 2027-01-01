import { betterAuth } from 'better-auth'
import { hashPassword } from 'better-auth/crypto'
import { twoFactor } from 'better-auth/plugins/two-factor'
import { authConnection, StorageError } from '@crawlfoundry/database'
import type { Database, Principal } from '@crawlfoundry/database'
import { digest, Fault, oauth, policy, touchReader } from '@crawlfoundry/core'
import { factorOptions, factorService, type Factor } from './factor.ts'

export { hashPassword }
export type Credentials = { email: string; password: string }
export type Sessions = {
  login: (body: Credentials, headers: Headers) => Promise<string[]>
  logout: (headers: Headers) => Promise<string[]>
  actor: (headers: Headers) => Promise<Principal>
  // Set-Cookie values from a sliding renewal during this request. Reading them clears them.
  renewed: (headers: Headers) => string[]
  // The second step of signing in and its settings. login answers with a mark
  // instead of a session while it is open (factorAsked).
  factor?: Factor
  close: () => Promise<void>
}

// A session slides to seven days after its last use and is written at most once
// an hour. It ends no later than 30 days after sign-in. session_lifetime.sql
// enforces the same 30 days on every write, so SQL never accepts an older session.
export const sessionIdleSeconds = 7 * 24 * 3600
export const sessionRenewSeconds = 3600
export const sessionMaxSeconds = 30 * 24 * 3600

export async function sessions(
  url: string,
  origin: string,
  secret: string,
  epoch: string,
  cookiePrefix: 'cf' | 'cfdev' = 'cf',
): Promise<Sessions> {
  if (secret.length < 32) throw new Error('Missing local authentication secret')
  const { db, duringLogin, live, open, factorRequired, close } = await authConnection(url, epoch, policy)
  const auth = betterAuth({
    baseURL: origin,
    secret,
    database: db,
    emailAndPassword: { enabled: true, disableSignUp: true },
    trustedOrigins: [origin],
    telemetry: { enabled: false },
    plugins: [twoFactor({ ...factorOptions, issuer: 'Crawl Foundry ' + new URL(origin).hostname })],
    logger: { disabled: true },
    session: {
      expiresIn: sessionIdleSeconds,
      updateAge: sessionRenewSeconds,
      cookieCache: { enabled: false },
    },
    // The answer equals a wrong password. SQL refuses the session once more.
    databaseHooks: {
      session: {
        create: { before: async (session) => ((await open(session.userId)) ? undefined : false) },
      },
    },
    advanced: {
      database: { joins: true },
      cookiePrefix,
      useSecureCookies: origin.startsWith('https://'),
    },
  })
  const pending = new WeakMap<Headers, string[]>()
  const strict = { disableCookieCache: true, disableRefresh: true }
  const factor = factorService({
    // Creates the session, so it waits for the schema like the first step.
    code: (input) => auth.api.verifyTOTP({ ...input, asResponse: true }),
    spare: (input) => auth.api.verifyBackupCode({ ...input, asResponse: true }),
    enable: (input) => auth.api.enableTwoFactor({ ...input, asResponse: true }),
    codes: (input) => auth.api.generateBackupCodes({ ...input, asResponse: true }),
    disable: (input) => auth.api.disableTwoFactor({ ...input, asResponse: true }),
    left: async (userId) => (await auth.api.viewBackupCodes({ body: { userId } })).backupCodes.length,
    required: factorRequired,
    async current(headers) {
      const session = await auth.api.getSession({ headers, query: strict })
      if (!session) throw new Fault('unauthorized')
      return { id: session.user.id, enabled: session.user.twoFactorEnabled === true }
    },
  })
  return {
    login: (body, headers) =>
      duringLogin(async () => {
        const response = await auth.api.signInEmail({ body, headers, asResponse: true })
        if (!response.ok) throw new Fault('unauthorized')
        if (headers.get('cookie')) {
          const prior = await auth.api.getSession({
            headers,
            query: { disableCookieCache: true, disableRefresh: true },
          })
          if (prior) await auth.api.signOut({ headers })
        }
        return response.headers.getSetCookie()
      }),
    async logout(headers) {
      pending.delete(headers)
      const response = await auth.api.signOut({ headers, asResponse: true })
      if (!response.ok) throw new Fault('unauthorized')
      return response.headers.getSetCookie()
    },
    async actor(headers) {
      const query = { disableCookieCache: true, disableRefresh: true }
      const session = await auth.api.getSession({ headers, query })
      if (!session) throw new Fault('unauthorized')
      const now = Date.now()
      const end = session.session.createdAt.getTime() + sessionMaxSeconds * 1000
      if (end <= now) throw new Fault('unauthorized')
      // Renew only when the last write is an hour old and the cap still leaves room to extend.
      const expires = session.session.expiresAt.getTime()
      const renewal = sessionRenewSeconds * 1000
      if (
        expires - sessionIdleSeconds * 1000 + renewal <= now &&
        Math.min(now + sessionIdleSeconds * 1000, end) - expires >= renewal
      ) {
        // Better Auth compares with this server's clock. If it runs behind the database,
        // a session that SQL already treats as ended must not be extended.
        if (!(await live(session.session.id))) throw new Fault('unauthorized')
        const renewed = await auth.api.getSession({
          headers,
          query: { disableCookieCache: true },
          returnHeaders: true,
        })
        if (!renewed.response) throw new Fault('unauthorized')
        const cookies = renewed.headers.getSetCookie()
        if (cookies.length > 0) pending.set(headers, cookies)
      }
      return {
        kind: 'session',
        subject: session.user.id,
        name: session.user.name,
        sessionId: session.session.id,
      }
    },
    renewed(headers) {
      const cookies = pending.get(headers) ?? []
      pending.delete(headers)
      return cookies
    },
    factor: { ...factor, finish: (code, headers) => duringLogin(() => factor.finish(code, headers)) },
    close,
  }
}

// /mcp/<customer> is an address of its own. A token of another address does not fit.
const customer = (request: Request) => oauth.customerOf(new URL(request.url).pathname)
export function bearer(request: Request, kind: 'api' | 'mcp', origin: string): Principal {
  // Keys issued before the cfk_ prefix stay readable until their own end date.
  const token = /^Bearer ((?:cfk_)?[a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1]
  // Only a key of one website is bound to this name. A connection needs no header.
  const client = request.headers.get('x-crawl-client') ?? ''
  if (!token || client.length > 120) throw new Fault('unauthorized')
  return {
    kind,
    digest: digest(token),
    client,
    resource: kind === 'mcp' ? oauth.mcpAddress(origin, customer(request)) : origin + '/api/v1',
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
    const resolved = await oauth.lookupAccessToken(db, oauthToken, origin, customer(request))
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

function guardKey(actor: Extract<Principal, { kind: 'api' | 'mcp' }>) {
  if (!actor.digest.startsWith('oauth:')) return actor.digest
  const grantId = actor.digest.split(':')[1]
  return grantId ? `oauth:${grantId}` : actor.digest
}

// Durable keys need a per-key request budget. Only keys that resolved to a
// live grant are tracked, so unknown tokens cannot crowd out real ones. Last
// use is written at most once a minute per key.
export function readerGuard(
  db: Database,
  { limit = 300, window = 60000, now = Date.now, touch = touchReader, sessions = false } = {},
) {
  const keys = new Map<string, { start: number; count: number; touched: number }>()
  return async (actor: Principal) => {
    if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new Fault('forbidden')
    if (actor.kind === 'session' && !sessions) return actor
    const key = actor.kind === 'session' ? digest(actor.sessionId) : guardKey(actor)
    const time = now()
    const prior = keys.get(key)
    const entry =
      prior && time - prior.start < window
        ? prior
        : { start: time, count: 0, touched: prior?.touched ?? -Infinity }
    if (entry.count >= limit)
      throw new Fault('rate_limited', {
        retryAfter: Math.max(1, Math.ceil((entry.start + window - time) / 1000)),
      })
    if (actor.kind !== 'session' && time - entry.touched >= window) {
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
