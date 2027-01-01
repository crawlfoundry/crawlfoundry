import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { getEventListeners } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { RenderSummary, type CrawlData } from '@crawlfoundry/contracts/evidence'
import { HttpsBinding, type FetchPage, type Fetched } from '@crawlfoundry/contracts/fetch'
import type {
  RenderBusy,
  RenderDiagnostics,
  RenderInput,
  RenderResult,
  Renderer,
} from '@crawlfoundry/contracts/render'
import { collect } from '@crawlfoundry/core/worker'
import { RenderDenied, renderCrawl, scriptSupply } from '../../apps/worker/src/render-crawl.ts'
import { localRenderer } from '../../apps/worker/src/render-client.ts'
import { samples } from '../../apps/worker/src/sample.ts'
import { AuditJobInput } from '@crawlfoundry/contracts/audit'

// A local corpus of pages that are hard to render, served by a fake gateway and a fake
// renderer. The renderer applies what the page's scripts would do.
const origin = 'https://corpus.auditfixture'
const text = (n: number) => '<p>' + 'Inhalt '.repeat(n) + '</p>'
const shell = (extra = '') =>
  '<html><head><title>App</title></head><body><div id="root"></div>' +
  '<script src="/app.js?v=3"></script><script src="https://tracker.auditfixture/t.js"></script>' +
  extra +
  '</body></html>'
const page = (title: string, body: string, head = '') =>
  `<html><head><title>${title}</title>${head}</head><body><header class="top"><nav class="menu"><a href="/">Start</a></nav></header>` +
  `<main class="content"><article class="entry"><h1>${title}</h1>${body}</article></main>` +
  `<footer class="bottom"><div class="legal"></div></footer><script src="/site.js"></script></body></html>`
const home =
  '<html><head><title>Start</title></head><body><main><h1>Start</h1>' +
  text(300) +
  Array.from({ length: 6 }, (_, i) => `<a href="/blog/a${i}">a</a>`).join('') +
  Array.from({ length: 6 }, (_, i) => `<a href="/app/${i}">x</a>`).join('') +
  '<a href="/noindex-js">n</a><a href="/canonical-js">c</a><a href="/lazy">l</a>' +
  '<a href="/endless">e</a><a href="/blocked">b</a><a href="/hydrate">h</a>' +
  '<a href="/docs/one">d</a><a href="/docs/two">d</a><a href="/docs/three">d</a>' +
  '</main></body></html>'
