import { runLinkLimit } from '@crawlfoundry/contracts/evidence'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { HttpsBinding, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { RenderInput, scriptLimit, type Renderer } from '@crawlfoundry/contracts/render'
import { samples } from '@crawlfoundry/worker/sample'
import { collect, scriptPaths } from '@crawlfoundry/core/worker'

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
const approval = () => Promise.resolve(true)
const document = (path: string, html: string) => ({
  ok: true as const,
  status: 200,
  redirects: 0,
  path,
  html,
})
const input = { mode: 'http', pageLimit: 3, render: true } as const
const signal = () => AbortSignal.timeout(8000)
const call = (fetch: FetchPage, renderer: Renderer, permit = approval) =>
  samples(undefined, fetch, renderer).run(randomUUID(), input, signal(), target, permit)

await test('render messages carry only bounded public document data, without credentials or arbitrary resources', () => {
  const base = { origin, path: '/', html: '<script src="/one.js"></script>', scripts: [] }
  assert.ok(RenderInput.safeParse(base).success)
  const asset = { path: '/valid.js', source: '' }
  for (const patch of [
    { origin: 'https://127.0.0.1' },
    { origin: 'http://internal.test' },
    { cookie: 'abcdef' },
    { path: '/admin' },
    { csp: ['x\r\nCache-Control: public'] },
    { scripts: [asset, asset] },
    { scripts: [{ ...asset, path: 'https://remote.auditfixture/test.js' }] },
    { scripts: [{ ...asset, path: '/js?a=1' }] },
    { scripts: [{ ...asset, source: '🌻'.repeat(1_048_577) }] },
    { scripts: Array.from({ length: 49 }, (_, i) => ({ ...asset, path: '/' + i + '.js' })) },
  ])
    assert.equal(RenderInput.safeParse({ ...base, ...patch }).success, false)
  const plan = (markup: string) => scriptPaths(markup, origin, '/news/')
  assert.deepEqual(
    plan(
      '<base href="/code/"><script type="module" src="boot.mjs"></script><script src="/code/boot.mjs"></script><script type="application/ld+json" src="//ignored.test"></script>',
    ),
    ['/code/boot.mjs'],
  )
  // Rule set 11. Foreign, credential-like and non-script sources are left out, the
  // page still renders. Same-site chunks keep their normalized query.
  for (const src of [
    '//remote.auditfixture/x.js',
    '/app.js?token=hello',
    '/api/test.js',
    '/track',
    'data:application/javascript,test',
  ])
    assert.deepEqual(plan('<script src="' + src + '"></script>'), [])
  assert.deepEqual(plan('<script src="/app.js?v=2&b=1#x"></script>'), ['/app.js?b=1&v=2'])
  assert.ok(RenderInput.safeParse({ ...base, scripts: [{ ...asset, path: '/app.js?b=1&v=2' }] }).success)
  const many = plan(
    Array.from({ length: 60 }, (_, i) => '<script src="/' + i + '.js"></script>').join(''),
  )
  assert.equal(many.length, scriptLimit)
})
await test('a second-page render error rebuilds HTML evidence without mixed pages or a second HTTP request', async () => {
  const calls: string[] = []
  const receipt = await call(
    ({ path }) => {
      calls.push(path)
      return Promise.resolve(document(path, '<title>Static</title><a href="/news">News</a>'))
    },
    {
      ready: approval,
      render: ({ path }) =>
        Promise.resolve(
          path === '/'
            ? { ok: true, html: '<title>JS</title><a href="/news">News</a>' }
            : { ok: false, reason: 'timeout' },
        ),
    },
  )
  assert.ok(receipt && 'details' in receipt && receipt.details)
  assert.equal(receipt.details.rendering, 'fallback')
  assert.equal(receipt.metrics.coverage, 'partial')
  assert.equal(receipt.charge, 0)
  assert.deepEqual(calls, ['/', '/news'])
  for (const page of receipt.details.pages) {
    assert.equal(page.facts?.title, 'Static')
    assert.equal(page.facts?.renderFailure, 'timeout')
  }
})
await test('a redirected document uses one page slot and its alias costs no extra fetch', async () => {
  const calls: string[] = []
  const result = await call(
    ({ path }) => {
      calls.push(path)
      const html = '<title>Home</title><a href="/landing">Home</a><a href="/a">A</a><a href="/b">B</a>'
      return Promise.resolve(
        path === '/' ? { ...document('/landing', html), redirects: 1 } : document(path, html),
      )
    },
    { ready: approval, render: ({ html }) => Promise.resolve({ ok: true, html }) },
  )
  assert.ok(result && 'details' in result && result.details)
  assert.equal(result.details.rendering, 'rendered')
  assert.deepEqual(calls, ['/', '/a', '/b'])
  assert.deepEqual(
    result.details.pages.map((p) => p.path),
    ['/landing', '/a', '/b'],
  )
})
await test('service outage skips scripts and a revoked lease or blocked document never reaches the browser', async () => {
  const calls: string[] = []
  const fetch: FetchPage = ({ path }) => {
    calls.push(path)
    return Promise.resolve(document(path, '<title>Home</title><script src="/client.js"></script>'))
  }
  const offline: Renderer = {
    ready: () => Promise.resolve(false),
    render: () => assert.fail('renderer unavailable'),
  }
  const result = await call(fetch, offline)
  assert.ok(result && 'details' in result && result.details)
  assert.equal(result.details.pages[0]?.facts?.renderFailure, 'unavailable')
  const active = { ...offline, ready: approval }
  let count = 0
  const stop = await call(fetch, active, () => Promise.resolve(++count < 2))
  assert.ok(stop && 'failure' in stop && stop.failure === 'denied')
  const blocked = await call(() => Promise.resolve({ ok: false, reason: 'robots' }), active)
  assert.ok(blocked && 'failure' in blocked && blocked.failure === 'robots')
  assert.deepEqual(calls, ['/', '/'])
})
await test('header directives survive replay and duplicate anchors do not displace a later unique destination', async () => {
  const html = '<a href="/a">A</a>'.repeat(2000) + '<a href="/b">B</a>'
  const result = await collect(
    origin,
    randomUUID(),
    3,
    ({ path }) =>
      Promise.resolve({
        ...document(path, path === '/' ? html : '<title>Page</title>'),
        robots: { noindex: true, nofollow: true },
      }),
    signal(),
  )
  assert.ok(result.ok)
  assert.deepEqual(
    result.details.pages.map((p) => p.path),
    ['/', '/a', '/b'],
  )
  assert.deepEqual(
    result.details.links.map((l) => l.occurrences.length),
    [999, 1],
  )
  assert.equal(result.coverage, 'partial')
  for (const page of result.details.pages) {
    assert.equal(page.facts?.noindex, true)
    assert.equal(page.facts.technical?.nofollow, true)
    assert.ok(page.issues.some((i) => i.rule === 'noindex'))
  }
})

await test('a downstream outage preserves only measured pages while denial and cancellation remain terminal', async () => {
  for (const reason of ['unreachable', 'busy', 'denied', 'interrupted'] as const) {
    const paths: string[] = []
    const result = await collect(
      origin,
      randomUUID(),
      3,
      ({ path }) => {
        paths.push(path)
        return Promise.resolve(
          path === '/'
            ? document(path, '<a href="/news">News</a><a href="/extras">More</a>')
            : { ok: false, reason },
        )
      },
      signal(),
      { retries: [1, 1] },
    )
    if (reason === 'denied' || reason === 'interrupted') {
      assert.deepEqual(paths, ['/', '/news'])
      assert.deepEqual(result, { ok: false, reason })
    } else {
      // An unanswered page is asked twice more, then stored as failed. The run goes on.
      assert.deepEqual(paths, ['/', '/news', '/news', '/news', '/extras', '/extras', '/extras'])
      assert.ok(result.ok)
      assert.equal(result.coverage, 'partial')
      assert.equal(result.details.pages.length, 1)
      assert.deepEqual(result.details.links, [])
      assert.equal(result.crawl.failed, 2)
      assert.deepEqual(result.crawl.failedPages, [
        { path: '/news', reason: 'unreachable' },
        { path: '/extras', reason: 'unreachable' },
      ])
    }
  }
})

await test('sitemaps fill free slots without fabricating links, expanding scope or recursing into further indexes', async () => {
  const paths: string[] = []
  const map = (name: string, locations: string[]) =>
    '<' +
    name +
    ' xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    locations
      .map((item) =>
        name === 'urlset'
          ? '<url><loc>' + item + '</loc></url>'
          : '<sitemap><loc>' + item + '</loc></sitemap>',
      )
      .join('') +
    '</' +
    name +
    '>'
  const fetch: FetchPage = ({ path, resource, device }) => {
    // The http check of rule set 12 (http-probe.ts) is not part of these runs.
    if (resource === 'probe') return Promise.resolve({ ok: false, reason: 'unsupported' })
    // The desktop check of rule set 13 (device-crawl.ts) neither.
    if (device) return Promise.resolve({ ok: false, reason: 'unsupported' })
    paths.push(path)
    assert.equal(
      resource,
      path === '/robots.txt' ? 'robots' : path.endsWith('.xml') ? 'sitemap' : undefined,
    )
    const page = path === '/' ? '<a href="/news">News</a>' : '<title>Page</title>'
    if (path === '/sitemap.xml')
      return Promise.resolve(
        document(
          path,
          map(
            'sitemapindex',
            ['/first.xml', '/other.xml', '/last.xml'].map((p) => origin + p),
          ),
        ),
      )
    if (path === '/first.xml')
      return Promise.resolve(
        document(
          path,
          map('urlset', [
            'https://foreign.auditfixture/neighbour',
            origin + '/admin',
            origin + '/private?token=b',
            origin + '/news',
            origin + '/news',
            origin + '/archive',
            origin + '/extra',
          ]),
        ),
      )
    if (path === '/other.xml')
      return Promise.resolve(document(path, map('sitemapindex', [origin + '/third.xml'])))
    return Promise.resolve(document(path, page))
  }
  const adapter = samples(undefined, fetch)
  const run = (limit: number, use: boolean) =>
    adapter.run(
      randomUUID(),
      { mode: 'http', pageLimit: limit, ...(use && { sitemap: true as const }) },
      signal(),
      target,
      approval,
    )
  const result = await run(3, true)
  assert.ok(result && 'details' in result && result.details)
  // A full first child stops the sitemap reader at the page limit.
  // robots.txt is read first for its Sitemap lines.
  assert.deepEqual(paths, ['/', '/robots.txt', '/sitemap.xml', '/first.xml', '/news', '/archive'])
  assert.equal(result.metrics.coverage, 'partial')
  assert.equal(result.details.pages[0]?.facts?.sitemap, 'limited')
  assert.equal(result.details.pages[2]?.facts?.fromSitemap, true)
  assert.equal(result.details.links.length, 1)
  assert.equal(result.details.links[0]?.to, 1)
  assert.doesNotMatch(JSON.stringify(result), /token=|foreign|<loc>/)
  paths.length = 0
  await run(2, true)
  await run(3, false)
  // Redirects and failures no longer use a page slot, so a full link queue still
  // reads the sitemap while requests remain below twice the page limit.
  assert.deepEqual(paths, ['/', '/robots.txt', '/sitemap.xml', '/first.xml', '/news', '/', '/news'])
  // With free slots the next child is read, but a nested index never.
  paths.length = 0
  await run(5, true)
  assert.ok(paths.includes('/other.xml') && paths.includes('/last.xml'))
  assert.ok(!paths.includes('/third.xml'))
})
await test('bad XML preserves verified HTML and a sitemap is requested only once when rendering fails', async () => {
  const request = { ...input, sitemap: true as const }
  for (const xml of [
    '<!DOCTYPE urlset><urlset/>',
    '<urlset><url><loc>' + origin + '/orphan</loc></url>',
    '<urlset><url><image><loc>' + origin + '/orphan</loc></image></url></urlset>',
    '<urlset>' + '<url>'.repeat(30) + '</url>'.repeat(30) + '</urlset>',
  ]) {
    const paths: string[] = []
    const result = await samples(undefined, ({ path, resource, device }) => {
      // The http check of rule set 12 (http-probe.ts) is not part of these runs.
      if (resource === 'probe') return Promise.resolve({ ok: false, reason: 'unsupported' })
      // The desktop check of rule set 13 (device-crawl.ts) neither.
      if (device) return Promise.resolve({ ok: false, reason: 'unsupported' })
      paths.push(path)
      return Promise.resolve(document(path, resource ? xml : '<title>Valid</title>'))
    }).run(randomUUID(), { mode: 'http', pageLimit: 3, sitemap: true }, signal(), target, approval)
    assert.ok(result && 'details' in result && result.details)
    assert.equal(result.details.pages[0]?.facts?.sitemap, 'unavailable')
    // A links run that checked every linked page stays complete. Without a
    // readable sitemap only its orphan pages remain unassessed.
    assert.equal(result.metrics.coverage, 'complete')
    // Without a readable /sitemap.xml the common index name is tried once.
    assert.deepEqual(paths, ['/', '/robots.txt', '/sitemap.xml', '/sitemap_index.xml'])
  }
  const paths: string[] = []
  const result = await samples(
    undefined,
    ({ path, resource }) => {
      paths.push(path)
      return Promise.resolve(
        document(
          path,
          resource
            ? '<urlset><url><loc>' + origin + '/orphan</loc></url></urlset>'
            : '<title>Static</title>',
        ),
      )
    },
    {
      ready: approval,
      render: ({ path }) =>
        Promise.resolve(
          path === '/' ? { ok: true, html: '<title>JS</title>' } : { ok: false, reason: 'script' },
        ),
    },
  ).run(randomUUID(), request, signal(), target, approval)
  assert.ok(result && 'details' in result && result.details)
  assert.equal(result.details.pages[0]?.facts?.sitemap, 'added')
  assert.equal(result.details.rendering, 'fallback')
  assert.deepEqual(paths, ['/', '/robots.txt', '/sitemap.xml', '/orphan'])
})

await test('one unanswered resource no longer ends network access during a static fallback', async () => {
  const paths: string[] = []
  const result = await call(
    ({ path, resource }) => {
      paths.push(path)
      return Promise.resolve(
        resource
          ? { ok: false, reason: 'unreachable' }
          : document(path, '<script src="/a.js"></script><a href="/next">Next</a>'),
      )
    },
    { ready: approval, render: () => assert.fail() },
  )
  assert.ok(result && 'details' in result && result.details)
  assert.equal(result.details.rendering, 'fallback')
  // Rule set 7: only a series of network failures stops further requests.
  assert.deepEqual(paths, ['/', '/a.js', '/next'])
})

await test('repeated navigation cannot consume the entire link budget before later pages are reached', async () => {
  const menu = '<nav>' + '<a href="/">Same</a>'.repeat(999) + '</nav>'
  // 300 pages with 1,000 links each exceed the run budget of 250,000 links.
  const size = 300
  const paths = ['/', ...Array.from({ length: size - 1 }, (_, n) => '/page' + (n + 1))]
  const result = await collect(
    origin,
    randomUUID(),
    size,
    ({ path }) => {
      const i = paths.indexOf(path)
      const next = paths[(i + 1) % paths.length]
      // The homepage menu reaches every page within the default click depth.
      const nav =
        i === 0 ? '<nav>' + paths.map((p) => '<a href="' + p + '">Page</a>').join('') + '</nav>' : ''
      return Promise.resolve(
        document(path, nav + menu + '<main><a href="' + next + '">Continue</a></main>'),
      )
    },
    AbortSignal.timeout(60_000),
  )
  assert.ok(result.ok)
  assert.equal(result.coverage, 'partial')
  assert.equal(result.details.pages.length, size)
  const edges = result.details.links
  assert.equal(
    edges.reduce((total, row) => total + row.occurrences.length, 0),
    runLinkLimit,
  )
  const counts = new Map<number, number>()
  for (const row of edges) counts.set(row.from, (counts.get(row.from) ?? 0) + row.occurrences.length)
  for (const [index] of paths.entries()) {
    const count = counts.get(index) ?? 0
    assert.ok(
      count >= Math.floor(runLinkLimit / size) && count <= Math.ceil(runLinkLimit / size),
      String(count),
    )
    if (index > 0)
      assert.equal(
        edges.find((row) => row.from === index && row.placement === 'content')?.to,
        (index + 1) % paths.length,
      )
  }
})

await test('scope limits apply before the frontier and sitemap fill and survive an HTML fallback', async () => {
  const scope = { maxDepth: 1, include: ['/über', '/blog'], exclude: ['/blog/archiv', '/assets'] }
  const shell =
    '<script src="/assets/app.js"></script>' +
    Array.from({ length: 1100 }, (_, i) => '<a href="/blogger/' + i + '">outside</a>').join('') +
    '<a href="/blog">Home</a><a href="/blog/%61rchiv/alt">skip</a>'
  const listed = [...Array.from({ length: 60 }, (_, i) => '/other/' + i), '/blog/archiv', '/%C3%BCber']
  const xml =
    '<urlset>' + listed.map((p) => '<url><loc>' + origin + p + '</loc></url>').join('') + '</urlset>'
  for (const render of [false, true]) {
    const paths: string[] = []
    const adapter = samples(
      undefined,
      ({ path, scope: sent, device }) => {
        assert.deepEqual(sent, scope)
        // The desktop check of rule set 13 (device-crawl.ts) is not part of this run.
        if (device) return Promise.resolve({ ok: false, reason: 'unsupported' })
        paths.push(path)
        return Promise.resolve(
          document(
            path,
            path === '/' ? shell : path === '/sitemap.xml' ? xml : '<a href="/blog/news">Too deep</a>',
          ),
        )
      },
      { ready: approval, render: () => assert.fail('an excluded script cannot be replayed') },
    )
    const result = await adapter.run(
      randomUUID(),
      {
        mode: 'http',
        pageLimit: render ? 3 : 25,
        scope,
        sitemap: true,
        ...(render && { render: true as const }),
      },
      signal(),
      target,
      approval,
    )
    assert.ok(result && 'details' in result && result.details)
    assert.deepEqual(paths, ['/', '/robots.txt', '/sitemap.xml', '/blog', '/%C3%BCber'])
    assert.equal(result.details.rendering, render ? 'fallback' : undefined)
    assert.equal(result.metrics.coverage, 'partial')
    assert.equal(result.details.pages[2]?.facts?.fromSitemap, true)
    assert.equal(result.details.pages[0]?.outgoing, 1)
    assert.doesNotMatch(JSON.stringify(result), /blogger|archiv|\/assets/)
  }
})
