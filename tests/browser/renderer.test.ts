import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, errors, type BrowserContext, type BrowserContextOptions } from 'playwright'
import { serve } from '@crawlfoundry/renderer/service'
import { launchBrowser, verifyRenderer } from '@crawlfoundry/renderer/browser'
import { poolOptions, RenderPool, type PoolBrowser } from '@crawlfoundry/renderer/pool'
import { sha256 } from '@crawlfoundry/renderer/cache'
import { localRenderer } from '@crawlfoundry/worker/render-client'
import { samples } from '@crawlfoundry/worker/sample'
import { HttpsBinding } from '@crawlfoundry/contracts/fetch'
import { RenderResult, renderTimeoutMs, type RenderInput } from '@crawlfoundry/contracts/render'

const domain = 'garden.auditfixture'
const origin = 'https://' + domain
const target = {
  ...HttpsBinding.parse({
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    approvalId: randomUUID(),
  }),
  publicApprovalId: randomUUID(),
  approvalId: null,
  domain,
  origin,
  accessRevision: 'd'.repeat(64),
  sampleTitle: null,
  sampleDescription: null,
}
const address = () =>
  process.platform === 'win32'
    ? String.raw`\\.\pipe\cf-render-${randomUUID()}`
    : join(tmpdir(), 'render-' + randomUUID() + '.sock')
const signal = () => AbortSignal.timeout(15000)
// Without this the pool replaces the browser once other tests fill the memory of the machine.
const ownMemory = () => undefined
const pool = (browser: PoolBrowser, stalled: () => void, slots = 2) => {
  const value = new RenderPool(
    () => Promise.resolve(browser),
    { ...poolOptions({}, 4), slots },
    stalled,
    ownMemory,
  )
  value.adopt(browser)
  return value
}
// One raw protocol request, so tests can see status codes and headers.
const post = (socket: string, input: unknown) =>
  new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const body = JSON.stringify(input)
    const req = request(
      {
        socketPath: socket,
        method: 'POST',
        path: '/render',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => (text += chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }))
      },
    )
    req.once('error', reject)
    req.end(body)
  })

