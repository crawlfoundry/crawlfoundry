import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { z } from 'zod'
import { Fault } from '@crawlfoundry/core'
import type { Database } from '@crawlfoundry/database'
import { createApp, release } from '../../apps/server/src/app.ts'
import type { Sessions } from '../../apps/server/src/auth.ts'
import { entryBuild } from '../../apps/web/src/build-hint.ts'

await test('the package, server and web entry ship the same release', () => {
  const { version } = z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync('package.json', 'utf8')))
  assert.equal(release, version)
  const entry = readFileSync('apps/web/index.html', 'utf8')
  assert.equal(entry.match(/name="cf-release" content="([^"]+)"/)?.[1], version)
})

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

function withDir(run: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'cf-build-id-'))
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }))
}

async function capabilities(webRoot?: string) {
  const service = await createApp({
    db,
    auth,
    origin,
    demo: () => Promise.resolve([]),
    events: { listen: false },
    ...(webRoot !== undefined ? { webRoot } : {}),
  })
  try {
    const ok = await service.app.fetch(
      new Request(origin + '/api/v1/capabilities', { headers: { host } }),
    )
    const missing = await service.app.fetch(
      new Request(origin + '/api/v1/missing', { headers: { host } }),
    )
    return { ok, missing }
  } finally {
    await service.close()
  }
}

await test('server sends entry build header when web dist is present and omits it in dev mode', async () => {
  await withDir(async (dir) => {
    const dist = join(dir, 'dist')
    mkdirSync(dist)
    writeFileSync(
      join(dist, 'index.html'),
      '<!doctype html><html><head><meta name="cf-release" content="0.0.2" /><script type="module" crossorigin src="/assets/index-Abc123XY.js"></script></head><body></body></html>',
    )
    const built = await capabilities(dist)
    assert.equal(built.ok.status, 200)
    assert.equal(built.ok.headers.get('X-Crawl-Release'), release)
    const header = built.ok.headers.get('X-Crawl-Build')
    assert.equal(header, 'index-Abc123XY.js')
    assert.ok(header && !header.includes('/') && !header.includes('\\'))
    assert.equal(built.missing.status, 404)
    assert.equal(built.missing.headers.get('X-Crawl-Build'), 'index-Abc123XY.js')

    const dev = join(dir, 'dev')
    mkdirSync(dev)
    writeFileSync(
      join(dev, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/src/main.tsx"></script></head><body></body></html>',
    )
    const devHtml = await capabilities(dev)
    assert.equal(devHtml.ok.status, 200)
    assert.equal(devHtml.ok.headers.get('X-Crawl-Build'), null)

    const absent = await capabilities(join(dir, 'missing-dist'))
    assert.equal(absent.ok.status, 200)
    assert.equal(absent.ok.headers.get('X-Crawl-Build'), null)

    const pureDev = await capabilities()
    assert.equal(pureDev.ok.status, 200)
    assert.equal(pureDev.ok.headers.get('X-Crawl-Build'), null)
  })
})

await test('entryBuild extracts only unambiguous built entry script names without paths', () => {
  const root = (srcs: (string | null)[]) => ({
    querySelectorAll: () =>
      srcs.map((src) => ({ getAttribute: (name: string) => (name === 'src' ? src : null) })),
  })
  assert.equal(entryBuild(root(['/assets/index-DcJT1mpO.js'])), 'index-DcJT1mpO.js')
  assert.equal(entryBuild(root(['/src/main.tsx'])), undefined)
  assert.equal(entryBuild(root(['/assets/previous-index-DcJT1mpO.js'])), undefined)
  assert.equal(entryBuild(root(['/assets/index-a.js', '/assets/index-b.js'])), undefined)
  assert.equal(entryBuild(root([null])), undefined)
})

await test('client classifies mismatched build header as update instead of proxy while preserving dev mode', async () => {
  const previousDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const previousFetch = globalThis.fetch
  let scripts = ['/src/main.tsx']
  let indexFetches = 0
  Reflect.set(globalThis, 'document', {
    querySelector: (selector: string) =>
      selector === 'meta[name="cf-release"]' ? { content: release } : null,
    querySelectorAll: (selector: string) =>
      selector === 'script[type="module"]'
        ? scripts.map((src) => ({ getAttribute: (name: string) => (name === 'src' ? src : null) }))
        : [],
  })
  globalThis.fetch = () => {
    indexFetches++
    return Promise.reject(new Error('offline'))
  }
  try {
    const { read, RequestError, errorLabel } = await import('../../apps/web/src/api.ts')
    const Strict = z.strictObject({ ok: z.boolean() })
    const makeResponse = (body: unknown, headers: Record<string, string>, status = 200) =>
      Promise.resolve(
        new Response(typeof body === 'string' ? body : JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json', 'X-Crawl-Release': release, ...headers },
        }),
      )

    // Dev mode without built entry script keeps classifying schema rejection as proxy.
    await assert.rejects(
      read(makeResponse({ ok: true, extra: 1 }, {}), Strict),
      (err) => err instanceof RequestError && err.code === 'proxy' && errorLabel(err) === 'proxy',
    )

    scripts = ['/assets/index-oldbuild.js']

    // Matching build header still classifies unexpected responses as proxy.
    await assert.rejects(
      read(makeResponse({ ok: true, extra: 1 }, { 'X-Crawl-Build': 'index-oldbuild.js' }), Strict),
      (err) => err instanceof RequestError && err.code === 'proxy',
    )

    // Path-like or malformed build headers are ignored and stay proxy.
    await assert.rejects(
      read(
        makeResponse({ ok: true, extra: 1 }, { 'X-Crawl-Build': '/assets/index-newbuild.js' }),
        Strict,
      ),
      (err) => err instanceof RequestError && err.code === 'proxy',
    )

    // Compatible responses matching the client schema still succeed even after a rebuild.
    assert.deepEqual(
      await read(makeResponse({ ok: true }, { 'X-Crawl-Build': 'index-newbuild.js' }), Strict),
      { ok: true },
    )

    // New contract fields rejected by the old bundle become update instead of proxy without fetching index.html.
    const before = indexFetches
    await assert.rejects(
      read(
        makeResponse({ ok: true, addedField: 'v2' }, { 'X-Crawl-Build': 'index-newbuild.js' }),
        Strict,
      ),
      (err) => err instanceof RequestError && err.code === 'update' && errorLabel(err) === 'update',
    )
    assert.equal(indexFetches, before)

    // Non-JSON responses from a mismatched build also classify as update.
    await assert.rejects(
      read(
        Promise.resolve(
          new Response('<html>bad</html>', {
            status: 502,
            headers: { 'Content-Type': 'text/html', 'X-Crawl-Build': 'index-newbuild.js' },
          }),
        ),
        Strict,
      ),
      (err) => err instanceof RequestError && err.code === 'update',
    )
  } finally {
    globalThis.fetch = previousFetch
    if (previousDoc) Object.defineProperty(globalThis, 'document', previousDoc)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})