const site: Record<string, string> = {
  '/': home,
  ...Object.fromEntries(
    Array.from({ length: 6 }, (_, i) => ['/blog/a' + i, page('Artikel ' + i, text(250 + i))]),
  ),
  ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => ['/app/' + i, shell()])),
  '/noindex-js': page('Noindex', text(250)),
  '/canonical-js': page('Canonical', text(250)),
  '/lazy': page('Lazy', text(250)),
  '/endless': page('Endless', text(250)),
  '/blocked': page('Blocked', text(250), '<script src="/vendor/blocked.js"></script>'),
  '/hydrate': page('Hydrate', text(250)),
  '/docs/one': page('Docs', text(250)),
  '/docs/two': page('Docs', text(250)),
  '/docs/three': page('Docs', text(250)),
}
const scripts: Record<string, string> = {
  '/app.js?v=3': 'render()',
  '/site.js': 'enhance()',
  '/chunk.js?v=1': 'links()',
}
const ok = (path: string, html: string): Fetched => ({ ok: true, status: 200, redirects: 0, path, html })
function gateway(options: { deny?: boolean } = {}) {
  const requests: string[] = []
  const fetch: FetchPage = (job) => Promise.resolve(serve(job))
  const serve = (job: Parameters<FetchPage>[0]): Fetched => {
    requests.push((job.resource ?? 'page') + ' ' + job.path)
    if (job.resource === 'script') {
      if (options.deny) return { ok: false, reason: 'denied' }
      if (job.path.startsWith('/vendor/')) return { ok: false, reason: 'robots' }
      const source = scripts[job.path]
      return source === undefined ? { ok: false, reason: 'unsupported' } : ok(job.path, source)
    }
    const html = site[job.path]
    return html ? ok(job.path, html) : { ok: false, reason: 'unsupported' }
  }
  return { fetch, requests }
}
const diagnostics = (patch: Partial<RenderDiagnostics> = {}): RenderDiagnostics => ({
  responseMs: 5,
  renderMs: 10,
  console: [],
  errors: [],
  requests: [],
  counts: { console: 0, errors: 0, requests: 0 },
  ...patch,
})
function renderer(options: { busy?: number } = {}) {
  const calls: RenderInput[] = []
  let busy = options.busy ?? 0
  const render = (input: RenderInput) => Promise.resolve(answer(input))
  const answer = (input: RenderInput): RenderResult | RenderBusy => {
    if (busy > 0) {
      busy--
      return { ok: false, reason: 'busy', retryAfter: 0 }
    }
    calls.push(input)
    const has = (path: string) => input.scripts.some((s) => s.path === path)
    let html = input.html
    if (has('/app.js?v=3'))
      html = html.replace(
        '<div id="root"></div>',
        '<div id="root"><h1>Produkt</h1>' +
          text(300) +
          '<a href="/app/9">x</a><a href="/hidden">x</a><a href="/blog/a1">x</a></div>',
      )
    if (input.path === '/noindex-js')
      html = html.replace('</head>', '<meta name="robots" content="noindex"></head>')
    if (input.path === '/canonical-js')
      html = html.replace('</head>', '<link rel="canonical" href="/blog/a0"></head>')
    if (input.path === '/lazy' && !has('/chunk.js?v=1'))
      return { ok: true, html, diagnostics: diagnostics({ wanted: ['/chunk.js?v=1'] }) }
    if (input.path === '/lazy')
      html = html.replace('</main>', '<a href="/l1">1</a><a href="/l2">2</a><a href="/l3">3</a></main>')
    if (input.path === '/endless')
      return { ok: true, html, settled: 'deadline', diagnostics: diagnostics() }
    if (input.path === '/hydrate')
      return {
        ok: true,
        html,
        diagnostics: diagnostics({
          console: [{ level: 'error', text: 'Hydration failed', hydration: true }],
          errors: ['TypeError: x is undefined'],
          counts: { console: 1, errors: 1, requests: 0 },
        }),
      }
    return { ok: true, html, settled: 'quiet', diagnostics: diagnostics() }
  }
  const value: Renderer = {
    ready: () => Promise.resolve(true),
    render: render as Renderer['render'],
  }
  return { value, calls }
}

async function run(
  mode: 'auto' | 'all',
  options: { busy?: number; pageLimit?: number; deny?: boolean } = {},
) {
  const net = gateway(options)
  const r = renderer(options)
  const signal = AbortSignal.timeout(20_000)
  const rendering = renderCrawl({
    origin,
    run: 'run-1',
    mode,
    pageLimit: options.pageLimit ?? 100,
    renderer: r.value,
    fetch: net.fetch,
    signal,
    parallel: 2,
  })
  const result = await collect(origin, 'run-1', 100, rendering.page, signal)
  assert.ok(result.ok)
  const done = await rendering.finish(result.details)
  return { ...done, raw: result.details, net, r }
}
const facts = (details: CrawlData, path: string) => details.pages.find((p) => p.path === path)?.facts

