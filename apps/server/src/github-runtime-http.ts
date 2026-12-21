import dns from 'node:dns/promises'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { z } from 'zod'
import type { GithubConnection } from '@crawlfoundry/core/github-forge'
import { addresses, Fault } from '@crawlfoundry/core'

const { publicAddress, AllowedOrigin } = outboundPolicy({ BlockList, isIP })
export const HttpsOrigin = AllowedOrigin.refine((value) => value.startsWith('https://'))
export const evidenceHeader = 'x-crawl-foundry-evidence'
export const edgeHeader = 'x-crawl-foundry-deployment'
export const challengeHeader = 'x-crawl-foundry-challenge'

export async function boundedBytes(message: Request | Response, limit: number) {
  const chunks: Uint8Array[] = []
  if (message.body) {
    for await (const chunk of message.body) {
      limit -= chunk.byteLength
      if (limit < 0) throw new Fault('unavailable')
      chunks.push(chunk)
    }
  }
  return Buffer.concat(chunks)
}

export type Exchange = (request: Request, limit: number) => Promise<Response>

// Resolve once per request. Never pass the hostname to another resolver, use a
// redirect, inherit proxy settings, share sockets or disclose upstream errors.
async function pin(hostname: string, signal: AbortSignal) {
  const timeout = Promise.withResolvers<never>()
  const cancel = () => timeout.reject(new Fault('unavailable'))
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const addresses = await Promise.race([
      dns.lookup(hostname, { all: true, order: 'ipv4first' }),
      timeout.promise,
    ])
    const own = new Set(
      Object.values(networkInterfaces()).flatMap((items) => items?.map((v) => v.address) ?? []),
    )
    if (
      !addresses[0] ||
      addresses.length > 32 ||
      addresses.some(({ address }) => !publicAddress(address) || own.has(address))
    )
      throw new Fault('unavailable')
    return addresses[0].address
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export const pinnedHttps: Exchange = async (request, limit) => {
  try {
    const url = new URL(request.url)
    if (
      !HttpsOrigin.safeParse(url.origin).success ||
      url.username ||
      url.password ||
      url.hash ||
      request.redirect !== 'error'
    )
      throw new Fault('unavailable')
    const { signal, method } = request
    signal.throwIfAborted()
    const body = await boundedBytes(request, limit)
    const hostname = await pin(url.hostname, signal)
    signal.throwIfAborted()
    return await new Promise<Response>((resolve, reject) => {
      const fail = () => reject(new Fault('unavailable'))
      const call = https.request(
        {
          agent: false,
          hostname,
          servername: url.hostname,
          rejectUnauthorized: true,
          path: url.pathname + url.search,
          method,
          signal,
          headers: {
            ...Object.fromEntries(request.headers),
            host: url.hostname,
            'accept-encoding': 'identity',
            ...(body.length ? { 'content-length': body.length } : {}),
          },
        },
        (reply) => {
          reply.on('error', fail)
          const status = reply.statusCode ?? 500
          const encoding = reply.headers['content-encoding'] ?? 'identity'
          if (
            status < 200 ||
            status >= 300 ||
            encoding !== 'identity' ||
            reply.headers.refresh !== undefined
          ) {
            fail()
            reply.destroy()
            return
          }
          const chunks: Buffer[] = []
          reply.on('data', (part: Buffer) => {
            limit -= part.length
            if (limit < 0) {
              fail()
              reply.destroy()
            } else chunks.push(part)
          })
          reply.on('end', () => {
            if (!reply.complete || signal.aborted || limit < 0 || !chunks.length) return fail()
            try {
              const headers = new Headers()
              for (const name of ['content-type', edgeHeader, evidenceHeader]) {
                const value = reply.headers[name]
                if (typeof value === 'string') headers.set(name, value)
              }
              resolve(new Response(Buffer.concat(chunks), { status, headers }))
            } catch {
              fail()
            }
          })
        },
      )
      call.on('error', fail)
      call.end(body)
    })
  } catch {
    throw new Fault('unavailable')
  }
}

export function githubTransport(kind: 'api' | 'oauth', send: Exchange = pinnedHttps) {
  return async (request: Request) => {
    try {
      const url = new URL(request.url)
      const { method, headers, signal } = request
      signal.throwIfAborted()
      const oauth = kind === 'oauth'
      const destination = oauth
        ? url.href === 'https://github.com/login/oauth/access_token' && method === 'POST'
        : url.origin === 'https://api.github.com' &&
          ['GET', 'POST', 'PUT'].includes(method) &&
          headers.get('authorization')?.startsWith('Bearer ') &&
          headers.has('x-github-api-version')
      const allowed = ['user-agent', 'accept', 'content-type']
      if (!oauth) allowed.push('authorization', 'x-github-api-version')
      if (
        !destination ||
        url.hash ||
        url.username ||
        url.password ||
        request.redirect !== 'error' ||
        [...headers.keys()].some((key) => !allowed.includes(key)) ||
        headers.get('content-type') !==
          (oauth ? 'application/x-www-form-urlencoded' : 'application/json') ||
        headers.get('accept') !== (oauth ? 'application/json' : 'application/vnd.github+json') ||
        headers.get('user-agent') !== 'Crawl-Foundry'
      )
        throw new Fault('unavailable')
      const reply = await send(request, oauth ? 16_384 : 8_388_608)
      if (
        reply.redirected ||
        !reply.ok ||
        !/^application\/(?:[a-z0-9.+-]+\+)?json(?:;|$)/i.test(reply.headers.get('content-type') ?? '')
      ) {
        await reply.body?.cancel()
        throw new Fault('unavailable')
      }
      return reply
    } catch {
      throw new Fault('unavailable')
    }
  }
}

export const callback = '/api/v1/github/callback'
const credentials = z.object({
  access_token: z
    .string()
    .max(2048)
    .regex(/^ghu_[a-zA-Z0-9_]+$/),
  token_type: z.literal('bearer'),
  scope: z.literal(''),
  error: z.never().optional(),
})
// Keep the authorization code, verifier and secret out of URLs. Never retry
// an ambiguous exchange or forward the token endpoint's response to a client.
export async function exchange(
  config: {
    origin: string
    clientId: string
    clientSecret: string
    transport: (request: Request) => Promise<Response>
  },
  pending: { connection: GithubConnection; verifier: string },
  code: string,
) {
  try {
    const request = new Request('https://github.com/login/oauth/access_token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Crawl-Foundry',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: addresses.appUrl(config.origin, callback),
        code_verifier: pending.verifier,
        repository_id: String(pending.connection.repositoryId),
      }),
    })
    const reply = await config.transport(request)
    if (reply.status !== 200 || reply.redirected || !reply.body) {
      await reply.body?.cancel()
      throw new Fault('unavailable')
    }
    const bytes = await boundedBytes(reply, 16_384)
    return credentials.parse(JSON.parse(bytes.toString('utf8'))).access_token
  } catch {
    throw new Fault('unavailable')
  }
}
