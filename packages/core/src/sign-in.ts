import { createHmac, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import {
  BingSettings,
  GoogleSettings,
  SignInSetup,
  type GoogleReason,
  type ProviderSetting,
  type SignInProvider,
} from '@crawlfoundry/contracts/provider-settings'
import type { SetupStep } from '@crawlfoundry/contracts/setup'
import {
  providerSettings as store,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import type { ProviderHub } from './provider-settings.ts'
import { Fault, ProviderError } from './fault.ts'
import { openSealed } from './sources.ts'
import { bingToken } from './providers/bing-webmaster.ts'
import { googleToken, refreshValue, scopes } from './providers/google-auth.ts'
import {
  ProviderResponse,
  SignInError,
  authorizationError,
  providerHttp,
  type Transport,
} from './providers/provider-http.ts'

export type ClientBinding = { grantId?: string; version?: number }
type Client = ClientBinding & { clientId: string; clientSecret: string; testing?: boolean }

export function accountContext(org: string, account: string, provider: string, client: string) {
  return Buffer.from(
    JSON.stringify(
      provider === 'bing' ? ['bing', org, account, client] : ['google', org, account, provider, client],
    ),
  )
}

// The client ID authenticates the seal but is not part of the plaintext.
function identifyClient(key: Buffer, candidates: Set<string>) {
  return ({ org, account, provider, sealed }: store.LegacyAccount) => {
    for (const id of candidates) {
      try {
        const value = openSealed(key, sealed, accountContext(org, account, provider, id))
        if (typeof value === 'string' || (provider !== 'bing' && refreshValue(value))) return id
      } catch {
        // Try the next known ID.
      }
    }
    return null
  }
}

export async function checkClient(
  kind: SignInProvider,
  callback: string,
  clientId: string,
  secret: string,
  send: Transport = providerHttp(),
): Promise<'invalid_client' | 'check_unavailable' | 'check_inconclusive' | null> {
  try {
    await send({
      url: kind === 'google' ? googleToken : bingToken,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: 'invalid-authorization-code',
        redirect_uri: callback,
        client_id: clientId,
        client_secret: secret,
      }).toString(),
    })
  } catch (error) {
    if (!(error instanceof ProviderResponse) || error.status >= 500 || [408, 429].includes(error.status))
      return 'check_unavailable'
    if (error.clientRefused) return 'invalid_client'
    if (error.status === 400 && error.oauth === 'invalid_grant') return null
  }
  return 'check_inconclusive'
}

export function callbackFor(kind: SignInProvider, origin: string, local?: { callback: string }) {
  const url = new URL(origin)
  if (kind === 'google' && url.hostname === '127.0.0.1' && local) {
    const target = URL.parse(local.callback)
    if (
      !target ||
      target.username ||
      target.password ||
      target.search ||
      target.hash ||
      target.hostname !== 'localhost'
    )
      throw new Fault('invalid_request')
    return local.callback
  }
  return new URL(kind === 'google' ? '/api/v1/google/callback' : '/api/v1/bing/callback', url.origin)
    .href
}

export function validCallback(value: string) {
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.search || url.hash || url.href !== value) return false
  const host = url.hostname
  const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
  return local
    ? ['http:', 'https:'].includes(url.protocol)
    : url.protocol === 'https:' && host.includes('.') && !isIP(host)
}

// File credentials have no database version. Include the callback and secret
// in a keyed stamp, which never leaves the server.
export function revisionFor(
  key: Buffer,
  kind: SignInProvider,
  callback: string,
  client?: Client,
): store.SignInRevision {
  const grantId = client?.grantId ?? null
  const version = client?.version ?? null
  const stamp = createHmac('sha256', key)
    .update(
      JSON.stringify([
        'oauth-setup',
        kind,
        callback,
        grantId,
        version,
        client?.clientId,
        client?.clientSecret,
        client?.testing,
      ]),
    )
    .digest('hex')
  return { kind, grantId, version, stamp }
}

// Preserve the single-use state digest while binding an in-flight sign-in to its exact revision.
export function signInState(revision: store.SignInRevision, state?: string) {
  const nonce = state ? Buffer.from(state, 'base64url').subarray(0, 16) : randomBytes(16)
  const tag = createHmac('sha256', revision.stamp).update(nonce).digest().subarray(0, 16)
  return Buffer.concat([nonce, tag]).toString('base64url')
}