await test('auto renders samples, app shells and differing templates and stores only differences', async () => {
  const { details, summary, raw, net, r } = await run('auto')
  RenderSummary.parse(summary)
  assert.equal(summary.state, 'complete')
  assert.equal(summary.pages, details.pages.length)
  // App shells render at once: content and links exist only after JavaScript.
  const app = facts(details, '/app/0')
  assert.equal(app?.render?.why, 'quick')
  assert.ok((app?.render?.words ?? 0) > 250)
  assert.ok(
    details.pages
      .find((p) => p.path === '/app/0')
      ?.issues.some((i) => i.rule === 'rendered_content_delta'),
  )
  assert.ok(
    details.pages
      .find((p) => p.path === '/app/0')
      ?.issues.some((i) => i.rule === 'rendered_links_delta'),
  )
  // A link only the rendered DOM holds and the crawl never saw counts as unknown.
  assert.equal(app?.render?.unknown, 2)
  // The raw facts stay those of the HTML response.
  assert.deepEqual(facts(raw, '/app/0')?.content, app?.content)
  // The tracker script is foreign and never requested, the chunk query is kept.
  assert.ok(!net.requests.some((x) => x.includes('tracker')))
  assert.ok(net.requests.includes('script /app.js?v=3'))
  // Each script is fetched once per run.
  assert.equal(net.requests.filter((x) => x === 'script /app.js?v=3').length, 1)
  // Equal articles keep the raw HTML after their samples.
  const blog = summary.list.find((g) => g.pattern === '/blog/*')
  assert.equal(blog?.decision, 'html')
  assert.ok((blog?.rendered ?? 0) >= 3)
  assert.ok(r.calls.length < details.pages.length + 2)
})

await test('all renders every page: noindex, canonical, lazy chunks, endless scripts, errors, robots', async () => {
  const { details, summary, net } = await run('all')
  assert.equal(summary.mode, 'all')
  assert.equal(summary.rendered, summary.pages)
  const rules = (path: string) =>
    details.pages.find((p) => p.path === path)?.issues.map((i) => i.rule) ?? []
  assert.equal(facts(details, '/noindex-js')?.render?.noindex, true)
  assert.ok(rules('/noindex-js').includes('rendered_metadata_delta'))
  assert.equal(facts(details, '/canonical-js')?.render?.canonicalPath, '/blog/a0')
  assert.ok(rules('/canonical-js').includes('rendered_metadata_delta'))
  // The chunk the page asked for is fetched through the gateway and rendered again.
  assert.ok(net.requests.includes('script /chunk.js?v=1'))
  assert.equal(facts(details, '/lazy')?.render?.added, 3)
  assert.ok(rules('/lazy').includes('rendered_links_delta'))
  assert.equal(facts(details, '/endless')?.render?.deadline, true)
  assert.equal(facts(details, '/hydrate')?.render?.errors, 1)
  assert.equal(facts(details, '/hydrate')?.render?.hydration, 1)
  assert.ok(rules('/hydrate').includes('render_script_error'))
  // robots.txt blocks a script the page needs: a finding, not a failed page.
  assert.equal(facts(details, '/blocked')?.render?.blocked, 1)
  assert.deepEqual(facts(details, '/blocked')?.render?.blockedPaths, ['/vendor/blocked.js'])
  assert.equal(facts(details, '/blocked')?.render?.failure, undefined)
  assert.ok(rules('/blocked').includes('render_resource_blocked'))
  // An equal page carries why it was rendered and its size before and after scripts.
  assert.deepEqual(Object.keys(facts(details, '/blog/a0')?.render ?? {}).toSorted(), [
    'elements',
    'ms',
    'rawElements',
    'why',
  ])
})

await test('only required scripts count as blocked even when a previous page requested them', async () => {
  const net = gateway()
  const supply = scriptSupply(origin, 'scripts', net.fetch, AbortSignal.timeout(8000))
  const path = '/vendor/blocked.js'
  supply.learn([path])
  assert.deepEqual((await supply.scripts(home, '/')).blocked, [])
  assert.deepEqual((await supply.scripts(home, '/', [path])).blocked, [path])
  const script = '<script src="/vendor/blocked.js"></script>'
  assert.deepEqual((await supply.scripts(script, '/')).blocked, [path])
  assert.deepEqual(net.requests, ['script ' + path])
})

