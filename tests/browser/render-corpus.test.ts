import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { serve } from '@crawlfoundry/renderer/service'
import { verifyRenderer } from '@crawlfoundry/renderer/browser'
import { poolOptions, RenderPool } from '@crawlfoundry/renderer/pool'
import { localRenderer } from '@crawlfoundry/worker/render-client'
import { renderCrawl } from '@crawlfoundry/worker/render-crawl'
import { collect } from '@crawlfoundry/core/worker'
import { RenderSummary, type CrawlData } from '@crawlfoundry/contracts/evidence'
import type { FetchPage, Fetched } from '@crawlfoundry/contracts/fetch'

// Rule set 11 against a real browser: a local corpus of pages that are hard to render,
// served by a fake gateway. Real scripts run in the networkless replay.
const origin = 'https://corpus.auditfixture'
const address = () =>
  process.platform === 'win32'
    ? String.raw`\\.\pipe\cf-render-${randomUUID()}`
    : join(tmpdir(), 'render-' + randomUUID() + '.sock')
const words = (n: number, word = 'Inhalt') => '<p>' + (word + ' ').repeat(n) + '</p>'
const layout = (title: string, body: string, head = '', tail = '') =>
  `<!doctype html><html lang="de"><head><title>${title}</title>${head}</head><body>` +
  `<header class="top"><nav class="menu"><a href="/">Start</a><a href="/blog/a0">Blog</a></nav></header>` +
  `<main class="content"><article class="entry"><h1>${title}</h1>${body}</article></main>` +
  `<footer class="bottom"><div class="legal"><a href="/impressum">Impressum</a></div></footer>${tail}</body></html>`
const product = (n: number, html: string) =>
  `<!doctype html><html lang="de"><head><title>Produkt ${n}</title></head><body><div class="shop"><div class="bar"><form class="find"><input></form></div>` +
  `<section class="grid"><div class="tile"><figure class="pic"></figure><h1>Produkt ${n}</h1>${html}</div></section></div></body></html>`
const site: Record<string, string> = {
  '/': layout(
    'Start',
    words(300) +
      [
        '/csr',
        '/ssr',
        '/noindex-js',
        '/canonical-js',
        '/lazy-links',
        '/endless',
        '/third-party',
        '/chunks',
        ...Array.from({ length: 8 }, (_, i) => '/blog/a' + i),
        ...Array.from({ length: 4 }, (_, i) => '/p' + i),
      ]
        .map((path) => `<a href="${path}">${path}</a>`)
        .join(''),
  ),
  '/impressum': layout('Impressum', words(200)),
  // Pure client rendering: an empty root that a bundle fills.
  '/csr':
    '<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/assets/app.js?v=7"></script></body></html>',
  // Server rendered with hydration: the DOM stays equal, hydration logs a warning.
  '/ssr': layout('SSR', words(260), '', '<script src="/assets/hydrate.js"></script>'),
  '/noindex-js': layout('Noindex', words(260), '', '<script src="/assets/noindex.js"></script>'),
  '/canonical-js': layout('Canonical', words(260), '', '<script src="/assets/canonical.js"></script>'),
  '/lazy-links': layout('Lazy', words(260), '', '<script src="/assets/lazy.js"></script>'),
  '/endless': layout('Endless', words(260), '', '<script src="/assets/ticker.js"></script>'),
  '/third-party': layout(
    'Third party',
    words(260),
    '',
    '<script src="https://ads.tracker.auditfixture/ad.js"></script><script src="/assets/site.js"></script>',
  ),
  '/chunks': layout('Chunks', words(260), '', '<script src="/assets/loader.js"></script>'),
  // One template with one deviating page.
  ...Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [
      '/blog/a' + i,
      layout(
        'Artikel ' + i,
        words(250 + i),
        '',
        i === 6 ? '<script src="/assets/odd.js"></script>' : '',
      ),
    ]),
  ),
  // Two templates under one path pattern: articles and products.
  ...Object.fromEntries(
    Array.from({ length: 4 }, (_, i) => [
      '/p' + i,
      i % 2
        ? layout('Seite ' + i, words(250))
        : product(i, '<div id="specs"></div><script src="/assets/specs.js"></script>'),
    ]),
  ),
}
const lots = (n: number) => `'${'Text '.repeat(n)}'`
const scripts: Record<string, string> = {
  '/assets/app.js?v=7': `document.getElementById('root').innerHTML='<h1>Shop</h1><p>'+${lots(300)}+'</p><a href="/csr/a">a</a><a href="/csr/b">b</a><a href="/csr/c">c</a>'`,
  '/assets/hydrate.js': `console.error('Warning: Text content did not match. Server: "a" Client: "b"')`,
  '/assets/noindex.js': `const m=document.createElement('meta');m.name='robots';m.content='noindex';document.head.append(m)`,
  '/assets/canonical.js': `const l=document.createElement('link');l.rel='canonical';l.href='/blog/a0';document.head.append(l)`,
  '/assets/lazy.js': `setTimeout(()=>{document.querySelector('main').insertAdjacentHTML('beforeend','<a href="/l1">1</a><a href="/l2">2</a><a href="/l3">3</a><a href="/l4">4</a>')},100)`,
  '/assets/ticker.js': `setInterval(()=>{document.title='Tick '+Date.now()},20)`,
  '/assets/site.js': `document.querySelector('h1').dataset.ready='1'`,
  '/assets/loader.js': `const s=document.createElement('script');s.src='/assets/chunk.js?h=abc';document.head.append(s)`,
  '/assets/chunk.js?h=abc': `document.querySelector('main').insertAdjacentHTML('beforeend','<a href="/c1">1</a><a href="/c2">2</a><a href="/c3">3</a>'+${lots(200)})`,
  '/assets/odd.js': `document.querySelector('main').insertAdjacentHTML('beforeend','<p>'+${lots(400)}+'</p>')`,
  '/assets/specs.js': `document.getElementById('specs').innerHTML='<p>'+${lots(300)}+'</p><a href="/s1">1</a><a href="/s2">2</a><a href="/s3">3</a>'`,
}
const ok = (path: string, html: string): Fetched => ({ ok: true, status: 200, redirects: 0, path, html })
const fetch: FetchPage = (job) => {
  if (job.resource === 'script') {
    const source = scripts[job.path]
    return Promise.resolve(
      source === undefined ? { ok: false, reason: 'unsupported' } : ok(job.path, source),
    )
  }
  const html = site[job.path]
  return Promise.resolve(html ? ok(job.path, html) : { ok: false, reason: 'unsupported' })
}

