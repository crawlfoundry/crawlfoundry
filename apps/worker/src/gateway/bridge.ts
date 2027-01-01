import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { chmod, lstat, unlink } from 'node:fs/promises'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import {
  Approval,
  FetchJob,
  Fetched,
  fetchRequestBytes,
  type FetchPage,
  type Permit,
} from '@crawlfoundry/contracts/fetch'
import { boundedText } from './http.ts'
import type { HttpsGateway, SiteGateway } from './proxy.ts'

// A fetch job ends here, before the client's bridgeDeadline of 75 seconds.
const gatewayDeadline = 70_000
export async function serveBridge(socket: string, source?: FetchPage | HttpsGateway | SiteGateway) {
  const site = typeof source === 'object' && 'site' in source ? source : undefined
  const https = typeof source === 'object' && 'profile' in source ? source : undefined
  const fetchPage = typeof source === 'function' ? source : source?.fetchPage
  // 'public' takes the origin of every site crawl from its job (ADR 0008).
  const mode = site
    ? 'public'
    : https
      ? 'kind' in https.profile
        ? 'public-https'
        : 'isolated-https'
      : fetchPage
        ? 'isolated'
        : 'off'
  const unix = process.platform !== 'win32'
  if (unix) {
    const old = await lstat(socket).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
      throw error
    })
    if (old?.isSocket()) await unlink(socket)
    else if (old) throw new Error('Unexpected file in fetch bridge')
  }
  // A ticket continues one pending send. The gateway has no database or
  // account credentials. Every hop needs a fresh check by the owning worker.
  const pending = new Map<string, (reply: ServerResponse, approved: boolean) => void>()
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('X-Crawl-Rendering', 'off')
    res.setHeader('X-Crawl-HTTP', mode)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Connection', 'close')
    if (req.method === 'GET' && req.url === '/health') {
      if (site) {
        res.writeHead(site.ready() ? 204 : 503)
        res.end()
        return
      }
      if (https) {
        if (!https.ready()) {
          res.writeHead(503)
          res.end()
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(https.profile))
        return
      }
      res.writeHead(204)
      res.end()
      return
    }
    if (
      !fetchPage ||
      req.method !== 'POST' ||
      (req.url !== '/fetch' && req.url !== '/continue') ||
      req.headers['content-type'] !== 'application/json'
    ) {
      res.writeHead(403)
      res.end()
      return
    }
    const raw: unknown = JSON.parse(await boundedText(req, fetchRequestBytes))
    if (req.url === '/continue') {
      const { ticket, allowed } = Approval.parse(raw)
      const callback = pending.get(ticket)
      if (!callback) throw new Error('Invalid continuation')
      callback(res, allowed)
      return
    }
    const job = FetchJob.parse(raw)
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(gatewayDeadline)])
    let current: ServerResponse | undefined = res
    const watch = (response: ServerResponse) =>
      response.once('close', () => {
        if (!response.writableFinished) controller.abort()
      })
    watch(res)
    const permit: Permit = (request) => {
      const response = current
      if (job.study && !request) return Promise.resolve(false)
      if (!response || signal.aborted) return Promise.resolve(false)
      current = undefined
      const ticket = randomUUID()
      return new Promise<boolean>((resolve) => {
        function cancel() {
          pending.delete(ticket)
          resolve(false)
        }
        pending.set(ticket, (reply, approved) => {
          signal.removeEventListener('abort', cancel)
          pending.delete(ticket)
          current = reply
          watch(reply)
          resolve(approved)
        })
        signal.addEventListener('abort', cancel, { once: true })
        response.writeHead(202, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ ticket, ...(job.study && { request }) }))
      })
    }
    try {
      const result = Fetched.parse(await fetchPage(job, signal, permit))
      current?.writeHead(200, { 'Content-Type': 'application/json' })
      current?.end(JSON.stringify(result))
    } catch {
      current?.writeHead(400)
      current?.end()
    } finally {
      controller.abort()
    }
  }
  const server = createServer(
    { requestTimeout: 5000, headersTimeout: 3000, maxHeaderSize: 4096 },
    (req, res) => {
      handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(400)
        res.end()
      })
    },
  )
  // Up to eight audit jobs with six connections each, plus probes and renders.
  server.maxConnections = 56
  server.listen(socket)
  await once(server, 'listening')
  if (unix) await chmod(socket, 0o600)
  return server
}
