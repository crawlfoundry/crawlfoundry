import { chmod, lstat, unlink } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import {
  inputBytes,
  RenderInput,
  RenderMetrics,
  RenderResult,
  renderQuietMs,
  renderSoftDeadlineMs,
} from '@crawlfoundry/contracts/render'
import { renderPage, type RenderPage, type RenderTiming } from './browser.ts'
import { ScriptCache, sha256 } from './cache.ts'
import type { RenderPool } from './pool.ts'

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
  return RenderInput.parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(raw))),
  )
}

export type ServeOptions = {
  // Script cache of all runs in bytes. Entries never resolve across scopes.
  cacheBytes?: number
  // Request bodies held in memory at once. Further requests answer 429.
  bodyBytes?: number
  timing?: RenderTiming
}

export async function serve(socket: string, pool: RenderPool, options: ServeOptions = {}) {
  const cache = new ScriptCache(options.cacheBytes ?? 64 * 1024 * 1024)
  const bodyBudget = options.bodyBytes ?? Math.max(4 * inputBytes, 256 * 1024 * 1024)
  const timing = options.timing ?? { quietMs: renderQuietMs, softMs: renderSoftDeadlineMs }
  let buffered = 0
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Connection', 'close')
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
        'Cache-Control': 'no-store',
      })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'GET' && req.url === '/health') return finish(pool.healthy ? 204 : 503)
    if (req.method === 'GET' && req.url === '/metrics')
      return finish(
        200,
        {},
        RenderMetrics.parse({
          ...pool.metrics(),
          cache: { bytes: cache.bytes, entries: cache.size, hits: cache.hits, misses: cache.misses },
        }),
      )
    if (req.method !== 'POST' || req.url !== '/render') return finish(404)
    if (!pool.healthy) return finish(503, { 'Retry-After': '5' })
    const size = Number(req.headers['content-length'])
    if (
      req.headers['content-type'] !== 'application/json' ||
      !Number.isSafeInteger(size) ||
      size < 2 ||
      size > inputBytes
    )
      return finish(400)
    if (buffered + size > bodyBudget) {
      pool.stats.rejected++
      return finish(429, { 'Retry-After': '2' })
    }
    buffered += size
    const disconnect = new AbortController()
    res.once('close', () => disconnect.abort())
    let page: RenderPage
    let scope: string
    try {
      const input = await readInput(req, size).catch(() => undefined)
      if (!input) return finish(400)
      // Resolve script hashes inside this run's scope. A source with a hash is checked first.
      const missing: string[] = []
      const scripts: RenderPage['scripts'] = []
      for (const item of input.scripts) {
        if (item.source !== undefined) {
          if (item.sha256 !== undefined) {
            if (sha256(item.source) !== item.sha256 || !input.scope) return finish(400)
            cache.set(input.scope, item.sha256, item.source)
          }
          scripts.push({ path: item.path, source: item.source })
          continue
        }
        const source = input.scope && item.sha256 ? cache.get(input.scope, item.sha256) : undefined
        if (source === undefined) missing.push(item.sha256 ?? '')
        else scripts.push({ path: item.path, source })
      }
      if (missing.length) return finish(409, {}, { missing })
      page = {
        origin: input.origin,
        path: input.path,
        html: input.html,
        csp: input.csp,
        scripts,
        device: input.device,
      }
      scope = input.scope ?? 'shared'
    } finally {
      buffered -= size
    }
    if (res.destroyed) return
    const outcome = await pool.submit(
      scope,
      (browser, signal) => renderPage(browser, page, signal, timing),
      disconnect.signal,
    )
    if ('busy' in outcome) return finish(429, { 'Retry-After': String(outcome.retryAfter) })
    finish(200, {}, RenderResult.parse(outcome))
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
  // Waiting pages, running pages and a few health or metric checks.
  server.maxConnections = pool.options.slots + pool.options.queue + 8
  if (process.platform !== 'win32') {
    const file = await lstat(socket).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (file?.isSocket()) await unlink(socket)
  }
  server.listen(socket)
  await once(server, 'listening')
  if (process.platform !== 'win32') await chmod(socket, 0o600)
  return server
}