await test('the hard page corpus renders in a real browser: decisions, findings and the summary', async (t) => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  await verifyRenderer(browser)
  const socket = address()
  const pool = new RenderPool(
    () => Promise.resolve(browser),
    { ...poolOptions({}, 4), slots: 3 },
    () => undefined,
    // Other tests fill the memory of the machine.
    () => undefined,
  )
  pool.adopt(browser)
  const server = await serve(socket, pool)
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const renderer = localRenderer(socket)
  const crawl = async (mode: 'auto' | 'all') => {
    const signal = AbortSignal.timeout(120_000)
    const rendering = renderCrawl({
      origin,
      run: 'corpus',
      mode,
      pageLimit: 100,
      renderer,
      fetch,
      signal,
      parallel: 3,
    })
    const result = await collect(origin, 'corpus', 100, rendering.page, signal)
    assert.ok(result.ok)
    return rendering.finish(result.details)
  }
  const all = await crawl('all')
  const auto = await crawl('auto')
  const page = (details: CrawlData, path: string) => details.pages.find((p) => p.path === path)
  const rules = (details: CrawlData, path: string) =>
    page(details, path)?.issues.map((i) => i.rule) ?? []
  RenderSummary.parse(all.summary)
  RenderSummary.parse(auto.summary)
  assert.equal(all.summary.failed, 0)
  assert.equal(all.summary.rendered, all.summary.pages)
  // Pure client rendering: content and links only after JavaScript, found by a quick rule.
  assert.equal(page(auto.details, '/csr')?.facts?.render?.why, 'quick')
  assert.ok(rules(auto.details, '/csr').includes('rendered_content_delta'))
  assert.ok(rules(auto.details, '/csr').includes('rendered_links_delta'))
  // Hydration warning without a DOM change.
  assert.equal(page(all.details, '/ssr')?.facts?.render?.hydration, 1)
  assert.ok(rules(all.details, '/ssr').includes('render_script_error'))
  assert.equal(page(all.details, '/noindex-js')?.facts?.render?.noindex, true)
  assert.ok(rules(all.details, '/noindex-js').includes('rendered_metadata_delta'))
  assert.equal(page(all.details, '/canonical-js')?.facts?.render?.canonicalPath, '/blog/a0')
  assert.equal(page(all.details, '/lazy-links')?.facts?.render?.added, 4)
  // A ticker never settles: the soft deadline keeps the DOM, the page is not failed.
  assert.equal(page(all.details, '/endless')?.facts?.render?.deadline, true)
  assert.equal(page(all.details, '/endless')?.facts?.render?.failure, undefined)
  // A foreign ad script is not fetched and does not fail the page.
  assert.equal(page(all.details, '/third-party')?.facts?.render?.failure, undefined)
  // A chunk loaded at runtime with a query is fetched and rendered in a second pass.
  assert.equal(page(all.details, '/chunks')?.facts?.render?.added, 3)
  // Two templates under one pattern: the product template renders, the article does not.
  const products = auto.summary.list.filter((g) => g.pattern === '/*' && g.decision === 'render')
  assert.ok(products.length >= 1)
  assert.ok(rules(auto.details, '/p2').includes('rendered_content_delta'))
  // The single deviating article is found when every page renders.
  assert.ok(rules(all.details, '/blog/a6').includes('rendered_content_delta'))
  const blog = auto.summary.list.find((g) => g.pattern === '/blog/*')
  assert.ok(blog)
  // The blog keeps its HTML unless the control sample hit the deviating article.
  // Then the whole template renders and the article carries its finding in auto too.
  if (blog.decision === 'render') {
    assert.ok(blog.reasons.includes('control'))
    assert.equal(auto.summary.controlHits, 1)
    assert.ok(rules(auto.details, '/blog/a6').includes('rendered_content_delta'))
  } else {
    assert.equal(blog.decision, 'html')
    assert.ok(auto.summary.rendered < all.summary.rendered)
  }
  // Rendered values that equal the raw HTML are not stored. The element counts always are.
  assert.deepEqual(Object.keys(page(all.details, '/impressum')?.facts?.render ?? {}).toSorted(), [
    'elements',
    'ms',
    'rawElements',
    'why',
  ])
})
