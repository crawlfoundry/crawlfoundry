import { timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import {
  labInputBytes,
  LabMeasureInput,
  LabMeasureOutput,
  LabMetrics,
  labPort,
  labSecretPattern,
} from '@crawlfoundry/contracts/lab'
import type { LabPool } from './pool.ts'

async function readInput(req: IncomingMessage, size: number) {
  const raw: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    if (!Buffer.isBuffer(chunk)) return
    length += chunk.length
    if (length > size) return
    raw.push(chunk)
  }
  if (length !== size) return
  return LabMeasureInput.parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(raw))),
  )
}

export type ServeOptions = {
  port?: number
  host?: string
  secret: string
  pool: LabPool
}

export async function serve(options: ServeOptions) {
  if (!labSecretPattern.test(options.secret)) throw new Error('Invalid CF_LAB_SECRET')
  const expected = Buffer.from('Bearer ' + options.secret)
  const { pool } = options
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? labPort

  const authorized = (req: IncomingMessage) => {
    const auth = Buffer.from(req.headers.authorization ?? '')
    return (
      req.headersDistinct.authorization?.length === 1 &&
      auth.length === expected.length &&
      timingSafeEqual(auth, expected)
    )
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Connection', 'close')
    res.setHeader('Cache-Control', 'no-store')
    const finish = (status: number, headers: Record<string, string> = {}, body?: unknown): void => {
      if (res.destroyed || res.headersSent) return
      if (body === undefined) {
        res.writeHead(status, headers)
        res.end()
        return
      }
      res.writeHead(status, {
        ...headers,
        'Content-Type': 'application/json',
      })
      res.end(JSON.stringify(body))
    }

    if (req.method === 'GET' && req.url === '/health') return finish(pool.healthy ? 204 : 503)
    if (req.method === 'GET' && req.url === '/metrics') {
      if (!authorized(req)) return finish(401)
      return finish(200, {}, LabMetrics.parse(pool.metrics()))
    }
    if (req.method !== 'POST' || req.url !== '/measure') return finish(404)
    if (!authorized(req)) return finish(401)
    if (!pool.healthy) return finish(503, { 'Retry-After': '5' })

    const size = Number(req.headers['content-length'])
    if (
      req.headers['content-type'] !== 'application/json' ||
      !Number.isSafeInteger(size) ||
      size < 2 ||
      size > labInputBytes
    )
      return finish(400)

    const disconnect = new AbortController()
    res.once('close', () => {
      if (!res.writableFinished) disconnect.abort()
    })
    const input = await readInput(req, size).catch(() => undefined)
    if (!input) return finish(400)
    if (res.destroyed) return

    const outcome = await pool.submit(input, disconnect.signal)
    if ('busy' in outcome) return finish(429, { 'Retry-After': String(outcome.retryAfter) })
    finish(200, {}, LabMeasureOutput.parse(outcome))
  }

  const server = createServer(
    {
      headersTimeout: 3000,
      requestTimeout: 5000,
      connectionsCheckingInterval: 1000,
      keepAliveTimeout: 1000,
    },
    (req, res) => {
      void handle(req, res).catch(() => {
        if (!res.headersSent) {
          res.writeHead(503, { 'Retry-After': '5' })
          res.end()
        } else res.destroy()
      })
    },
  )
  // One running page, queued pages and a few health or metric probes.
  server.maxConnections = 1 + pool.options.queue + 8
  server.listen(port, host)
  await once(server, 'listening')
  return server
}
