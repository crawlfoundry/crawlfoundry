import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'
import type { Context } from 'hono'
import { getMimeType } from 'hono/utils/mime'
import { starterPath } from '@crawlfoundry/contracts/computer'
import { Fault } from '@crawlfoundry/core'

export async function webBuild(webRoot?: string): Promise<string | undefined> {
  if (!webRoot) return undefined
  let html: string
  try {
    html = await readFile(join(webRoot, 'index.html'), 'utf8')
  } catch {
    return undefined
  }
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].filter(([, attrs]) =>
    /(?:^|\s)type\s*=\s*(?:"module"|'module'|module(?=\s|\/|$))/i.test(attrs ?? ''),
  )
  if (scripts.length !== 1) return undefined
  const src = /(?:^|\s)src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/i.exec(scripts[0]?.[1] ?? '')
  const target = src?.[1] ?? src?.[2] ?? src?.[3]
  return target ? /^\/assets\/(index-[\w-]+\.js)$/.exec(target)?.[1] : undefined
}

// Paths the server answers itself (ADR 0010). Every other GET is an app address and
// receives the shell, without a database call. Unknown reserved paths stay JSON 404.
// The OAuth consent page is the one app address below /oauth.
const reserved = /^\/(?:api|assets|mcp|oauth(?!\/consent$)|\.well-known|health)(?:\/|$)/
// Public report links get their own small entry and never enter caches or indexes.
const publicReport = /^\/r\/[A-Za-z0-9_-]{12}$/
// Vite writes a flat assets folder. Dots only separate non-empty parts, so no `..`.
const assetPath = /^\/assets\/([\w-]+(?:\.[\w-]+)*\.[a-z0-9]+)$/
// Vite names every bundled file with an eight character content hash.
const hashed = /-[\w-]{8}\.[a-z0-9]+$/
// Fonts and images are compressed already.
const compressible = /\.(?:js|mjs|css|svg|json|map|txt|wasm)$/
const immutable = 'public, max-age=31536000, immutable'

const brotli = promisify(brotliCompress)
const gzipped = promisify(gzip)
type Encoding = 'br' | 'gzip'
type Bytes = Uint8Array<ArrayBuffer>
const compress = (raw: Bytes, method: Encoding, best: boolean): Promise<Bytes> =>
  method === 'gzip'
    ? gzipped(raw, { level: 9 })
    : brotli(raw, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: best ? 11 : 9,
          [constants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
        },
      })

// Runtime compression with a process cache instead of build output: hashed files never
// change, the published folder also holds the predecessor's files, and neither the build
// nor the package changes. The first request compresses quickly (brotli 9, under 50 ms
// for the 0.8 MB message bundle), then brotli 11 replaces it in the background (7 %
// smaller). That takes about 8 s of processor time for the whole app, so it waits until
// the first visitors have their pages. The cache is bounded and holds only hashed files.
const settleTime = 60_000
const cacheLimit = 64 * 1024 * 1024
const cache = new Map<string, Promise<Bytes>>()
const sizes = new Map<string, number>()
let cached = 0
function remember(key: string, body: Promise<Bytes>) {
  cache.set(key, body)
  body.then(
    (bytes) => {
      if (cache.get(key) !== body) return
      cached += bytes.byteLength - (sizes.get(key) ?? 0)
      sizes.set(key, bytes.byteLength)
      for (const old of cache.keys()) {
        if (cached <= cacheLimit) break
        cached -= sizes.get(old) ?? 0
        sizes.delete(old)
        cache.delete(old)
      }
    },
    () => {
      if (cache.get(key) === body) cache.delete(key)
    },
  )
}
function compressed(file: string, method: Encoding) {
  const key = method + ':' + file
  const known = cache.get(key)
  if (known) return known
  const quick = readFile(file).then((bytes) => compress(bytes, method, false))
  remember(key, quick)
  if (method === 'br')
    setTimeout(() => {
      if (cache.has(key))
        void readFile(file)
          .then((bytes) => compress(bytes, method, true))
          .then((best) => cache.has(key) && remember(key, Promise.resolve(best)))
          .catch(() => undefined)
    }, settleTime).unref()
  return quick
}

export function accepted(header: string | undefined): Encoding | undefined {
  const weights = new Map<string, number>()
  for (const part of (header ?? '').toLowerCase().split(',')) {
    const [name = '', ...params] = part.split(';').map((value) => value.trim())
    const q = params.find((value) => value.startsWith('q='))
    weights.set(name, q ? Number(q.slice(2)) || 0 : 1)
  }
  const allows = (name: string) => (weights.get(name) ?? weights.get('*') ?? 0) > 0
  return allows('br') ? 'br' : allows('gzip') ? 'gzip' : undefined
}
function fresh(c: Context, etag: string) {
  const header = c.req.header('If-None-Match')
  if (!header) return false
  const bare = etag.replace(/^W\//, '')
  return header
    .split(',')
    .map((value) => value.trim())
    .some((value) => value === '*' || value.replace(/^W\//, '') === bare)
}

export function webFiles(webRoot: string, assetRoot = webRoot) {
  async function starter(c: Context) {
    if (new URL(c.req.url).pathname !== starterPath) throw new Fault('not_found')
    const bytes = await readFile(join(webRoot, starterPath.slice(1))).catch(() => undefined)
    if (!bytes) throw new Fault('not_found')
    c.header('Content-Type', 'application/gzip')
    c.header('Cache-Control', immutable)
    return c.body(bytes)
  }
  async function asset(c: Context): Promise<Response> {
    const name = assetPath.exec(c.req.path)?.[1]
    if (!name) throw new Fault('not_found')
    const file = join(assetRoot, 'assets', name)
    const info = await stat(file).catch(() => undefined)
    if (!info?.isFile()) throw new Fault('not_found')
    const fixed = hashed.test(name)
    const packable = fixed && compressible.test(name) && info.size >= 1024
    const etag = `W/"${info.size.toString(36)}-${Math.trunc(info.mtimeMs).toString(36)}"`
    c.header('Cache-Control', fixed ? immutable : 'no-cache')
    c.header('ETag', etag)
    c.header('Content-Type', getMimeType(name) ?? 'application/octet-stream')
    if (packable) c.header('Vary', 'Accept-Encoding')
    if (fresh(c, etag)) return c.body(null, 304)
    const method = packable ? accepted(c.req.header('Accept-Encoding')) : undefined
    if (!method) return c.body(await readFile(file))
    c.header('Content-Encoding', method)
    return c.body(await compressed(file, method))
  }
  // The shell is the same for every caller and holds no session data. Browsers revalidate
  // it on every start, so a release takes effect at the next load.
  async function shell(c: Context): Promise<Response> {
    if (reserved.test(c.req.path) || /^\/starter(?:[-./]|$)|\.tgz(?:\/|$)/i.test(c.req.path))
      throw new Fault('not_found')
    const shared = publicReport.test(c.req.path)
    const html = await readFile(join(webRoot, 'index.html')).catch(() => undefined)
    if (!html) throw new Fault('not_found')
    const etag = '"' + createHash('sha256').update(html).digest('base64url').slice(0, 32) + '"'
    if (shared) {
      c.header('Cache-Control', 'private, no-store')
      c.header('X-Robots-Tag', 'noindex, nofollow')
      c.header('Content-Type', 'text/html; charset=utf-8')
      return c.body(html)
    }
    c.header('Cache-Control', 'no-cache')
    c.header('ETag', etag)
    c.header('Content-Type', 'text/html; charset=utf-8')
    if (fresh(c, etag)) return c.body(null, 304)
    return c.body(html)
  }
  return { asset, starter, shell }
}
