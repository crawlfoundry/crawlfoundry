import { apiRoot, organicLiveMs, products } from './dataforseo-products.ts'
import { lookup } from 'node:dns/promises'
import type { IncomingMessage } from 'node:http'
import { networkInterfaces } from 'node:os'
import type { RequestOptions } from 'node:https'
import type { GoogleReason } from '@crawlfoundry/contracts/provider-settings'
import type { SourceFailure } from '@crawlfoundry/contracts/sources'
import { ProviderError } from '../fault.ts'
import { isIP, BlockList } from 'node:net'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
const { AllowedOrigin, publicAddress } = outboundPolicy({ isIP, BlockList })

export type ProviderRequest = {
  url: string
  signal?: AbortSignal | undefined
  html?: boolean
  onRedirect?: (target: string) => void
  onSecureConnect?: () => void
  onChunk?: (bytes: Uint8Array) => boolean
  headers?: Record<string, string>
  body?: string
  method?: 'GET' | 'POST' | 'DELETE' | 'PATCH'
}
export type Transport = (request: ProviderRequest) => Promise<string>
export function transportFor(authorize?: () => Promise<boolean>, timeout = 10000) {
  return (send?: Transport, address?: string): Transport => {
    if (!authorize) return send ?? providerHttp(address, timeout)
    if (!send) return providerHttp(address, timeout, true, authorize)
    return async (input) => {
      if (!(await authorize())) throw new ProviderError('access')
      return send(input)
    }
  }
}
export async function result<T>(
  transport: Transport,
  request: ProviderRequest,
  schema: { parse: (v: unknown) => T },
): Promise<T> {
  const raw = await transport(request)
  try {
    return schema.parse(JSON.parse(raw))
  } catch {
    throw new ProviderError('invalid')
  }
}

export class SignInError extends ProviderError {
  readonly reason: GoogleReason
  constructor(reason: GoogleReason) {
    super(
      reason === 'invalid_client' || reason === 'redirect_mismatch'
        ? 'setup'
        : reason === 'unavailable'
          ? 'unavailable'
          : 'access',
    )
    this.reason = reason
  }
}
export function mentionsTester(detail: string) {
  return /test user|tester|testing|developer.approved|not_tester/i.test(detail)
}
export function authorizationError(error: unknown, detail: unknown) {
  // Google answers this for a client that was removed or blocked in its console.
  if (error === 'deleted_client' || error === 'disabled_client') return 'invalid_client' as const
  if (
    error === 'not_tester' ||
    (error === 'access_denied' && typeof detail === 'string' && mentionsTester(detail))
  )
    return 'not_tester' as const
  if (
    error === 'invalid_grant' &&
    typeof detail === 'string' &&
    /(?:another|different|other) client/i.test(detail)
  )
    return 'unauthorized_client' as const
  return (
    [
      'invalid_client',
      'unauthorized_client',
      'invalid_grant',
      'redirect_uri_mismatch',
      'access_denied',
      'invalid_scope',
    ] as const
  ).find((code) => code === error)
}

function oauthCode(raw?: string) {
  try {
    const { error, error_description: detail } = JSON.parse(raw ?? '') as {
      error?: unknown
      error_description?: unknown
    }
    return authorizationError(error, detail)
  } catch {
    return undefined
  }
}

export class ProviderResponse extends ProviderError {
  readonly oauth: ReturnType<typeof oauthCode>
  readonly status: number
  // Only known kinds. undefined also means that the answer could not be read.
  readonly kind: 'invalid_request_error' | 'card_error' | 'idempotency_error' | undefined
  readonly diagnostic: ReturnType<typeof diagnostic>
  // The sign-in service does not know this installation. No person can mend that by signing in.
  readonly clientRefused: boolean
  constructor(status: number, reply?: string) {
    super(
      status === 403
        ? refusal(reply)
        : status === 401
          ? 'access'
          : status === 429
            ? 'quota'
            : status >= 500
              ? 'unavailable'
              : numbered(reply),
    )
    this.status = status
    this.kind = kindOf(reply)
    this.diagnostic = diagnostic(reply)
    this.oauth = oauthCode(reply)
    this.clientRefused = this.oauth === 'invalid_client' || this.oauth === 'unauthorized_client'
  }
}

