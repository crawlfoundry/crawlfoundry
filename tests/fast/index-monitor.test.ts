import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { collect } from '@crawlfoundry/core/worker'
import type { Inspection } from '@crawlfoundry/contracts/google'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { ProviderResponse, searchConsole, type ProviderRequest } from '@crawlfoundry/core/providers'
import { indexStatus } from '../../packages/core/src/index-status.ts'
import { compactSitemap } from '../../apps/worker/src/gateway/http.ts'
import { sitemapDiscovery } from '../../apps/worker/src/sitemap.ts'

const domain = 'garten.example'
const origin = 'https://' + domain
const target = 'sc-domain:' + domain
const now = Date.parse('2026-12-24T06:00:00Z')

function google(answer: (body: Record<string, unknown>, item: ProviderRequest) => unknown) {
  const bodies: Record<string, unknown>[] = []
  const client = searchConsole('synthetic-access', (item) => {
    if (item.url.endsWith('/sites'))
      return Promise.resolve(
        JSON.stringify({ siteEntry: [{ siteUrl: target, permissionLevel: 'siteOwner' }] }),
      )
    const body = JSON.parse(item.body ?? '{}') as Record<string, unknown>
    bodies.push(body)
    return Promise.resolve().then(() => JSON.stringify(answer(body, item)))
  })
  return { client, bodies }
}

await test('each sentence of Google becomes one status', () => {
  const none = { verdict: null, coverage: null, robots: null, indexing: null, fetch: null }
  const cases: [Partial<Inspection>, string | null][] = [
    [{ verdict: 'PASS', coverage: 'Submitted and indexed' }, 'indexed'],
    [{ verdict: 'NEUTRAL', coverage: 'Indexed, though blocked by robots.txt' }, 'indexed'],
    [{ coverage: 'Crawled - currently not indexed' }, 'crawled'],
    [{ coverage: 'Discovered - currently not indexed' }, 'discovered'],
    [{ coverage: 'URL is unknown to Google' }, 'unknown'],
    [{ coverage: 'Alternate page with proper canonical tag' }, 'canonical'],
    [{ coverage: 'Duplicate, Google chose different canonical than user' }, 'canonical'],
    [{ coverage: 'Duplicate without user-selected canonical' }, 'canonical'],
    [{ coverage: 'Excluded by ‘noindex’ tag' }, 'noindex'],
    [{ verdict: 'NEUTRAL', indexing: 'BLOCKED_BY_HTTP_HEADER' }, 'noindex'],
    [{ coverage: 'Blocked by robots.txt', robots: 'DISALLOWED' }, 'robots'],
    [{ coverage: 'Not found (404)', fetch: 'NOT_FOUND' }, 'missing'],
    [{ coverage: 'Soft 404', fetch: 'SOFT_404' }, 'soft404'],
    [{ coverage: 'Page with redirect', fetch: 'SUCCESSFUL' }, 'redirect'],
    [{ coverage: 'Redirect error', fetch: 'REDIRECT_ERROR' }, 'fetch'],
    [{ coverage: 'Server error (5xx)', fetch: 'SERVER_ERROR' }, 'fetch'],
    [{ coverage: 'Blocked due to access forbidden (403)', fetch: 'ACCESS_FORBIDDEN' }, 'fetch'],
    // A new sentence is no guess, an empty answer no reading.
    [{ verdict: 'NEUTRAL', coverage: 'Something new' }, 'other'],
    [{}, null],
  ]
  for (const [facts, status] of cases)
    assert.equal(indexStatus({ ...none, ...facts }), status, facts.coverage ?? 'empty')
})

await test('one failed address keeps the answers of the others, a used-up quota ends the batch', async () => {
  const urls = Array.from({ length: 12 }, (_, i) => origin + '/seite-' + String(i))
  const { client, bodies } = google(({ inspectionUrl }) => {
    if (inspectionUrl === urls[1]) return { inspectionResult: 'broken' }
    if (inspectionUrl === urls[5]) throw new ProviderResponse(429)
    return { inspectionResult: { indexStatusResult: { verdict: 'PASS' } } }
  })
  const answers = await client.inspectEach(target, domain, urls)
  assert.equal(answers.length, 12)
  assert.partialDeepStrictEqual(answers[0], { url: urls[0], verdict: 'PASS' })
  assert.equal(answers[1], 'invalid')
  assert.partialDeepStrictEqual(answers[4], { verdict: 'PASS' })
  assert.equal(answers[5], 'quota')
  assert.equal(answers[11], undefined)
  assert.ok(new Set(bodies.map((body) => body.inspectionUrl)).size <= 8)
  assert.ok(bodies.every((body) => body.languageCode === 'en-US'))
  await assert.rejects(client.inspectEach(target, 'other.example', urls), { issue: 'mismatch' })
})