await test('a dynamically requested blocked script remains visible with or without a second render', async () => {
  for (const retry of [false, true]) {
    const signal = AbortSignal.timeout(8000)
    const net = gateway()
    let calls = 0
    const render = (input: RenderInput): Promise<RenderResult> => {
      calls++
      if (retry && calls === 1)
        return Promise.resolve({
          ok: true,
          html: input.html,
          diagnostics: diagnostics({
            wanted: ['/vendor/blocked.js', '/chunk.js?v=1'],
            counts: { console: 0, errors: 1, requests: 2 },
          }),
        })
      if (retry)
        return Promise.resolve({
          ok: false,
          reason: 'timeout',
          diagnostics: diagnostics({ counts: { console: 0, errors: 0, requests: 1 } }),
        })
      return Promise.resolve({
        ok: true,
        html: input.html,
        settled: 'quiet',
        diagnostics: diagnostics({ wanted: ['/vendor/blocked.js'] }),
      })
    }
    const rendering = renderCrawl({
      origin,
      run: 'dynamic',
      mode: 'all',
      pageLimit: 1,
      renderer: { ready: () => Promise.resolve(true), render },
      fetch: net.fetch,
      signal,
    })
    const run = await collect(origin, 'dynamic', 1, rendering.page, signal)
    assert.ok(run.ok)
    const { details } = await rendering.finish(run.details)
    const first = details.pages[0]
    assert.equal(calls, retry ? 2 : 1)
    assert.deepEqual(first?.facts?.render?.blockedPaths, ['/vendor/blocked.js'])
    assert.ok(first?.issues.some((issue) => issue.rule === 'render_resource_blocked'))
    if (retry) {
      assert.equal(first.facts?.render?.failure, 'timeout')
      assert.equal(first.facts?.render?.errors, 1)
      assert.ok(first.issues.some((issue) => issue.rule === 'render_script_error'))
    }
  }
})

await test('a full renderer slows the run instead of failing it', async () => {
  const { summary } = await run('all', { busy: 5 })
  assert.equal(summary.state, 'complete')
  assert.equal(summary.failed, 0)
})

await test('the page budget ends rendering and marks the run as partly rendered', async () => {
  const { summary, details } = await run('all', { pageLimit: 4 })
  assert.equal(summary.state, 'partial')
  assert.equal(summary.stop, 'pages')
  assert.equal(summary.rendered, 4)
  assert.equal(summary.skipped, details.pages.length - 4)
  RenderSummary.parse(summary)
})

await test('a document larger than the renderer accepts keeps its HTML as oversize', async () => {
  const big = page('Groß', text(80_000))
  const fetch: FetchPage = (job) => Promise.resolve(ok(job.path, job.path === '/' ? big : ''))
  const signal = AbortSignal.timeout(20_000)
  const rendering = renderCrawl({
    origin,
    run: 'big',
    mode: 'all',
    pageLimit: 10,
    renderer: renderer().value,
    fetch,
    signal,
  })
  const result = await collect(origin, 'big', 1, rendering.page, signal, { mode: 'list', urls: ['/'] })
  assert.ok(result.ok)
  const { details, summary } = await rendering.finish(result.details)
  assert.equal(facts(details, '/')?.render?.failure, 'oversize')
  assert.equal(summary.failed, 1)
})

await test('a revoked approval stops the run instead of rendering on', async () => {
  await assert.rejects(run('auto', { deny: true }), RenderDenied)
})

await test('the render client answers busy after its patience instead of failing', async (t) => {
  const socket =
    process.platform === 'win32'
      ? String.raw`\\.\pipe\cf-render-` + randomUUID()
      : join(tmpdir(), 'render-' + randomUUID() + '.sock')
  let refused = 0
  const server = createServer((req, res) => {
    req.resume()
    refused++
    res.writeHead(429, { 'retry-after': '1' }).end()
  })
  await new Promise<void>((resolve) => server.listen(socket, resolve))
  t.after(() => server.close())
  const client = localRenderer(socket)
  const input = { origin, path: '/', html: '<p>x</p>', scripts: [] }
  const started = Date.now()
  const combined = t.mock.method(AbortSignal, 'any')
  const reply = await client.render(input, AbortSignal.timeout(10_000), 1500)
  assert.deepEqual(reply, { ok: false, reason: 'busy', retryAfter: 1 })
  assert.ok(Date.now() - started < 4000)
  assert.ok(refused >= 1)
  const patience = combined.mock.calls[0]?.result
  assert.ok(patience instanceof AbortSignal)
  assert.equal(getEventListeners(patience, 'abort').length, 0)
})

