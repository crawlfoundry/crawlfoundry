import dns from 'node:dns/promises'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { z } from 'zod'
import { refusal, Refused, type GithubConnection } from '@crawlfoundry/core/github-forge'
import { addresses, Fault } from '@crawlfoundry/core'

const { publicAddress, AllowedOrigin } = outboundPolicy({ BlockList, isIP })
export const HttpsOrigin = AllowedOrigin.refine((value) => value.startsWith('https://'))
// The address of this installation. It only names where GitHub sends the browser
// back to and is never fetched, so the rules for remote pages do not apply. The
// installer accepts the same addresses (address in deploy/config.ts).
export const OwnOrigin = z
  .string()
  .max(280)
  .refine((raw) => {
    const url = URL.parse(raw)
    return (
      !!url &&
      url.origin === raw &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))
    )
  })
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

// The host asks for a sign-in before it shows a page. Vercel sends browsers to
// its own login or, with a password, answers 401. A refusal like any other for
// everybody who does not ask for the difference.
export class SignIn extends Refused {}
export class Moved extends Fault {}
export function asksForSignIn(status: number, location: string | null | undefined) {
  if (status === 401) return true
  const target = status >= 300 && status < 400 && location ? URL.parse(location) : null
  return target?.origin === 'https://vercel.com' && target.pathname === '/sso-api'
}
function noPage(status: number, location: string | undefined) {
  if (asksForSignIn(status, location)) return new SignIn(status)
  return status >= 300 && status < 400 ? new Moved('unavailable') : refusal(status)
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
            reject(noPage(status, reply.headers.location))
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
            if (!reply.complete || signal.aborted || limit < 0) return fail()
            // The only answer without a body: something was removed.
            if (status === 204 && method === 'DELETE') return resolve(new Response(null, { status }))
            if (!chunks.length) return fail()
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
  } catch (error) {
    throw error instanceof Refused || error instanceof Moved ? error : new Fault('unavailable')
  }
}

// setup: the two public calls that turn a confirmed manifest into an app.
export function githubTransport(kind: 'api' | 'oauth' | 'setup', send: Exchange = pinnedHttps) {
  return async (request: Request) => {
    try {
      const url = new URL(request.url)
      const { method, headers, signal } = request
      signal.throwIfAborted()
      const oauth = kind === 'oauth'
      const setup = kind === 'setup'
      const destination = oauth
        ? url.href === 'https://github.com/login/oauth/access_token' && method === 'POST'
        : setup
          ? (method === 'POST' &&
              /^https:\/\/api\.github\.com\/app-manifests\/[a-zA-Z0-9_-]{1,512}\/conversions$/.test(
                url.href,
              )) ||
            (method === 'GET' &&
              /^https:\/\/api\.github\.com\/users\/[a-z0-9-]{1,100}%5Bbot%5D$/.test(url.href))
          : url.origin === 'https://api.github.com' &&
            (['GET', 'POST', 'PUT'].includes(method) ||
              // Ends one installation of this app and nothing else.
              (method === 'DELETE' &&
                /^https:\/\/api\.github\.com\/app\/installations\/[1-9]\d{0,15}$/.test(url.href))) &&
            headers.get('authorization')?.startsWith('Bearer ') &&
            headers.has('x-github-api-version')
      const allowed = ['user-agent', 'accept', 'content-type']
      if (!oauth) allowed.push('x-github-api-version')
      if (kind === 'api') allowed.push('authorization')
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
      if (method === 'DELETE' && reply.status === 204) return reply
      if (
        reply.redirected ||
        !reply.ok ||
        !/^application\/(?:[a-z0-9.+-]+\+)?json(?:;|$)/i.test(reply.headers.get('content-type') ?? '')
      ) {
        await reply.body?.cancel()
        throw refusal(reply.status)
      }
      return reply
    } catch (error) {
      throw error instanceof Refused ? error : new Fault('unavailable')
    }
  }
}

export const callback = '/api/v1/github/callback'
const issuer = 'https://github.com/login/oauth'
// GitHub names itself in every return from a sign-in (RFC 9207) and may add more, which
// a client ignores (RFC 6749). A doubled value or another sender is refused.
export function authorizationCode(args: URLSearchParams) {
  const code = args.get('code') ?? ''
  if (
    ['state', 'code', 'iss'].some((name) => args.getAll(name).length > 1) ||
    (args.get('iss') ?? issuer) !== issuer ||
    args.has('error') ||
    !/^[a-zA-Z0-9_-]{1,512}$/.test(code)
  )
    throw new Fault('forbidden')
  return code
}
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
  pending: { connection?: GithubConnection; verifier: string },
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
        ...(pending.connection && { repository_id: String(pending.connection.repositoryId) }),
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

const conversion = z.object({
  id: z.int().positive(),
  slug: z.string(),
  client_id: z.string(),
  client_secret: z.string(),
  pem: z.string(),
})
// One use only and valid for an hour. The answer holds the private key, so it
// is read here, inside the broker, and never travels to the application.
export async function convertManifest(code: string, transport: (r: Request) => Promise<Response>) {
  async function call(path: string, method: 'GET' | 'POST') {
    const reply = await transport(
      new Request('https://api.github.com' + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
          'User-Agent': 'Crawl-Foundry',
          'Content-Type': 'application/json',
        },
      }),
    )
    return JSON.parse((await boundedBytes(reply, 65_536)).toString('utf8')) as unknown
  }
  try {
    const app = conversion.parse(await call('/app-manifests/' + code + '/conversions', 'POST'))
    const login = app.slug + '[bot]'
    const bot = z
      .object({ id: z.int().positive(), login: z.literal(login), type: z.literal('Bot') })
      .parse(await call('/users/' + encodeURIComponent(login), 'GET'))
    return {
      appId: app.id,
      botId: bot.id,
      slug: app.slug,
      clientId: app.client_id,
      clientSecret: app.client_secret,
      privateKey: app.pem,
    }
  } catch {
    throw new Fault('unavailable')
  }
}