await test('clicks of a page add up over protocols and jump marks', async () => {
  const row = (key: string, clicks: number) => ({ keys: [key], clicks, impressions: clicks * 10 })
  const { client, bodies } = google(({ startRow = 0 }) => ({
    rows: startRow
      ? [
          row('http://garten.example/a', 1),
          row(origin + '/a#preise', 2),
          row(origin + '/suche?q=x', 4),
          row('https://other.example/a', 8),
        ]
      : Array.from({ length: 5000 }, (_, i) => row(origin + (i ? '/seite-' + String(i) : '/a'), 5)),
  }))
  const { pages, complete } = await client.pageClicks(target, domain, now)
  assert.equal(complete, true)
  assert.equal(pages.size, 5000)
  assert.deepEqual(pages.get('/a'), { clicks: 8, impressions: 80 })
  assert.deepEqual(
    bodies.map((body) => body.startRow ?? 0),
    [0, 5000],
  )
  const full = google(() => ({
    rows: Array.from({ length: 5000 }, (_, i) => row(origin + '/seite-' + String(i), 1)),
  }))
  assert.equal((await full.client.pageClicks(target, domain, now)).complete, false)
  assert.equal(full.bodies.length, 10)
})

await test('a sitemap keeps a single direct page address per entry', () => {
  const page = '<url><loc>' + origin + '/garden</loc></url>'
  const image = '<url><image><loc>' + origin + '/garden.png</loc></image></url>'
  const label = '<url><loc><span>Garden</span></loc></url>'
  const xml = compactSitemap('<urlset>' + image + page + label + '</urlset>')
  assert.equal(xml, '<urlset><url></url>' + page + '<url></url></urlset>')
})

await test('sitemap entries keep address order and ignore editorial comments', () => {
  const first = '<loc>' + origin + '/garden</loc>'
  const second = '<loc>' + origin + '/roses</loc>'
  const compact = (body: string) => compactSitemap('<urlset><url>' + body + '</url></urlset>')
  assert.equal(compact(first + second), '<urlset><url>' + first + second + '</url></urlset>')
  assert.equal(compact('<loc>' + origin + '/garden<!-- new --></loc>'), compact(first))
  assert.equal(compact('<priority>0.5</priority>' + first), compact(first))
  assert.throws(() => compact('<priority>0.5' + first), { message: 'unsupported' })
})

await test('sitemap addresses survive formatting and image captions', () => {
  const loc = '<loc>\n  <![CDATA[' + origin + '/garden]]>\n</loc>'
  for (const before of [
    '',
    '<image:title><![CDATA[Garden <br> roses]]></image:title>',
    '<!-- Garden <b> -->',
    '<!-- Previous </url> -->',
    '<image title="Spring > roses"/>',
  ]) {
    const namespace = ' xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'
    const xml = '<urlset title="A > B"' + namespace + '><url>' + before + loc + '</url></urlset>'
    assert.equal(compactSitemap(xml), '<urlset' + namespace + '><url>' + loc + '</url></urlset>')
  }
})

await test('a complete first child cannot repair a truncated or foreign sitemap index', () => {
  const child = `<sitemap><loc>${origin}/one.xml</loc></sitemap>`
  for (const xml of [
    '<sitemapindex>' + child,
    '<sitemapindex>' + child + '</urlset>',
    '<outer><sitemapindex>' + child + '</sitemapindex></outer>',
    "<sitemapindex xmlns='urn:other'>" + child + '</sitemapindex>',
    '<sitemapindex>' + child + '</sitemapindex><urlset/>',
  ])
    assert.throws(() => compactSitemap(xml), { message: 'unsupported' })
})

async function sitemapRun(files: Record<string, string>, home: string) {
  const signal = AbortSignal.timeout(5000)
  const run = randomUUID()
  const fetch: FetchPage = ({ path, resource }) => {
    assert.ok(!path.includes('?'))
    const text = files[path]
    const html =
      resource === 'robots'
        ? ''
        : resource === 'sitemap'
          ? text
            ? compactSitemap(text)
            : ''
          : path === '/'
            ? home
            : '<meta name="robots" content="noindex"><link rel="canonical" href="/">'
    return Promise.resolve({
      ok: true,
      path,
      redirects: 0,
      html,
      status: resource === 'sitemap' && !text ? 404 : 200,
      ...(path === '/' &&
        home.includes('hreflang') && { headLinks: [{ lang: 'de', href: origin + '/' }] }),
    })
  }
  const result = await collect(origin, run, 10, fetch, signal, {
    sitemap: sitemapDiscovery(origin, run, 10, fetch, signal),
  })
  assert.ok(result.ok)
  return result.details.pages
}

await test('a skipped index child leaves sitemap coverage open', async () => {
  const pages = await sitemapRun(
    {
      '/sitemap.xml': `<sitemapindex><sitemap><loc>${origin}/one.xml</loc></sitemap>
      <sitemap><loc>${origin}/map.xml?page=2</loc></sitemap></sitemapindex>`,
      '/one.xml': `<urlset><url><loc>${origin}/one</loc></url></urlset>`,
    },
    '<title>Home</title>',
  )
  assert.equal(pages[0]?.facts?.sitemap, 'limited')
  assert.equal(pages[0]?.facts?.unlisted, undefined)
  assert.ok(pages.some((page) => page.path === '/one'))
})

