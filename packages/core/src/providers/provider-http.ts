import { lookup } from 'node:dns/promises'
import { request as secure } from 'node:https'
import { request as plain } from 'node:http'
import { networkInterfaces } from 'node:os'
import type { RequestOptions } from 'node:https'
import { ProviderError } from '../fault.ts'
import { isIP, BlockList } from 'node:net'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
const { AllowedOrigin, publicAddress } = outboundPolicy({ isIP, BlockList })

export type ProviderRequest = {
  url: string
  html?: boolean
  headers?: Record<string, string>
  body?: string
  method?: 'GET' | 'POST' | 'DELETE'
}
export type Transport = (request: ProviderRequest) => Promise<string>
export function transportFor(authorize?: () => Promise<boolean>) {
  return (send?: Transport, address?: string): Transport => {
    if (!authorize) return send ?? providerHttp(address)
    if (!send) return providerHttp(address, 10000, true, authorize)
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

export class ProviderResponse extends ProviderError {
  readonly status: number
  constructor(status: number) {
    super(
      status === 401 || status === 403
        ? 'access'
        : status === 429
          ? 'quota'
          : status >= 500
            ? 'unavailable'
            : 'invalid',
    )
    this.status = status
  }
}

const limit = 4 * 1024 * 1024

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
export function providerHttp(
  internal?: string,
  timeout = 10000,
  bounded = true,
  authorize?: () => Promise<boolean>,
): Transport {
  const own = new Set(
    Object.values(networkInterfaces()).flatMap((items) => items?.map((v) => v.address) ?? []),
  )
  const local = internal ? new URL(internal) : null
  if (
    local &&
    (local.origin !== internal ||
      !['127.0.0.1', 'umami'].includes(local.hostname) ||
      local.protocol !== 'http:')
  )
    throw new ProviderError('setup')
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
  return async ({ url, headers, body, method, html }) => {
    const address = new URL(url)
    const signal = !deadline
      ? AbortSignal.timeout(timeout)
      : AbortSignal.any([deadline, AbortSignal.timeout(timeout)])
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
      const send = local ? plain : secure
      const req = send(options, (response) => {
        response.on('error', () => fail(new ProviderError('unavailable')))
        const status = response.statusCode ?? 500
        if (status < 200 || status >= 300) {
          fail(new ProviderResponse(status))
          response.destroy()
          return
        }
        if (
          html &&
          (status !== 200 ||
            response.headers['content-type']?.split(';')[0]?.toLowerCase().trim() !== 'text/html')
        ) {
          fail(new ProviderError('invalid'))
          response.destroy()
          return
        }
        const chunks: Buffer[] = []
        let received = 0
        response.on('data', (part: Buffer) => {
          received += part.length
          if (received > limit) {
            fail(new ProviderError('invalid'))
            response.destroy()
            return
          }
          chunks.push(part)
        })
        response.on('end', () => ok(Buffer.concat(chunks).toString('utf8')))
      })
      req.on('error', () => fail(new ProviderError('unavailable')))
      req.end(body)
    })
  }
}

export function asJson(value: unknown) {
  return { body: JSON.stringify(value), headers: { 'content-type': 'application/json' } }
}