export async function exchangeResult(
  tx: Tx,
  revision: store.SignInRevision,
  request: string,
  reason: GoogleReason | null,
  // 'answer' marks what only the browser carried here. It counts for the operator alone.
  part: 'login' | 'answer' = 'login',
) {
  // A directly injected Bing client has no installation setting to prove.
  if (revision.kind === 'bing' && !revision.grantId) return
  if (!(await store.observeSignIn(tx, revision, part, reason, request))) throw new Fault('forbidden')
}

function reasonFor(code: ReturnType<typeof authorizationError>, testing: boolean): GoogleReason {
  if (code === 'redirect_uri_mismatch') return 'redirect_mismatch'
  if (code === 'invalid_client' || code === 'unauthorized_client') return 'invalid_client'
  if (code === 'invalid_grant') return 'grant_expired'
  if (code === 'invalid_scope') return 'missing_scope'
  if (testing && code === 'not_tester') return 'not_tester'
  return code === 'access_denied' ? 'cancelled' : 'unavailable'
}

export function signInFailure(error: unknown, testing = false): GoogleReason {
  if (error instanceof SignInError) return error.reason
  return error instanceof ProviderResponse ? reasonFor(error.oauth, testing) : 'unavailable'
}

export function denied(code: string | null, detail: string | null, testing: boolean): GoogleReason {
  return code ? reasonFor(authorizationError(code, detail), testing) : 'cancelled'
}

export async function reportGrant(
  db: Database,
  revision: store.SignInRevision,
  error: unknown,
): Promise<never> {
  const reason =
    error instanceof ProviderResponse && error.oauth === 'unauthorized_client'
      ? 'client_changed'
      : signInFailure(error)
  const refused = reason === 'client_changed' || reason === 'invalid_client'
  if (refused)
    await db.entry((tx) => store.observeSignIn(tx, revision, 'grant', reason)).catch(() => false)
  // The expired access of one person says nothing about the client of the installation.
  if (refused || reason === 'grant_expired') throw new SignInError(reason)
  if (error instanceof ProviderError || error instanceof Fault) throw error
  throw new SignInError('unavailable')
}

const services = {
  search_console: 'searchconsole.googleapis.com',
  analytics_admin: 'analyticsadmin.googleapis.com',
  analytics_data: 'analyticsdata.googleapis.com',
} as const
const library = 'https://console.cloud.google.com/apis/library/'

// Observe only actual Google reads. Never send a probe on the operator's behalf.
export function observeGoogle(db: Database) {
  const recorded = new Map<string, { key: string; until: number }>()
  return (revision: store.SignInRevision, send: Transport): Transport =>
    async (request) => {
      const host = new URL(request.url).hostname
      const part =
        host === services.analytics_admin
          ? 'analytics_admin'
          : host === services.analytics_data
            ? 'analytics_data'
            : host === services.search_console || host === 'www.googleapis.com'
              ? 'search_console'
              : null
      if (!part) return send(request)
      async function remember(reason: GoogleReason | null) {
        if (!part) return
        const key = revision.stamp + String(reason)
        const last = recorded.get(part)
        if (last?.key === key && last.until > Date.now()) return
        if (await db.entry((tx) => store.observeSignIn(tx, revision, part, reason)).catch(() => false))
          recorded.set(part, { key, until: Date.now() + 60_000 })
      }
      try {
        const result = await send(request)
        await remember(null)
        return result
      } catch (error) {
        if (error instanceof ProviderResponse && error.issue === 'setup')
          await remember(`${part}_disabled`)
        throw error
      }
    }
}

const copy = (id: string, value: string) => ({ id, value })
function step(
  id: string,
  done: boolean,
  reason: GoogleReason | null,
  checkedAt: number | null,
  ...values: SetupStep['copy']
): SetupStep {
  return { id, state: reason ? 'failed' : done ? 'done' : 'open', reason, checkedAt, copy: values }
}