await test('HTTP sitemap entries never inherit HTTPS page findings', async () => {
  const pages = await sitemapRun(
    {
      '/sitemap.xml': `<urlset><url><loc>http://${domain}/shop</loc></url></urlset>`,
    },
    '<a href="/shop">Shop</a>',
  )
  assert.equal(pages[0]?.facts?.listing?.otherScheme, 1)
  const shop = pages.find((page) => page.path === '/shop')
  assert.ok(shop?.facts?.noindex)
  assert.equal(shop.facts.fromSitemap, undefined)
  assert.ok(!shop.issues.some((issue) => ['sitemap_noindex', 'sitemap_canonical'].includes(issue.rule)))
})

await test('HTML, HTTP and sitemap alternate declarations share one comparison', async () => {
  const pages = await sitemapRun(
    {
      '/sitemap.xml': `<urlset xmlns:xhtml="http://www.w3.org/1999/xhtml"><url><loc>${origin}/</loc>
      <xhtml:link rel="alternate" hreflang="x-default" href="${origin}/"/>
      <xhtml:link rel="alternate" hreflang="en" href="${origin}/other"/></url></urlset>`,
    },
    `<link rel="alternate" hreflang="de" href="${origin}/">
      <link rel="alternate" hreflang="en" href="${origin}/en">`,
  )
  const home = pages[0]!
  assert.equal(home.facts?.technical?.defaultAlternate, true)
  assert.deepEqual(home.facts?.technical?.alternateSources, ['http', 'html', 'sitemap'])
  assert.ok(home.issues.some((issue) => issue.rule === 'hreflang_duplicate'))
  assert.ok(!home.issues.some((issue) => issue.rule === 'hreflang_default'))
  assert.equal(pages.length, 1)
})

await test('a sitemap names the last change of a page', async () => {
  const entry = (path: string, more = '') => `<url><loc>${origin}${path}</loc>${more}</url>`
  const text = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    ${entry('/a', '<lastmod> 2026-12-01 </lastmod><priority>1</priority>')}
    ${entry('/b', '<lastmod>2026-12-02T10:00:00+01:00</lastmod>')}
    ${entry('/c', '<lastmod>gestern</lastmod>')}${entry('/d')}</urlset>`
  const compact = compactSitemap(text)
  assert.ok(!compact.includes('priority') && !compact.includes('gestern'))
  const fetch: FetchPage = ({ path }) =>
    Promise.resolve({
      ...{ ok: true, status: path === '/sitemap.xml' ? 200 : 404 },
      ...{ path, html: compact, redirects: 0 },
    })
  const found = await sitemapDiscovery(origin, 'run', 100, fetch, AbortSignal.timeout(5000))()
  assert.ok('paths' in found)
  assert.deepEqual([...found.paths], ['/a', '/b', '/c', '/d'])
  assert.deepEqual(
    [...(found.dates ?? [])],
    [
      ['/a', Date.parse('2026-12-01')],
      ['/b', Date.parse('2026-12-02T09:00:00Z')],
    ],
  )
})

await test('dates never cost a page of a large sitemap', () => {
  const long = '/kategorie/' + 'x'.repeat(120)
  const list = (count: number) =>
    '<urlset>' +
    Array.from(
      { length: count },
      (_, i) =>
        `<url><loc>${origin}${long}${String(i)}</loc><lastmod>2026-12-01T10:00:00+01:00</lastmod></url>`,
    ).join('') +
    '</urlset>'
  const size = (text: string) => (compactSitemap(text).match(/<url>/g) ?? []).length
  let checked = 0
  for (const count of [1000, 20_000, 24_000, 30_000, 50_000]) {
    const text = list(count)
    assert.equal(size(text), (compactSitemap(text, false).match(/<url>/g) ?? []).length)
    if (!compactSitemap(text).includes('<lastmod>')) checked++
  }
  assert.ok(checked, 'at least one list needs the room')
})

await test('one doubled address costs a full sitemap only that entry', async () => {
  const entry = (i: number) =>
    `<url><loc><![CDATA[${origin}/p${String(i)}]]></loc>${i ? '' : `<loc>${origin}/zweite</loc>`}<lastmod>2026-12-01</lastmod></url>`
  const text = '<urlset>' + Array.from({ length: 50_000 }, (_, i) => entry(i)).join('') + '</urlset>'
  const html = compactSitemap(text)
  const fetch: FetchPage = ({ path }) =>
    Promise.resolve({
      ...{ ok: true, status: path === '/sitemap.xml' ? 200 : 404 },
      ...{ path, html, redirects: 0 },
    })
  const found = await sitemapDiscovery(origin, 'run', 60_000, fetch, AbortSignal.timeout(60_000))()
  assert.ok('paths' in found)
  assert.equal(found.paths.size, 49_999)
})
