import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:https'
import { getRequestListener } from '@hono/node-server'
import { z } from 'zod'
import { temporaryCertificate } from './https-certificate.ts'

export const Endpoint = z.strictObject({
  host: z.enum(['site.example.org', 'relay.example.org', 'cloud.example.org', 'supplier.example.org']),
  port: z.int().positive().max(65535),
  cert: z.string(),
})
export type Endpoint = z.infer<typeof Endpoint>

export async function listen(
  host: Endpoint['host'],
  handle: (req: Request) => Promise<Response> | Response,
) {
  const { cert, key } = temporaryCertificate(host)
  const listener = getRequestListener(handle)
  const server = createServer({ cert, key }, (req, res) => {
    void listener(req, res).catch(() => res.destroy())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return {
    endpoint: { host, port: address.port, cert },
    [Symbol.asyncDispose]: () => server[Symbol.asyncDispose](),
  }
}

// Never resolve an input URL. Both the TCP destination and TLS identity are
// determined by the disposable server and redirects are never followed.
export function httpsCall({ host, port, cert }: Endpoint, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('host', host)
  assert.ok(init.body === undefined || typeof init.body === 'string')
  return new Promise<Response>((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        servername: host,
        port,
        ca: cert,
        agent: false,
        rejectUnauthorized: true,
        path,
        method: init.method ?? 'GET',
        headers: Object.fromEntries(headers),
        signal: AbortSignal.timeout(20000),
      },
      (reply) => {
        const body: Buffer[] = []
        reply.on('error', reject)
        reply.on('data', (chunk: Buffer) => body.push(chunk))
        reply.on('end', () => {
          const headers = new Headers()
          for (const [name, values] of Object.entries(reply.headersDistinct))
            for (const value of values ?? []) headers.append(name, value)
          resolve(
            new Response(body.length ? Buffer.concat(body) : null, {
              status: reply.statusCode ?? 500,
              headers,
            }),
          )
        })
      },
    )
    req.on('error', reject)
    req.end(init.body)
  })
}