await test('the worker measures JavaScript links and headings from offline replay in a fresh browser context', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  await verifyRenderer(browser)
  assert.equal(browser.contexts().length, 0)
  const socket = address()
  const stalled = t.mock.fn()
  const server = await serve(socket, pool(browser, stalled))
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const client = localRenderer(socket)
  assert.ok(await client.ready(signal()))
  const calls: string[] = []
  const script = `
    if(localStorage.getItem('test'))throw Error("reused session")
    localStorage.setItem("test","on")
    setTimeout(()=>{
      document.title=location.pathname==='/'?'Flowers':'Onions'
      document.body.insertAdjacentHTML('beforeend','<h1>Garden</h1><a href="/news">Read</a>')
    },50)
  `
  const source = samples(
    undefined,
    ({ path, resource: asset }) => {
      calls.push(path)
      return Promise.resolve({
        ok: true,
        path,
        html: asset ? script : '<body><script src="/shell.js"></script>',
        status: 200,
        redirects: 0,
      })
    },
    client,
  )
  const receipt = await source.run(
    randomUUID(),
    { mode: 'http', pageLimit: 3, render: true },
    signal(),
    target,
    () => Promise.resolve(true),
  )
  assert.ok(receipt && 'details' in receipt && receipt.details)
  assert.equal(receipt.details.rendering, 'rendered')
  assert.deepEqual(calls, ['/', '/shell.js', '/news'])
  assert.deepEqual(
    receipt.details.pages.map((p) => [
      p.path,
      p.facts?.title,
      p.facts?.headings,
      p.facts?.relations?.h1,
    ]),
    [
      ['/', 'Flowers', 1, 1],
      ['/news', 'Onions', 1, 1],
    ],
  )
  assert.equal(receipt.details.links[0]?.to, 1)
  // The script file is evidence only as its exact local path in each page inventory.
  const shell = [{ kind: 'script', path: '/shell.js' }]
  assert.deepEqual(
    receipt.details.pages.map((p) => [p.path, p.facts?.relations?.assets]),
    [
      ['/', shell],
      ['/news', shell],
    ],
  )
  const leak = /localStorage|reused session|insertAdjacentHTML|setTimeout|<\/?[a-z]/i
  const json = JSON.stringify(receipt)
  assert.doesNotMatch(json, leak)
  assert.equal(json.split('shell.js').length - 1, 2)
  const rest = structuredClone(receipt.details)
  for (const page of rest.pages) delete page.facts?.relations?.assets
  assert.doesNotMatch(JSON.stringify({ ...receipt, details: rest }), /shell\.js|"script"/)
  const run = (html: string, opts: Partial<RenderInput> = {}) =>
    client.render({ origin, path: '/', html, scripts: [], ...opts }, signal())
  for (const [html, options] of [
    ['<script src="/missing.mjs"></script>', {}],
    [
      '<script src="/shell.js" integrity="sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="></script>',
      { scripts: [{ path: '/shell.js', source: script }] },
    ],
    ['<script>fetch("/data").catch(()=>{})</script>', {}],
    ['<script>document.title="ignored"</script>', { csp: ["script-src 'none'"] }],
    ['<script>throw new Error("private-error")</script>', {}],
    ['<body><script>document.body.innerText="a".repeat(525000)</script>', {}],
    ['<script>window.open("about:blank")</script>', {}],
  ] satisfies [string, Partial<RenderInput>][]) {
    const result = await run(html, options)
    // Rule set 11. Only an oversized DOM fails. Missing or refused scripts, refused
    // requests, script errors and popups stay diagnostics of a rendered page.
    assert.equal(result.ok, html.includes('525000') ? false : true, html)
    // Page errors reach the worker only as bounded diagnostics, never as stored evidence.
    for (const text of [
      ...(result.diagnostics?.errors ?? []),
      ...(result.diagnostics?.console ?? []).map((c) => c.text),
    ])
      assert.ok(text.length <= 300)
  }
  const thrown = await run('<script>throw new Error("private-error")</script>')
  assert.ok(thrown.ok)
  assert.match(thrown.diagnostics?.errors[0] ?? '', /private-error/)
  assert.equal(thrown.diagnostics?.counts.errors, 1)
  const popup = await run('<script>window.open("about:blank")</script>')
  assert.equal(popup.diagnostics?.redirect?.by, 'popup')
  // Same-site chunks with a query replay by path and normalized query. A chunk loaded
  // at runtime that was not supplied is named for a second pass.
  const chunk = await run('<script src="/chunk.js?v=1"></script>', {
    scripts: [{ path: '/chunk.js?v=1', source: 'document.title="Chunk"' }],
  })
  assert.ok(chunk.ok && chunk.html.includes('<title>Chunk</title>'))
  const lazy = await run(
    '<script>const s=document.createElement("script");s.src="/lazy.js?x=2#a";document.head.append(s)</script>',
  )
  assert.ok(lazy.ok)
  assert.deepEqual(lazy.diagnostics?.wanted, ['/lazy.js?x=2'])
  const missing = await run('<script src="/missing.mjs"></script>')
  assert.deepEqual(missing.diagnostics?.wanted, ['/missing.mjs'])
  // A foreign script is never wanted, it stays an unserved request.
  const foreign = await run('<script src="https://tracker.auditfixture/t.js"></script>')
  assert.ok(foreign.ok && foreign.diagnostics?.wanted === undefined)
  const moved = await run('<script>location.href="/elsewhere?token=secret"</script>')
  assert.ok(!moved.ok && moved.reason === 'unsupported')
  assert.deepEqual(moved.diagnostics?.redirect, { to: origin + '/elsewhere', by: 'navigation' })
  const fetched = await run('<script>fetch("/api/data?key=1").catch(()=>{})</script>')
  assert.ok(fetched.ok)
  assert.deepEqual(fetched.diagnostics?.requests[0], {
    url: origin + '/api/data',
    type: 'connect-src',
    reason: 'policy',
  })
  // A ticker never settles: the soft deadline returns the current DOM instead of an error.
  const timed = await run('<script>setInterval(()=>document.title=Date.now(),25)</script>')
  assert.ok(timed.ok && timed.settled === 'deadline' && /<title>\d+<\/title>/.test(timed.html))
  assert.ok((timed.diagnostics?.renderMs ?? 0) >= 2900)
  const quiet = await run('<script>document.title="Quiet"</script>')
  assert.ok(quiet.ok && quiet.settled === 'quiet')
  // A deferred script can finish after a long pause in parsing. The quiet window
  // must still include the DOM update scheduled just before DOMContentLoaded.
  const late = await run('<main></main><script defer src="/late.js"></script>', {
    scripts: [
      {
        path: '/late.js',
        source: `
          const stop = performance.now() + 350
          while (performance.now() < stop) {}
          setTimeout(() => {
            const main = document.querySelector('main')
            for (let i=1;i<=4;i++) main.insertAdjacentHTML('beforeend', '<a href="/lazy/'+i+'">'+i+'</a>')
          }, 100)
        `,
      },
    ],
  })
  assert.ok(late.ok && late.settled === 'quiet')
  assert.equal(late.html.match(/<a href="\/lazy\//g)?.length, 4)
  const recovery = await run('<script>document.title="New page"</script>')
  assert.ok(recovery.ok && recovery.html.includes('<title>New page</title>'))
  assert.equal(browser.contexts().length, 0)
  assert.equal(stalled.mock.callCount(), 0)
})

await test('a browser call that never settles stops the service after the render watchdog', async (t) => {
  // A stub replaces Chromium so mocked timers never reach a Playwright connection.
  const hung = new Promise<never>(() => undefined)
  let entered!: () => void
  const rendering = new Promise<void>((resolve) => (entered = resolve))
  const browser = {
    isConnected: () => true,
    newContext: () => {
      entered()
      return hung
    },
  }
  const socket = address()
  const stalled = t.mock.fn()
  const stub = { ...browser, close: () => Promise.resolve(), once: () => stub }
  const server = await serve(socket, pool(stub, stalled))
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  // Only this process's setTimeout is mocked and the mock ends with this test.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const body = JSON.stringify({ origin, path: '/', html: '<p>Stall</p>', scripts: [] })
  const req = request({
    socketPath: socket,
    method: 'POST',
    path: '/render',
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
  })
  req.on('error', () => undefined)
  req.end(body)
  await rendering
  t.mock.timers.tick(renderTimeoutMs + 2999)
  assert.equal(stalled.mock.callCount(), 0)
  t.mock.timers.tick(1)
  assert.equal(stalled.mock.callCount(), 1)
})

await test('the renderer self-check rejects a browser that cannot render', async () => {
  const browser = await chromium.launch()
  await browser.close()
  await assert.rejects(verifyRenderer(browser))
})

await test('the renderer self-check retries only one timeout in a fresh context', async (t) => {
  const real = await chromium.launch()
  t.after(() => real.close())
  // A fresh real context fails its page call so no test waits for the real deadline.
  const failing = async (options: BrowserContextOptions | undefined, error: Error) => {
    const context = await real.newContext(options)
    t.mock.method(context, 'newPage', () => Promise.reject(error))
    return context
  }
  const slow = () => new errors.TimeoutError('cold start')
  const check = async (
    plan: (call: number, options?: BrowserContextOptions) => Promise<BrowserContext>,
  ) => {
    let calls = 0
    const browser = { newContext: (options?: BrowserContextOptions) => plan(++calls, options) }
    const outcome = await verifyRenderer(browser).then(
      () => 'ok',
      () => 'rejected',
    )
    return [outcome, calls]
  }
  // A cold first attempt times out and the second fresh context renders the probe.
  assert.deepEqual(
    await check((call, options) => (call === 1 ? failing(options, slow()) : real.newContext(options))),
    ['ok', 2],
  )
  // A second timeout ends the self-check without a third attempt.
  assert.deepEqual(await check((_, options) => failing(options, slow())), ['rejected', 2])
  // Other render failures and context creation errors are never repeated.
  assert.deepEqual(await check((_, options) => failing(options, new Error('crashed'))), ['rejected', 1])
  assert.deepEqual(await check(() => Promise.reject(new Error('closed'))), ['rejected', 1])
  assert.equal(real.contexts().length, 0)
})

await test('scripts travel once per run scope, stay apart between runs and are checked by hash', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const socket = address()
  const server = await serve(socket, pool(browser, assert.fail))
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const source = 'document.body.insertAdjacentHTML("beforeend","<h1>Cached</h1>")'
  const hash = sha256(source)
  const page = { origin, path: '/', html: '<body><script src="/app.js"></script>' }
  const scope = 'a'.repeat(24)
  const full = await post(socket, {
    ...page,
    scope,
    scripts: [{ path: '/app.js', source, sha256: hash }],
  })
  assert.equal(full.status, 200)
  const reference = await post(socket, { ...page, scope, scripts: [{ path: '/app.js', sha256: hash }] })
  const result = RenderResult.parse(JSON.parse(reference.body))
  assert.ok(result.ok && result.html.includes('<h1>Cached</h1>'))
  // Another run never resolves this hash, even for the same site.
  const foreign = await post(socket, {
    ...page,
    scope: 'b'.repeat(24),
    scripts: [{ path: '/app.js', sha256: hash }],
  })
  assert.equal(foreign.status, 409)
  assert.deepEqual(JSON.parse(foreign.body), { missing: [hash] })
  const forged = await post(socket, {
    ...page,
    scope,
    scripts: [{ path: '/app.js', source: 'evil()', sha256: hash }],
  })
  assert.equal(forged.status, 400)
  const unscoped = await post(socket, { ...page, scripts: [{ path: '/app.js', sha256: hash }] })
  assert.equal(unscoped.status, 400)
  // The worker client resends sources after a miss and then sends hashes only.
  const client = localRenderer(socket)
  const scoped = { ...page, scope: 'c'.repeat(24), scripts: [{ path: '/app.js', source }] }
  for (let i = 0; i < 2; i++) {
    const again = await client.render(scoped, signal())
    assert.ok(again.ok && again.html.includes('<h1>Cached</h1>'))
  }
})