const sampleTarget = {
  ...HttpsBinding.parse({
    organizationId: randomUUID(),
    workspaceId: randomUUID(),
    approvalId: randomUUID(),
  }),
  publicApprovalId: randomUUID(),
  approvalId: null,
  domain: 'corpus.auditfixture',
  origin,
  accessRevision: 'd'.repeat(64),
  sampleTitle: null,
  sampleDescription: null,
}
await test('a confirmed site crawl renders by default, off keeps HTML, and others never render', async () => {
  const permit = () => Promise.resolve(true)
  type Target = Parameters<ReturnType<typeof samples>['run']>[3]
  const crawl = async (input: AuditJobInput, target: Target = sampleTarget) => {
    const r = renderer()
    const receipt = await samples(undefined, gateway().fetch, r.value).run(
      randomUUID(),
      input,
      AbortSignal.timeout(20_000),
      target,
      permit,
    )
    return { receipt, calls: r.calls.length }
  }
  const auto = await crawl({ mode: 'http', pageLimit: 40 })
  assert.ok(auto.receipt && 'render' in auto.receipt && auto.receipt.render)
  assert.equal(auto.receipt.render.mode, 'auto')
  assert.ok(auto.calls > 0)
  assert.ok(auto.receipt.details?.pages.some((p) => p.facts?.render))
  // The pages keep the raw HTML source, only the differences are added.
  assert.equal(auto.receipt.details?.rendering, undefined)
  const off = await crawl({ mode: 'http', pageLimit: 40, rendering: 'off' })
  assert.ok(off.receipt && !('render' in off.receipt))
  assert.equal(off.calls, 0)
  // A run that is not a confirmed public crawl never renders and refuses the choice.
  const foreign = { ...sampleTarget, publicApprovalId: null }
  const unconfirmed = await crawl({ mode: 'http', pageLimit: 5, rendering: 'all' }, foreign)
  assert.equal(unconfirmed.calls, 0)
  assert.ok(unconfirmed.receipt && 'failure' in unconfirmed.receipt)
  assert.ok(
    !AuditJobInput.safeParse({ mode: 'http', pageLimit: 5, rendering: 'all', render: true }).success,
  )
  assert.ok(!AuditJobInput.safeParse({ mode: 'sample', pageLimit: 5, rendering: 'off' }).success)
  assert.ok(!AuditJobInput.safeParse({ mode: 'http', pageLimit: 5, rendering: 'auto' }).success)
})

await test('80 delivered elements and 3,000 after scripts need a settled browser', async () => {
  const tree = (count: number) =>
    '<html><head></head><body>' + '<div></div>'.repeat(count - 3) + '</body></html>'
  for (const settled of ['quiet', 'deadline'] as const) {
    const signal = new AbortController().signal
    const fetch: FetchPage = (job) => Promise.resolve(ok(job.path, tree(80)))
    const rendering = renderCrawl({
      origin,
      run: 'dom',
      mode: 'all',
      pageLimit: 10,
      fetch,
      signal,
      renderer: {
        ready: () => Promise.resolve(true),
        render: () =>
          Promise.resolve({ ok: true as const, html: tree(3000), settled, diagnostics: diagnostics() }),
      },
    })
    const result = await collect(origin, 'dom', 1, rendering.page, signal)
    assert.ok(result.ok)
    const { details } = await rendering.finish(result.details)
    const page = details.pages[0]
    assert.equal(page?.facts?.render?.rawElements, settled === 'quiet' ? 80 : undefined)
    assert.equal(page?.facts?.render?.elements, settled === 'quiet' ? 3000 : undefined)
    assert.equal(
      page?.issues.some((i) => i.rule === 'dom_large'),
      settled === 'quiet',
    )
  }
})
