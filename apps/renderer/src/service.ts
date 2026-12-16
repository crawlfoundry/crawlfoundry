import { chmod, lstat, unlink } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { renderTimeoutMs, inputBytes, RenderInput, RenderResult } from '@crawlfoundry/contracts/render'
import type { Browser } from 'playwright-core'
import { renderPage } from './browser.ts'

async function readInput(req: IncomingMessage) {
  const size = Number(req.headers['content-length'])
  if (
    req.headers['content-type'] !== 'application/json' ||
    !Number.isSafeInteger(size) ||
    size < 2 ||
    size > inputBytes
  )
    return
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

export async function serve(
  socket: string,
  browser: Pick<Browser, 'isConnected' | 'newContext'>,
  stalled: () => void,
) {
  let busy = false
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Connection', 'close')
    const finish = (status: number) => {
      res.writeHead(status)
      res.end()
    }
    if (req.method === 'GET' && req.url === '/health') return finish(browser.isConnected() ? 204 : 503)
    if (req.method !== 'POST' || req.url !== '/render') return finish(404)
    if (busy || !browser.isConnected()) return finish(503)
    busy = true
    const disconnect = new AbortController()
    res.once('close', () => disconnect.abort())
    try {
      const input = await readInput(req).catch(() => undefined)
      if (!input) return finish(400)
      if (res.destroyed) return
      const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(renderTimeoutMs)])
      // A stalled browser must not hold the next audit indefinitely. Closing the
      // browser can hang as well, so the owner stops the process with a hard limit.
      const watchdog = setTimeout(stalled, renderTimeoutMs + 3000)
      try {
        const result = RenderResult.parse(await renderPage(browser, input, signal))
        if (res.destroyed) return
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify(result))
      } finally {
        clearTimeout(watchdog)
      }
    } catch {
      if (!res.headersSent) finish(503)
    } finally {
      busy = false
    }
  }
  const server = createServer(
    {
      headersTimeout: 3000,
      requestTimeout: 5000,
      connectionsCheckingInterval: 1000,
      keepAliveTimeout: 1000,
    },
    (req, res) => {
      void handle(req, res).catch(() => res.destroy())
    },
  )
  server.maxConnections = 4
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
