// Header contract of the app shell, bundled files and API answers (ADR 0010).
// Runs the real server app against a temporary web build, without a database.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { z } from 'zod'
import { Fault } from '@crawlfoundry/core'
import { starterPath } from '@crawlfoundry/contracts/computer'
import { Problem } from '@crawlfoundry/contracts/access'
import type { Database } from '@crawlfoundry/database'
import { createApp } from '../../apps/server/src/app.ts'
import type { Sessions } from '../../apps/server/src/auth.ts'
import { accepted } from '../../apps/server/src/static.ts'

const origin = 'http://127.0.0.1:3100'
const host = '127.0.0.1:3100'
const db = { installationEpoch: randomUUID() } as Database
const auth: Sessions = {
  login: () => Promise.resolve([]),
  logout: () => Promise.resolve([]),
  actor: () => Promise.reject(new Fault('unauthorized')),
  renewed: () => [],
  close: () => Promise.resolve(),
}
const shellHtml =
  '<!doctype html><html><head><meta name="cf-release" content="0.0.2" /><script type="module" crossorigin src="/assets/index-Abc123XY.js"></script><link rel="stylesheet" href="/assets/index-Css12345.css"></head><body><div id="root"></div></body></html>'
const script = 'export const words = "' + 'Garten Hamburg Beratung '.repeat(400) + '"\n'
const css = 'body{color:#111;margin:0}\n'.repeat(200)

