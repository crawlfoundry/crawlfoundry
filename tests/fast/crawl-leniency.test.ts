import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { auditRunBudget } from '@crawlfoundry/contracts/audit'
import {
  comparisonPath,
  CrawlPath,
  localAsset,
  pageHtmlBytes,
  sitemapBytes,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import { indexability } from '@crawlfoundry/contracts/audit-export'
import {
  analyze,
  collect,
  failureStreakLimit,
  requestLimit,
  scriptPaths,
} from '@crawlfoundry/core/worker'
import { readResponse } from '@crawlfoundry/worker/gateway'
import { message } from './gateway-message.ts'

const origin = 'https://garten.auditfixture'

await test('only resolved targets determine local links, files and scripts', () => {
  for (const base of ['/shop/?v=2', 'https://other.example/']) {
    const html = `<base href="${base}"><base href="/second/">
      <script src="${origin}/app.js"></script><script src="rel.js"></script>
      <img src="${origin}/pic.png"><a href="${origin}/here">Here</a><a href="next">Next</a>`
    const parsed = analyze(html, origin, '/')
    const local = base.startsWith('/')
    assert.deepEqual(
      parsed.links.map((link) => link.path),
      local ? ['/here', '/shop/next'] : ['/here'],
    )
    assert.ok(parsed.signals.assets.some((file) => file.path === '/pic.png'))
    assert.deepEqual(scriptPaths(html, origin, '/'), local ? ['/app.js', '/shop/rel.js'] : ['/app.js'])
  }
  assert.deepEqual(
    scriptPaths('<base href=""><base href="/shop/"><script src="app.js"></script>', origin, '/'),
    ['/app.js'],
  )
})

await test('canonical links use the response address in HTTP and the document base in the head', async () => {
  const reply = await readResponse(
    message('text/html', '<html></html>', {
      link: ['<style.css>; rel=preload; title="a, b", <main>; rel="canonical"'],
    }),
    false,
  )
  const read = (html: string) => analyze(html, origin, '/article', { headLinks: reply.headLinks })
  const header = read('<base href="/shop/"><body><link rel="canonical" href="/other">')
  assert.equal(header.facts.technical?.canonicalPath, '/main')
  assert.ok(!header.issues.some((issue) => issue.rule === 'canonical_missing'))
  assert.equal(read('<link rel="canonical" href="/main">').facts.canonicals, 1)
  assert.ok(
    read('<link rel="canonical" href="/other">').issues.some(
      (issue) => issue.rule === 'canonical_multiple',
    ),
  )
  assert.equal(analyze('<body><link rel="canonical" href="/">', origin, '/').facts.canonicals, 0)
})

await test('invalid and excluded preferred addresses stay unknown in page lists and content checks', () => {
  const result = analyze('<link rel="canonical" href=""><main>Short</main>', origin, '/')
  assert.equal(result.facts.technical?.canonicalProblem, 'invalid')
  assert.equal(indexability({ status: 200, facts: result.facts }), 'unknown')
  assert.ok(!result.issues.some((issue) => issue.rule === 'content_thin'))
  const outside = analyze('<link rel="canonical" href="/other">', origin, '/', {
    scope: { exclude: ['/other'] },
  })
  assert.equal(outside.facts.technical?.canonicalProblem, 'outside')
  assert.equal(indexability({ status: 200, facts: outside.facts }), 'unknown')
})

await test('query comparison refuses a reordered priority even after stripping tracking', () => {
  const reverse = comparisonPath(new URL('/?sort=b&sort=a&utm_source=x', origin))
  assert.equal(reverse, '/?sort=b&sort=a')
  assert.equal(CrawlPath.safeParse(reverse).success, false)
  assert.equal(comparisonPath(new URL('/?sort=b&sort=a&token=x', origin)), undefined)
  const html = '<link rel="canonical" href="?sort=b&sort=a"><a href="?sort=b&sort=a">Reverse</a>'
  const result = analyze(html, origin, '/?sort=a&sort=b')
  assert.equal(result.facts.technical?.canonical, 'unresolved')
  assert.equal(result.facts.technical?.canonicalProblem, 'unchecked')
  assert.equal(result.links.length, 0)
  const same = analyze(
    '<link rel="canonical" href="?sort=a&sort=b&utm_source=x">',
    origin,
    '/?sort=a&sort=b',
  )
  assert.equal(same.facts.technical?.canonical, 'self')
})

await test('invalid language, region and relative language URLs are distinct from a missing language', () => {
  const result = analyze(
    `<html lang="123">
    <link rel="alternate" hreflang="zz-ZZ" href="${origin}/">
    <link rel="alternate" hreflang="de-ZZ" href="${origin}/">
    <link rel="alternate" hreflang="de" href="/de">`,
    origin,
    '/',
  )
  assert.equal(result.facts.technical?.invalidAlternates, 3)
  assert.equal(result.facts.technical?.invalidLanguage, true)
  assert.equal(analyze('<html>', origin, '/').facts.technical?.invalidLanguage, undefined)
  for (const name of ['language_missing', 'hreflang_invalid'])
    assert.ok(result.issues.some((issue) => issue.rule === name))
})

await test('language targets on a measured host use its key without extending discovery', async () => {
  const site = 'https://example.org'
  const other = 'https://en.example.org'
  const fetch: FetchPage = ({ origin, path }) => {
    assert.ok(origin === site || origin === other)
    const html =
      origin === site
        ? `<link rel="alternate" hreflang="de" href="${site}/">
         <link rel="alternate" hreflang="en" href="${other}/gone">
         <link rel="alternate" hreflang="en-US" href="${other}/shop">
         <link rel="alternate" hreflang="fr" href="https://fr.example.org/">
         <a href="${other}/gone">Gone</a><a href="${other}/shop">Shop</a>`
        : '<link rel="canonical" href="https://else.example/">'
    return Promise.resolve({ ok: true, path, status: path === '/gone' ? 404 : 200, html, redirects: 0 })
  }
  const run = await collect(site, randomUUID(), 10, fetch, AbortSignal.timeout(5000), {
    hosts: (host) => host === 'en.example.org',
    sitemap: () => Promise.resolve({ paths: new Set(['/']), limited: false }),
  })
  assert.ok(run.ok)
  const root = run.details.pages[0]!
  assert.equal(run.details.normalization, 1)
  assert.equal(root.facts?.relations?.invalidTargets, 1)
  assert.equal(root.facts?.relations?.canonicalTargets, 1)
  assert.equal(root.facts?.relations?.unverified, true)
  const shop = run.details.pages.find((p) => p.path === '/shop')
  assert.ok(shop?.host)
  assert.equal(shop.facts?.unlisted, undefined)
  assert.ok(!shop.issues.some((issue) => issue.rule === 'sitemap_missing'))
})

await test('resource URLs are checked without their query, page URLs keep the query rule', () => {
  assert.equal(localAsset('/img/a.png?v=3#x', origin, '/'), '/img/a.png')
  assert.equal(localAsset('style.css?ver=6.4', origin, '/blog/'), '/blog/style.css')
  // The cut never turns a private path or another host into evidence.
  assert.equal(localAsset('/admin/a.png?v=1', origin, '/'), undefined)
  assert.equal(localAsset('https://cdn.example/a.png?v=1', origin, '/'), undefined)
})

await test('pages may be compressed, use another charset, XHTML or no declared type', async () => {
  const html = '<!doctype html><title>Grüße</title>'
  for (const [encoding, body] of [
    ['gzip', gzipSync(html)],
    ['br', brotliCompressSync(html)],
  ] as const) {
    const read = await readResponse(
      message('text/html', body, { 'content-encoding': [encoding] }),
      false,
    )
    assert.equal(read.body, html)
  }
  const latin = Buffer.from('<html><title>Gr\xfc\xdfe</title>', 'latin1')
  assert.match(
    (await readResponse(message('text/html; charset=iso-8859-1', latin), false)).body,
    /Grüße/,
  )
  const meta = Buffer.concat([
    Buffer.from('<html><meta charset="windows-1252"><p>'),
    Buffer.from([0x80]),
  ])
  assert.match((await readResponse(message('text/html', meta), false)).body, /€/)
  assert.equal((await readResponse(message('application/xhtml+xml', html), false)).body, html)
  assert.equal((await readResponse(message(undefined, html), false)).body, html)
  const page = '<!-- garden -->\n<!-- spring -->' + html
  assert.equal((await readResponse(message(undefined, page), false)).body, page)
  // Without a type only markup that starts like HTML is a page.
  await assert.rejects(readResponse(message(undefined, '%PDF-1.7'), false), { message: 'unsupported' })
  await assert.rejects(readResponse(message('application/pdf', html), false), { message: 'unsupported' })
  // The decompressed size is bounded, not only the transferred one.
  assert.equal(pageHtmlBytes, 8_388_608)
  const bomb = gzipSync(Buffer.alloc(pageHtmlBytes + 1, 0x20))
  await assert.rejects(
    readResponse(message('text/html', bomb, { 'content-encoding': ['gzip'] }), false),
    { message: 'oversize' },
  )
})

await test('sitemaps are read as gzip, reduced to their loc entries with dates and marked when cut', async () => {
  assert.equal(sitemapBytes, 52_428_800)
  const xml =
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' +
    origin +
    '/a</loc><lastmod>2026-01-01</lastmod><image:image><image:loc>' +
    origin +
    '/b.png</image:loc></image:image></url></urlset>'
  const read = await readResponse(message('application/octet-stream', gzipSync(xml)), false, 'sitemap')
  assert.equal(
    read.body,
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' +
      origin +
      '/a</loc><lastmod>2026-01-01</lastmod></url></urlset>',
  )
  const many =
    '<urlset>' +
    Array.from({ length: 50_001 }, (_, i) => '<url><loc>' + origin + '/p' + i + '</loc></url>').join(
      '',
    ) +
    '</urlset>'
  const cut = await readResponse(message('text/xml', many), false, 'sitemap')
  assert.match(cut.body, /^<urlset cf-cut="1">/)
})

await test('a single unanswered page is stored as failed, a series of twenty ends the run', async () => {
  const size = 40
  const fetch: FetchPage = ({ path }) => {
    if (path === '/')
      return Promise.resolve({
        ok: true,
        path,
        status: 200,
        redirects: 0,
        html: Array.from({ length: size }, (_, i) => '<a href="/p' + i + '">' + i + '</a>').join(''),
      })
    return Promise.resolve({ ok: false, reason: 'unreachable' })
  }
  const result = await collect(origin, randomUUID(), 100, fetch, AbortSignal.timeout(5000), {
    retries: [],
  })
  assert.ok(result.ok)
  assert.equal(failureStreakLimit, 20)
  assert.equal(result.crawl.failed, failureStreakLimit)
  assert.equal(result.crawl.stop, 'unreachable')
  assert.equal(result.crawl.failedPages.length, failureStreakLimit)
  // A failed homepage still ends the run at once.
  const home = await collect(
    origin,
    randomUUID(),
    10,
    () => Promise.resolve({ ok: false, reason: 'unreachable' }),
    AbortSignal.timeout(5000),
    { retries: [] },
  )
  assert.deepEqual(home, { ok: false, reason: 'unreachable' })
})

await test('the page limit counts checked pages, requests stop at twice the limit', async () => {
  // Every second link redirects to a page that was already checked.
  const fetch: FetchPage = ({ path }) => {
    const n = path === '/' ? 0 : Number(path.slice(2))
    const html = Array.from({ length: 30 }, (_, i) => '<a href="/p' + (n + i + 1) + '">x</a>').join('')
    return Promise.resolve(
      n % 2
        ? { ok: true, path: '/', status: 200, redirects: 1, html: '' }
        : { ok: true, path, status: 200, redirects: 0, html },
    )
  }
  const result = await collect(origin, randomUUID(), 10, fetch, AbortSignal.timeout(5000))
  assert.ok(result.ok)
  assert.equal(result.details.pages.length, 10)
  assert.equal(requestLimit(10), 20)
  // Time budget: 300 seconds plus 3 seconds per page.
  assert.equal(auditRunBudget({ pageLimit: 5000 }), 300_000 + 3_000 * 5000)
})

await test('ignore commented encodings and measure 300,000 Latin-1 umlauts before conversion', async () => {
  const source = '<!-- <meta charset="windows-1252"> --><title>Grüße</title>'
  assert.equal((await readResponse(message('text/html', source), false)).body, source)
  const bytes = Buffer.from('ü'.repeat(300_000), 'latin1')
  const answer = await readResponse(
    message('text/html; charset=iso-8859-1', bytes),
    false,
    undefined,
    false,
    performance.now(),
  )
  const response = answer.response
  assert.ok(response)
  assert.equal(response.decodedBytes, 300_000)
  const fetch: FetchPage = ({ path }) =>
    Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      headers: 0,
      response,
      html: answer.body,
    })
  const result = await collect(origin, randomUUID(), 1, fetch, new AbortController().signal)
  assert.ok(result.ok)
  assert.equal(result.details.pages[0]?.facts?.technical?.bytes, 300_000)
  assert.ok(!result.details.pages[0]?.issues.some((i) => i.rule === 'html_large'))
})