await test('a crashing tab fails alone while other tabs render, and a full queue answers 429', async (t) => {
  const browser = await launchBrowser(undefined, 64)
  t.after(() => browser.close())
  const socket = address()
  const value = new RenderPool(
    () => launchBrowser(undefined, 64),
    { ...poolOptions({}, 4), slots: 2, queue: 1, scopeQueue: 1 },
    assert.fail,
    ownMemory,
  )
  value.adopt(browser)
  const server = await serve(socket, value)
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    await value.close()
  })
  const client = localRenderer(socket)
  const crash = client.render(
    {
      origin,
      path: '/',
      html: '<script>const a=[];for(;;)a.push(new Array(1e6).fill(1))</script>',
      scripts: [],
    },
    signal(),
  )
  const fine = client.render({ origin, path: '/', html: '<title>Fine</title>', scripts: [] }, signal())
  const [crashed, rendered] = await Promise.all([crash, fine])
  assert.equal(crashed.ok, false)
  assert.ok(rendered.ok && rendered.html.includes('Fine'))
  // Two running pages and one waiting page fill this pool, the fourth is refused.
  const slow = '<script>setInterval(()=>document.title=Date.now(),25)</script>'
  const held = [1, 2, 3].map(() => post(socket, { origin, path: '/', html: slow, scripts: [] }))
  const deadline = signal()
  while (value.metrics().active !== 2 || value.metrics().queued !== 1) {
    await delay(10, undefined, { signal: deadline })
  }
  const refused = await post(socket, { origin, path: '/', html: slow, scripts: [] })
  assert.equal(refused.status, 429)
  assert.ok(Number(refused.headers['retry-after']) >= 1)
  assert.deepEqual(
    (await Promise.all(held)).map((r) => r.status),
    [200, 200, 200],
  )
  const metrics = await new Promise<string>((resolve) =>
    request({ socketPath: socket, path: '/metrics' }, (res) => {
      let text = ''
      res.on('data', (c: Buffer) => (text += c.toString()))
      res.on('end', () => resolve(text))
    }).end(),
  )
  const parsed = JSON.parse(metrics) as { rendered: number; failed: number; rejected: number }
  assert.deepEqual([parsed.rendered, parsed.failed, parsed.rejected], [4, 1, 1])
})
