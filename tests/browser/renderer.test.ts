import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, errors, type BrowserContext, type BrowserContextOptions } from 'playwright'
import { serve } from '@crawlfoundry/renderer/service'
import { verifyRenderer } from '@crawlfoundry/renderer/browser'
import { localRenderer } from '@crawlfoundry/worker/render-client'
import { samples } from '@crawlfoundry/worker/sample'
import { HttpsBinding } from '@crawlfoundry/contracts/fetch'
import { renderTimeoutMs, type RenderInput } from '@crawlfoundry/contracts/render'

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

await test('the worker measures JavaScript links and headings from offline replay in a fresh browser context', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  await verifyRenderer(browser)
  assert.equal(browser.contexts().length, 0)
  const socket = address()
  const stalled = t.mock.fn()
  const server = await serve(socket, browser, stalled)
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
    assert.equal(result.ok, false, html)
    assert.doesNotMatch(JSON.stringify(result), /private-error/)
  }
  const timed = await run('<script>setInterval(()=>document.title=Date.now(),25)</script>')
  assert.deepEqual(timed, { ok: false, reason: 'timeout' })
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
  const server = await serve(socket, browser, stalled)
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