await test('the shell, bundled files and API answers keep their cache, compression and security headers', async (suite) => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-static-'))
  suite.after(() => rmSync(dir, { recursive: true, force: true }))
  const service = await (async () => {
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'index.html'), shellHtml)
    writeFileSync(join(dir, 'assets', 'index-Abc123XY.js'), script)
    writeFileSync(join(dir, 'assets', 'index-Css12345.css'), css)
    writeFileSync(join(dir, 'assets', 'font-AbCdEf12.woff2'), Buffer.alloc(4096, 7))
    writeFileSync(join(dir, 'assets', 'tiny-AbCdEf12.js'), 'export {}\n')
    writeFileSync(join(dir, 'assets', 'plain.js'), script)
    return createApp({
      db,
      auth,
      origin,
      demo: () => Promise.resolve([]),
      events: { listen: false },
      webRoot: dir,
    })
  })()
  const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
    service.app.fetch(new Request(origin + path, { method, headers: { host, ...headers } }))
  // The browser protections every answer keeps, including the shell.
  const secured = (response: Response) => {
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer')
    const csp = response.headers.get('Content-Security-Policy') ?? ''
    for (const directive of [
      "default-src 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      // The preview of an own invoice. No page of somebody else may be embedded.
      "frame-src 'self' blob:;",
      "base-uri 'none'",
    ])
      assert.ok(csp.includes(directive), directive)
    // Without a rule of their own, scripts follow the default one. No rule may loosen that.
    for (const rule of csp.split(';').map((part) => part.trim()))
      if (/^(?:default|script)-src/i.test(rule))
        assert.doesNotMatch(rule, /'unsafe-(?:inline|eval|hashes)'|\*|\b(?:data|blob|https?):(?:\s|$)/i)
    assert.equal(response.headers.get('X-Crawl-Build'), 'index-Abc123XY.js')
  }
  const json404 = async (response: Response, path = '') => {
    assert.equal(response.status, 404, path)
    assert.match(response.headers.get('Content-Type') ?? '', /application\/(?:problem\+)?json/)
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
    assert.ok(Problem.safeParse(await response.json()).success)
    secured(response)
  }
  try {
    await suite.test(
      'checkout returns discard every customer token before serving the app',
      async () => {
        const path = '/o/studio-nord/funds?payment=' + randomUUID()
        const response = await get(path + '&customer_session_token=first&customer_session_token=second')
        assert.equal(response.status, 303)
        assert.equal(response.headers.get('Location'), origin + path)
        assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
        secured(response)
        assert.equal((await get(path)).status, 200)
      },
    )
    await suite.test('missing and noncanonical starter downloads never open the app', async () => {
      await json404(await get(starterPath))
      writeFileSync(join(dir, starterPath.slice(1)), 'starter')
      writeFileSync(join(dir, 'starter-999.0.0.tgz'), 'wrong version')
      for (const path of [
        '/starter-999.0.0.tgz',
        '/starter-..%2findex.html',
        '/starter-../index.html',
        '/starter-..tgz',
        starterPath + '/',
        '/other' + starterPath,
      ])
        await json404(await get(path), path)
      const download = await get(starterPath)
      assert.equal(download.status, 200)
      assert.equal(await download.text(), 'starter')
      secured(download)
    })
    await suite.test('every app address gets the shell with no-cache and an ETag', async () => {
      let etag: string | null = null
      for (const path of [
        '/',
        '/index.html',
        '/audit',
        '/jobs/schedules',
        '/o/agentur/w/kunde-de/audit/runs/17/findings/title_missing',
        '/o/agentur/w/kunde-de/audit/page/%2Fblog%2F',
        '/invite',
        '/oauth/consent',
        '/apiary',
      ]) {
        const response = await get(path)
        assert.equal(response.status, 200, path)
        assert.equal(response.headers.get('Cache-Control'), 'no-cache', path)
        assert.match(response.headers.get('Content-Type') ?? '', /^text\/html/)
        assert.equal(await response.text(), shellHtml)
        secured(response)
        etag ??= response.headers.get('ETag')
        assert.equal(response.headers.get('ETag'), etag, path)
      }
      assert.match(etag ?? '', /^"[\w-]{20,}"$/)
      const again = await get('/audit', { 'If-None-Match': etag ?? '' })
      assert.equal(again.status, 304)
      assert.equal(await again.text(), '')
      assert.equal(again.headers.get('ETag'), etag)
      const head = await get('/audit', {}, 'HEAD')
      assert.equal(head.status, 200)
      assert.equal(await head.text(), '')
    })

    await suite.test('a public report link gets the shell without caching or indexing', async () => {
      const response = await get('/r/abcdefghijkl')
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
      assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow')
      assert.equal(response.headers.get('ETag'), null)
      assert.equal(await response.text(), shellHtml)
      secured(response)
      // Other lengths are ordinary app addresses, never the public view.
      assert.equal((await get('/r/abc')).headers.get('X-Robots-Tag'), null)
      const robots = await get('/robots.txt')
      assert.equal(robots.status, 200)
      assert.match(await robots.text(), /^User-agent: \*\nDisallow: \/\n$/)
    })

    await suite.test('reserved paths never fall back to the shell', async () => {
      for (const path of [
        '/api',
        '/api/v1/missing',
        '/api/v1/workspaces/00000000-0000-4000-8000-000000000000/unknown',
        '/api/website-analytics/x',
        '/oauth/unknown',
        '/.well-known/unknown',
        '/health/x',
        '/assets/missing-AbCdEf12.js',
        '/assets/',
        '/assets/sub/index-Abc123XY.js',
        '/assets/..%2Findex.html',
      ])
        await json404(await get(path), path)
      assert.equal((await get('/mcp')).status, 405)
      // A POST to an app address is not a page request.
      const post = await get('/audit', { origin, 'content-type': 'application/json' }, 'POST')
      assert.notEqual(post.status, 200)
      assert.match(post.headers.get('Content-Type') ?? '', /json/)
    })

    await suite.test('API answers and session paths stay no-store', async () => {
      const ok = await get('/api/v1/capabilities')
      assert.equal(ok.status, 200)
      assert.equal(ok.headers.get('Cache-Control'), 'private, no-store')
      assert.equal(ok.headers.get('ETag'), null)
      secured(ok)
      const denied = await get('/api/v1/dashboard')
      assert.equal(denied.status, 401)
      assert.equal(denied.headers.get('Cache-Control'), 'private, no-store')
    })

    await suite.test('hashed bundles are immutable for a year and compressed', async () => {
      const path = '/assets/index-Abc123XY.js'
      const br = await get(path, { 'Accept-Encoding': 'gzip, deflate, br, zstd' })
      assert.equal(br.status, 200)
      assert.equal(br.headers.get('Cache-Control'), 'public, max-age=31536000, immutable')
      assert.equal(br.headers.get('Content-Encoding'), 'br')
      assert.equal(br.headers.get('Vary'), 'Accept-Encoding')
      assert.match(br.headers.get('Content-Type') ?? '', /^text\/javascript/)
      secured(br)
      const packed = Buffer.from(await br.arrayBuffer())
      assert.ok(packed.byteLength < script.length / 5, 'brotli shrinks the bundle')
      assert.equal(brotliDecompressSync(packed).toString(), script)
      const gz = await get(path, { 'Accept-Encoding': 'gzip' })
      assert.equal(gz.headers.get('Content-Encoding'), 'gzip')
      assert.equal(gunzipSync(Buffer.from(await gz.arrayBuffer())).toString(), script)
      for (const header of [undefined, 'identity', 'br;q=0, gzip;q=0'] as const) {
        const raw = await get(path, header === undefined ? {} : { 'Accept-Encoding': header })
        assert.equal(raw.headers.get('Content-Encoding'), null, String(header))
        assert.equal(await raw.text(), script)
      }
      const etag = br.headers.get('ETag')
      assert.ok(etag)
      const cached = await get(path, { 'If-None-Match': etag, 'Accept-Encoding': 'br' })
      assert.equal(cached.status, 304)
      assert.equal(await cached.text(), '')
      const style = await get('/assets/index-Css12345.css', { 'Accept-Encoding': 'br' })
      assert.match(style.headers.get('Content-Type') ?? '', /^text\/css/)
      assert.equal(style.headers.get('Content-Encoding'), 'br')
      assert.equal(brotliDecompressSync(Buffer.from(await style.arrayBuffer())).toString(), css)
    })

    await suite.test('fonts, tiny and unhashed files are sent as they are', async () => {
      const font = await get('/assets/font-AbCdEf12.woff2', { 'Accept-Encoding': 'br' })
      assert.equal(font.headers.get('Cache-Control'), 'public, max-age=31536000, immutable')
      assert.equal(font.headers.get('Content-Encoding'), null)
      assert.equal(font.headers.get('Content-Type'), 'font/woff2')
      assert.equal((await font.arrayBuffer()).byteLength, 4096)
      const tiny = await get('/assets/tiny-AbCdEf12.js', { 'Accept-Encoding': 'br' })
      assert.equal(tiny.headers.get('Content-Encoding'), null)
      const plain = await get('/assets/plain.js', { 'Accept-Encoding': 'br' })
      assert.equal(plain.headers.get('Cache-Control'), 'no-cache')
      assert.equal(plain.headers.get('Content-Encoding'), null)
      assert.ok(plain.headers.get('ETag'))
      assert.equal(await plain.text(), script)
    })

    await suite.test('content negotiation follows the quality values', () => {
      assert.equal(accepted('gzip, deflate, br'), 'br')
      assert.equal(accepted('br;q=0, gzip'), 'gzip')
      assert.equal(accepted('BR;Q=0.5'), 'br')
      assert.equal(accepted('*'), 'br')
      assert.equal(accepted('*, br;q=0'), 'gzip')
      assert.equal(accepted('identity'), undefined)
      assert.equal(accepted(undefined), undefined)
    })
  } finally {
    await service.close()
  }
})

await test('without a web build every path outside the API is a JSON 404', async () => {
  const service = await createApp({ db, auth, origin, events: { listen: false } })
  try {
    for (const path of ['/', '/audit', '/assets/index-Abc123XY.js']) {
      const response = await service.app.fetch(new Request(origin + path, { headers: { host } }))
      assert.equal(response.status, 404, path)
      assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
    }
  } finally {
    await service.close()
  }
})

// A refused start returns nothing to close. A timer left behind would keep this file running.
await test('a database without an installation epoch refuses the start and leaves nothing running', async () => {
  await assert.rejects(
    createApp({ db: {} as Database, auth, origin, events: { listen: false } }),
    (error) => error instanceof z.ZodError,
  )
})