// Google answers 403 for a used-up quota and for an API the operator has not
// switched on. Neither means that a person lost access.
function refusal(raw?: string): SourceFailure {
  if (!raw) return 'access'
  try {
    type Reason = { reason?: string }
    const { error } = JSON.parse(raw) as {
      error?: { status?: string; errors?: Reason[]; details?: Reason[] }
    }
    const reasons = [...(error?.errors ?? []), ...(error?.details ?? [])].map((row) => row.reason)
    if (reasons.some((v) => v === 'accessNotConfigured' || v === 'SERVICE_DISABLED')) return 'setup'
    if (
      error?.status === 'RESOURCE_EXHAUSTED' ||
      reasons.some((v) => /^(?:rate|userRate|dailyLimit|quota)(?:Limit)?Exceeded$/.test(v ?? ''))
    )
      return 'quota'
  } catch {
    /* An unreadable refusal stays a refusal. */
  }
  return 'access'
}

// Bing answers every refusal with 400 and a number (ApiErrorCode of its Webmaster API).
function numbered(raw?: string): SourceFailure {
  const code = /^\s*\{\s*"ErrorCode"\s*:\s*(\d{1,3})\b/.exec(raw ?? '')?.[1]
  if (code === '4' || code === '5') return 'quota'
  return code && ['3', '6', '10', '13', '14'].includes(code) ? 'access' : 'invalid'
}

// A remote error may echo a credential, customer input or an entire URL.
// Only known machine codes and parameter names may reach a receipt.
const codes = new Set([
  'credit_balance_exhausted',
  'insufficient_credits',
  'insufficient_balance',
  'authentication_error',
  'billing_error',
  'enforced_spend_limit_reached',
  'API_KEY_INVALID',
  'organization_spend_limit_exceeded',
  'project_spend_limit_exceeded',
  'api_key_spend_limit_exceeded',
  'organization_usage_limit_exceeded',
  'slow_down',
  'rate_limit_error',
  'insufficient_quota',
  'rate_limit_exceeded',
  'billing_hard_limit_reached',
  'model_not_found',
  'invalid_api_key',
  'invalid_request_error',
  'context_length_exceeded',
  'unsupported_parameter',
  'unsupported_value',
  'invalid_value',
  'invalid_type',
  'unknown_parameter',
  'missing_required_parameter',
  'permission_denied',
  'invalid_model',
])
const parameters = new Set([
  'model',
  'input',
  'include',
  'instructions',
  'store',
  'service_tier',
  'max_tool_calls',
  'max_output_tokens',
  'tools',
  'tools[0].type',
  'tool_choice',
  'prompt_cache_options',
])
function kindOf(raw?: string): ProviderResponse['kind'] {
  try {
    const { error } = JSON.parse(raw ?? '') as { error?: { type?: string } }
    return (['invalid_request_error', 'card_error', 'idempotency_error'] as const).find(
      (kind) => kind === error?.type,
    )
  } catch {
    return undefined
  }
}
function diagnostic(raw?: string): { errorCode?: string; invalidParameter?: string } {
  if (!raw) return {}
  try {
    const { error } = JSON.parse(raw) as {
      error?: { code?: string; type?: string; param?: string; details?: unknown; message?: unknown }
    }
    const details = error?.details
    if (
      Array.isArray(details) &&
      details.some(
        (d: unknown) =>
          typeof d === 'object' && d !== null && 'reason' in d && d.reason === 'API_KEY_INVALID',
      )
    )
      return { errorCode: 'API_KEY_INVALID' }
    if (
      typeof error?.message === 'string' &&
      ((error.type === 'invalid_request_error' &&
        error.message.startsWith('Your credit balance is too low to access the Anthropic API')) ||
        // Gemini answers a used-up prepaid balance and a rate limit with the same code.
        error.message.startsWith('Your prepayment credits are depleted'))
    )
      return { errorCode: 'credit_balance_exhausted' }
    // Anthropic names a spend limit only in the details, others put the HTTP status into code.
    const detail =
      typeof details === 'object' && details && 'error_code' in details ? details.error_code : undefined
    const code = [detail, error?.code, error?.type].find((c) => typeof c === 'string')
    return {
      ...(code && codes.has(code) && { errorCode: code }),
      ...(error?.param && parameters.has(error.param) && { invalidParameter: error.param }),
    }
  } catch {
    return {}
  }
}

function collect(response: IncomingMessage, limit: number, done: (value?: string) => void) {
  const chunks: Buffer[] = []
  let received = 0
  response.on('data', (part: Buffer) => {
    received += part.length
    if (received > limit) {
      done()
      response.destroy()
      return
    }
    chunks.push(part)
  })
  response.on('end', () => done(Buffer.concat(chunks).toString('utf8')))
}

function rejectStatus(response: IncomingMessage, status: number, fail: (error: Error) => void) {
  if (
    status >= 400 &&
    status < 500 &&
    response.headers['content-type']?.split(';')[0]?.trim().toLowerCase() === 'application/json'
  ) {
    collect(response, 4096, (raw) => fail(new ProviderResponse(status, raw)))
    return
  }
  fail(new ProviderResponse(status))
  response.destroy()
}

// The operator-supplied service has a dedicated transport. Credentials for
// another server can only travel to a public HTTPS address pinned for this call.
async function beforeTimeout<T>(pending: Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted()
  const expired = Promise.withResolvers<never>()
  const cancel = () => expired.reject(new ProviderError('unavailable'))
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await Promise.race([pending, expired.promise])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
function streamResponse(
  response: IncomingMessage,
  maximumBytes: number,
  consume: (bytes: Uint8Array) => boolean,
  ok: (raw: string) => void,
  fail: (error: Error) => void,
) {
  const type = response.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
  if (response.statusCode !== 200 || type !== 'text/event-stream') {
    fail(new ProviderError('invalid'))
    response.destroy()
    return
  }
  response.on('data', (part: Buffer) => {
    try {
      maximumBytes -= part.byteLength
      if (maximumBytes < 0) throw new ProviderError('invalid')
      if (!consume(part)) return
      ok('')
    } catch {
      fail(new ProviderError('invalid'))
    }
    response.destroy()
  })
  response.on('end', () => ok(''))
}

// Only the operator's chat endpoint may use a literal LAN address. No DNS.
export function localChatOrigin(host: string, port: number) {
  const lan = new BlockList()
  lan.addSubnet('10.0.0.0', 8)
  lan.addSubnet('172.16.0.0', 12)
  lan.addSubnet('192.168.0.0', 16)
  if (
    isIP(host) !== 4 ||
    (host !== '127.0.0.1' && !lan.check(host)) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535
  )
    throw new ProviderError('setup')
  return `http://${host}:${port}`
}

export function providerHttp(
  internal?: string,
  timeout = 10000,
  bounded = true,
  authorize?: () => Promise<boolean>,
  maximumBytes = 4 * 1024 * 1024,
): Transport {
  const local = internal ? new URL(internal) : null
  if (
    local &&
    (local.origin !== internal ||
      (!['127.0.0.1', 'umami'].includes(local.hostname) && internal !== 'http://connect-umami:3000') ||
      local.protocol !== 'http:')
  )
    throw new ProviderError('setup')
  return httpTransport(local, timeout, bounded, authorize, maximumBytes)
}

export function chatHttp(
  local: { host: string; port: number } | undefined,
  authorize: () => Promise<boolean>,
) {
  const origin = local ? new URL(localChatOrigin(local.host, local.port)) : null
  return httpTransport(origin, 60_000, true, authorize, 2 * 1024 * 1024)
}

function httpTransport(
  local: URL | null,
  timeout: number,
  bounded: boolean,
  authorize: (() => Promise<boolean>) | undefined,
  maximumBytes: number,
): Transport {
  const own = new Set(
    Object.values(networkInterfaces()).flatMap((items) => items?.map((v) => v.address) ?? []),
  )
  const deadline = bounded ? AbortSignal.timeout(60000) : null
  const resolved = new Map<string, Promise<string>>()
  async function resolve(host: string) {
    const rows = await lookup(host, { all: true, order: 'ipv4first' })
    if (
      !rows[0] ||
      rows.length > 32 ||
      rows.some((item) => !publicAddress(item.address) || own.has(item.address))
    )
      throw new ProviderError('setup')
    return rows[0].address
  }
  return async ({
    url,
    headers,
    body,
    method,
    html,
    onRedirect,
    onSecureConnect,
    onChunk,
    signal: stop,
  }) => {
    const address = new URL(url)
    const limits = [AbortSignal.timeout(timeout)]
    const organic =
      timeout === organicLiveMs && method === 'POST' && url === apiRoot + products.liveSerp.path
    if (deadline && !organic) limits.push(deadline)
    if (stop) limits.push(stop)
    const signal = AbortSignal.any(limits)
    signal.throwIfAborted()
    if (address.username || address.password || address.hash) throw new ProviderError('setup')
    const options: RequestOptions = {
      agent: false,
      signal,
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      path: address.pathname + address.search,
      headers: {
        accept: 'application/json',
        'accept-encoding': 'identity',
        ...headers,
        host: address.host,
      },
      port: address.port || (local ? 80 : 443),
    }
    if (local) {
      if (address.origin !== local.origin) throw new ProviderError('setup')
      options.hostname = address.hostname
    } else {
      if (address.protocol !== 'https:' || !AllowedOrigin.safeParse(address.origin).success)
        throw new ProviderError('setup')
      const pending = resolved.get(address.hostname) ?? resolve(address.hostname)
      resolved.set(address.hostname, pending)
      options.hostname = await beforeTimeout(pending, signal)
      options.servername = address.hostname
      options.rejectUnauthorized = true
    }
    if (authorize && !(await beforeTimeout(authorize(), signal))) throw new ProviderError('access')
    signal.throwIfAborted()
    return new Promise((ok, fail) => {
      // A static import would load the network stack into every command of the installer.
      const { request } = process.getBuiltinModule(local ? 'node:http' : 'node:https')
      const req = request(options, (response) => {
        response.on('error', () => fail(new ProviderError('unavailable')))
        const status = response.statusCode ?? 500
        if (onRedirect && [301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          onRedirect(response.headers.location)
          response.destroy()
          ok('')
          return
        }
        // SE Ranking refuses a website that is too large with 244 and charges nothing.
        if (status < 200 || status >= 300 || status === 244) {
          return rejectStatus(response, status, fail)
        }
        if (onChunk) return streamResponse(response, maximumBytes, onChunk, ok, fail)
        if (
          html &&
          (status !== 200 ||
            response.headers['content-type']?.split(';')[0]?.toLowerCase().trim() !== 'text/html')
        ) {
          fail(new ProviderError('invalid'))
          response.destroy()
          return
        }
        collect(response, maximumBytes, (raw) =>
          raw === undefined ? fail(new ProviderError('invalid')) : ok(raw),
        )
      })
      if (!local && onSecureConnect)
        req.once('socket', (socket) => socket.once('secureConnect', onSecureConnect))
      req.on('error', () => fail(new ProviderError('unavailable')))
      req.end(body)
    })
  }
}

export function asJson(value: unknown) {
  return { body: JSON.stringify(value), headers: { 'content-type': 'application/json' } }
}