export function signInRequest(
  key: Buffer,
  hub: ProviderHub,
  kind: SignInProvider,
  item?: ProviderSetting,
  proposed?: string | null,
) {
  const callback = hub.callback(kind)
  const current = hub.profile()[kind]
  const file = kind === 'google' ? hub.fileClient() : undefined
  const previous =
    current?.clientId ?? (typeof item?.settings.clientId === 'string' ? item.settings.clientId : null)
  const target = proposed === undefined ? previous : (proposed ?? file ?? null)
  const revision = revisionFor(key, kind, callback, current)
  return { kind, stamp: revision.stamp, target, previous, file, callback, proposed, current, item }
}

export async function signInSetups(
  db: Database,
  actor: Principal,
  key: Buffer,
  hub: ProviderHub,
  requests: ReturnType<typeof signInRequest>[],
) {
  for (const { kind, target, previous, file, proposed } of requests) {
    if (proposed === undefined) continue
    const ids = new Set([target, previous, file].filter((id): id is string => !!id))
    await store.bindLegacy(db, actor, kind, identifyClient(key, ids))
  }
  const status = await store.signInStatuses(
    db,
    actor,
    requests.map(({ kind, stamp, target }) => ({ kind, stamp, target })),
  )
  return requests.map((request) => {
    const row = status.find((s) => s.kind === request.kind)
    if (!row) throw new Error('Missing sign-in status')
    return signInSetup(hub, request, row)
  })
}

function signInSetup(
  hub: ProviderHub,
  { kind, target, file, callback, proposed, current, item }: ReturnType<typeof signInRequest>,
  { checks, impact }: Status,
) {
  const client = proposed === undefined ? checks.client : undefined
  const now = Date.now()
  const configured = item ? 'stored' : file ? 'file' : 'none'
  const schema = kind === 'google' ? GoogleSettings : BingSettings
  const valid = target === null || schema.shape.clientId.safeParse(target).success
  const details =
    kind === 'google'
      ? [
          copy('gsc', scopes.gsc),
          copy('ga4', scopes.ga4),
          copy('clients', 'https://console.cloud.google.com/auth/clients'),
        ]
      : [copy('bing', 'webmaster.read'), copy('clients', 'https://www.bing.com/webmasters')]
  const steps: SetupStep[] = [
    step(
      'callback',
      true,
      validCallback(callback) ? null : 'redirect_mismatch',
      null,
      copy('callback', callback),
      ...details,
    ),
    step(
      'client',
      target !== null,
      client?.reason ??
        (!valid || (!current && item && proposed === undefined) ? 'invalid_client' : null),
      client?.checkedAt ?? (proposed === undefined ? item?.updatedAt : null) ?? null,
      copy('source', configured),
    ),
  ]
  if (kind === 'google' && !hub.googleEnabled)
    steps.push(step('external', false, 'external_disabled', null))
  appendChecks(
    steps,
    kind,
    proposed === undefined ? checks : {},
    proposed === undefined ? impact : undefined,
    now,
  )
  return { setup: SignInSetup.parse({ provider: kind, steps }), impact }
}

type Status = Awaited<ReturnType<typeof store.signInStatuses>>[number]
function appendChecks(
  steps: SetupStep[],
  kind: SignInProvider,
  checks: Status['checks'],
  impact: Status['impact'] | undefined,
  now: number,
) {
  const login = checks.login
  const attempt = checks.attempt
  steps.push(
    step(
      'login',
      !!login,
      login ? null : (attempt?.reason ?? null),
      login?.checkedAt ?? attempt?.checkedAt ?? null,
    ),
  )
  if (attempt) {
    const late = kind === 'google' && now - attempt.checkedAt >= 60_000
    steps.push(step('attempt', false, attempt.reason ?? (late ? 'no_return' : null), attempt.checkedAt))
  }
  if (impact && (checks.grant || impact.accounts)) {
    steps.push(
      step(
        'grant',
        false,
        impact.accounts ? 'client_changed' : (checks.grant?.reason ?? null),
        checks.grant?.checkedAt ?? null,
        copy('accounts', String(impact.accounts)),
        copy('connections', String(impact.connections)),
      ),
    )
  }
  if (kind === 'google') {
    for (const [id, service] of Object.entries(services)) {
      const check = checks[id]
      steps.push(
        step(
          id,
          !!check,
          check?.reason ?? null,
          check?.checkedAt ?? null,
          copy('library', library + service),
        ),
      )
    }
  }
}
