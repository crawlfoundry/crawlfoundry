import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { test } from 'node:test'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { auditRunBudget } from '@crawlfoundry/contracts/audit'
import { localAsset, pageHtmlBytes, sitemapBytes, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { collect, failureStreakLimit, requestLimit } from '@crawlfoundry/core/worker'
import { readResponse } from '@crawlfoundry/worker/gateway'

const origin = 'https://garten.auditfixture'
function message(type: string, body: string | Buffer, fields: Record<string, string[]> = {}) {
  const response = new IncomingMessage(new Socket())
  response.statusCode = 200
  const headers = { ...(type && { 'content-type': [type] }), ...fields }
  Object.defineProperties(response, {
    headersDistinct: { value: headers },
    headers: {
      value: Object.fromEntries(Object.entries(headers).map(([name, values]) => [name, values[0]])),
    },
  })
  response.complete = true
  response.push(typeof body === 'string' ? Buffer.from(body) : body)
  response.push(null)
  return response
}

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
  assert.equal((await readResponse(message('', html), false)).body, html)
  // Without a type only markup that starts like HTML is a page.
  await assert.rejects(readResponse(message('', '%PDF-1.7'), false), { message: 'unsupported' })
  await assert.rejects(readResponse(message('application/pdf', html), false), { message: 'unsupported' })
  // The decompressed size is bounded, not only the transferred one.
  assert.equal(pageHtmlBytes, 8_388_608)
  const bomb = gzipSync(Buffer.alloc(pageHtmlBytes + 1, 0x20))
  await assert.rejects(
    readResponse(message('text/html', bomb, { 'content-encoding': ['gzip'] }), false),
    { message: 'oversize' },
  )
})

await test('sitemaps are read as gzip, reduced to their loc entries and marked when cut', async () => {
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
      '/a</loc></url></urlset>',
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
