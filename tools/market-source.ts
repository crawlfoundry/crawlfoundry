import { timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { lstat, open } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { sameMarket } from '@crawlfoundry/contracts/documents'
import { MarketDelivery, MarketLookup } from '@crawlfoundry/contracts/market-library'

const snapshots = z.array(MarketDelivery.shape.body.unwrap()).max(500)
const utf8 = new TextDecoder('utf-8', { fatal: true })

async function checkDirectory(directory: string) {
  const stat = await lstat(directory)
  if (
    !isAbsolute(directory) ||
    !stat.isDirectory() ||
    (process.platform !== 'win32' && stat.mode & 0o077)
  )
    throw new Error('Expected a private directory')
}

async function latest(directory: string, query: MarketLookup) {
  await checkDirectory(directory)
  // MarketLookup canonicalizes the host to DNS labels. No caller-supplied path.
  const path = join(directory, query.domain + '.json')
  const entry = await lstat(path).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  })
  if (!entry) return null
  if (!entry.isFile() || entry.nlink !== 1) throw new Error('Invalid source file')
  await using file = await open(path, 'r')
  const stat = await file.stat()
  if (stat.dev !== entry.dev || stat.ino !== entry.ino || stat.size > 8 * 1024 * 1024)
    throw new Error('Invalid source file')
  const data = snapshots.parse(JSON.parse(utf8.decode(await file.readFile())))
  if (data.some((item) => item.domain !== query.domain || item.delivery !== undefined))
    throw new Error('Invalid source scope')
  const today = new Date().toISOString().slice(0, 10)
  const matches = data
    .filter(
      (item) =>
        item.kind === query.kind &&
        sameMarket(item.market, query.market) &&
        item.date >= query.from &&
        item.date <= query.to &&
        item.date <= today,
    )
    .sort((a, b) => b.date.localeCompare(a.date))
  if (matches[1] && matches[1].date === matches[0]?.date) throw new Error('Ambiguous source')
  return matches[0] ?? null
}

async function respond(req: IncomingMessage, res: ServerResponse, directory: string, expected: Buffer) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST' || req.url !== '/v1/market/latest') return res.writeHead(404).end()
  const auth = Buffer.from(req.headers.authorization ?? '')
  if (
    req.headersDistinct.authorization?.length !== 1 ||
    auth.length !== expected.length ||
    !timingSafeEqual(auth, expected)
  )
    return res.writeHead(401).end()
  const key = req.headers['idempotency-key']
  if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) return res.writeHead(400).end()
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''))
    return res.writeHead(415).end()
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk) || (bytes += chunk.length) > 4096) return res.writeHead(413).end()
    chunks.push(chunk)
  }
  let query: MarketLookup
  try {
    query = MarketLookup.parse(JSON.parse(utf8.decode(Buffer.concat(chunks))))
  } catch {
    return res.writeHead(400).end()
  }
  const body = await latest(directory, query)
  const json = JSON.stringify({ maximumCents: 0, body } satisfies MarketDelivery)
  if (Buffer.byteLength(json) > 2 * 1024 * 1024) return res.writeHead(503).end()
  return res.writeHead(200, { 'Content-Type': 'application/json' }).end(json)
}

export async function startMarketSource(directory: string, token: string, port = 0) {
  if (!/^[!-~]{32,4096}$/.test(token)) throw new Error('Invalid source credential')
  await checkDirectory(directory)
  const expected = Buffer.from('Bearer ' + token)
  const server = createServer({ requestTimeout: 10_000 }, (req, res) => {
    respond(req, res, directory, expected).catch(() => res.writeHead(503).end())
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return server
}

if (import.meta.main) {
  try {
    const port = z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .parse(process.env.CF_MARKET_SOURCE_PORT ?? 8787)
    await startMarketSource(
      process.env.CF_MARKET_SOURCE_DIR ?? '',
      process.env.CF_MARKET_SOURCE_TOKEN ?? '',
      port,
    )
    console.log('Market source listening on 127.0.0.1:' + port)
  } catch {
    console.error('Cannot start market source. Check the directory, token and port.')
    process.exitCode = 1
  }
}
