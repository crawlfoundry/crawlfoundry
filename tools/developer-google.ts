import { createServer, type Server } from 'node:https'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'
import { z } from 'zod'
import { GoogleConfig, authorizationError } from '@crawlfoundry/core/providers'

export const LocalGoogleFiles = z.strictObject({
  env: z.string().min(1),
  cert: z.string().min(1),
  key: z.string().min(1),
  testing: z.boolean(),
})

// A previously registered HTTPS localhost redirect can coexist with the
// application session on the normal loopback origin. Accept only the states
// minted by this process and release the port after the sign-in window.
export function googleReturn(raw: string, port: number) {
  const uri = new URL(raw)
  if (
    uri.origin !== 'https://localhost:' + uri.port ||
    Number(uri.port) < 1024 ||
    uri.username ||
    uri.password ||
    uri.search ||
    uri.hash ||
    uri.href !== raw ||
    uri.pathname === '/'
  )
    throw new Error('Invalid local Google callback')
  const target = new URL('/api/v1/google/callback', 'http://127.0.0.1:' + port)
  return (host: string | undefined, path: string) => {
    if (host !== uri.host || !path.startsWith(uri.pathname + '?') || path.length > 8192) return
    const params = new URLSearchParams(path.slice(uri.pathname.length + 1))
    const state = params.get('state')
    if (
      !state ||
      !/^[a-zA-Z0-9_-]{43}$/.test(state) ||
      params.getAll('state').length !== 1 ||
      params.getAll('code').length + params.getAll('error').length !== 1 ||
      (params.has('iss') &&
        (params.getAll('iss').length !== 1 || params.get('iss') !== 'https://accounts.google.com'))
    )
      return
    const next = new URL(target)
    for (const name of ['state', 'code', 'error', 'iss']) {
      const v = params.get(name)
      if (v === null) continue
      if (name === 'error') {
        const detail = params.get('error_subtype') ?? params.get('error_description')
        next.searchParams.set(name, authorizationError(v, detail) ?? 'server_error')
      } else next.searchParams.set(name, v)
    }
    return { state, location: next.href }
  }
}

export async function developerGoogle(
  files: z.infer<typeof LocalGoogleFiles>,
  port: number,
  resources: AsyncDisposableStack,
) {
  const env = parseEnv(await readFile(files.env, 'utf8'))
  const google = GoogleConfig.parse({
    clientId: env.GOOGLE_SEARCH_CONSOLE_CLIENT_ID,
    clientSecret: env.GOOGLE_SEARCH_CONSOLE_CLIENT_SECRET,
    testing: files.testing,
  })
  const callback = env.GOOGLE_SEARCH_CONSOLE_REDIRECT_URI ?? ''
  const redirect = googleReturn(callback, port)
  const sessions = new Set<string>()
  let servers: Server[] = [],
    opening: Promise<void> | undefined,
    timer: NodeJS.Timeout | undefined
  function close() {
    clearTimeout(timer)
    sessions.clear()
    for (const server of servers) {
      server.close()
      server.closeAllConnections()
    }
    servers = []
    opening = undefined
  }
  resources.defer(close)
  async function listen() {
    const tls = { cert: await readFile(files.cert), key: await readFile(files.key) }
    for (const host of ['127.0.0.1', '::1']) {
      const server = createServer(tls, (req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader('Connection', 'close')
        const result =
          req.method === 'GET' && !req.headers.authorization && redirect(req.headers.host, req.url ?? '')
        if (!result || !sessions.delete(result.state)) {
          res.writeHead(404).end()
          return
        }
        res.once('close', () => {
          if (!sessions.size) close()
        })
        res.writeHead(303, { location: result.location }).end()
      })
      servers.push(server)
      server.listen({ host, port: Number(new URL(callback).port), ipv6Only: true })
      await once(server, 'listening')
    }
  }
  async function prepare(state: string) {
    opening ??= listen().catch(() => {
      close()
      throw new Error('Local Google callback unavailable')
    })
    await opening
    sessions.add(state)
    clearTimeout(timer)
    timer = setTimeout(close, 600000)
  }
  return { google, localGoogle: { callback, prepare } }
}
