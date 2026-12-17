import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Inspection } from '@crawlfoundry/contracts/google'
import type { Sitemap } from '@crawlfoundry/contracts/monitoring'
import {
  inspectionHint,
  inspectionRequest,
  sitemapStatus,
} from '../../apps/web/src/google-index-data.ts'

const id = randomUUID()
const domain = 'shop.garten.example'
const origin = 'https://' + domain
const inspect = (text: string, target = 'sc-domain:garten.example') =>
  inspectionRequest(text, domain, { id, target }, 'de')

await test('the inspection form only sends explicitly supplied distinct pages in the selected site and property', () => {
  assert.deepEqual(inspect(' ' + origin + '\r\n\n' + origin + '/blüten\n' + origin + '/blog/'), {
    source: id,
    language: 'de',
    paths: [origin + '/', origin + '/bl%C3%BCten', origin + '/blog/'],
  })
  assert.equal(inspect(origin + '/shop/', origin + '/shop/')?.paths[0], origin + '/shop/')
  assert.equal(inspect(origin + '/shop/', origin + '/blog/'), undefined)
  assert.equal(inspect(origin, 'sc-domain:other.example'), undefined)
  assert.equal(inspect(origin, origin + '/?session=private'), undefined)
  assert.equal(
    inspectionRequest(
      'https://admin.local/',
      'admin.local',
      { id, target: 'https://admin.local/' },
      'en',
    ),
    undefined,
  )
  assert.equal(inspect('http://' + domain + '/', origin + '/'), undefined)
  assert.equal(inspect('https://garten.example'), undefined)
  assert.equal(inspect('https://www.' + domain), undefined)
  assert.equal(inspect('https://' + domain + '.other.example/'), undefined)
  assert.equal(inspect('https://user@' + domain), undefined)
  assert.equal(inspect('https://' + domain + ':8001/'), undefined)
  assert.equal(inspect('https:///' + domain + '/'), undefined)
  assert.equal(inspect(''), undefined)
  assert.equal(inspect(origin + '\n' + origin.toUpperCase() + '/'), undefined)
  assert.equal(inspect([1, 2, 3, 4].map((n) => origin + '/' + n).join('\n')), undefined)
})
await test('an unsafe line rejects the entire inspection before URL normalization', () => {
  for (const path of [
    '/seite?',
    '/seite#',
    '/a?b=c',
    '/a#test',
    '/admin',
    '/a/../b',
    '/a/%2e%2E/b',
    '/a\\b',
    '/private',
    '/%74oken/x',
    '/api/x',
    '/a%3Fb',
    '/a%23b',
    '/a\tb',
    '/' + 'x'.repeat(40),
  ]) {
    assert.equal(inspect(origin + '/safe\n' + origin + path), undefined, path)
  }
})
await test('missing sitemap data cannot imply a successful download or zero issues', () => {
  const row: Sitemap = {
    path: origin + '/sitemap.xml',
    downloadedAt: null,
    submittedAt: null,
    errors: null,
    warnings: null,
    pages: null,
    pending: null,
  }
  assert.equal(sitemapStatus(row), 'giUnavailable')
  assert.equal(sitemapStatus({ ...row, errors: 0, warnings: 0, pending: false }), 'giUnavailable')
  assert.equal(sitemapStatus({ ...row, downloadedAt: 100, pending: false }), 'giProcessed')
  assert.equal(sitemapStatus({ ...row, pending: true }), 'giPending')
  assert.equal(sitemapStatus({ ...row, errors: 1, pending: true }), 'giErrors')
  assert.equal(sitemapStatus({ ...row, warnings: 2 }), 'giWarnings')
})
await test('only reported evidence produces a crawl, noindex or canonical recommendation', () => {
  const row: Inspection = {
    url: origin + '/',
    coverage: null,
    verdict: null,
    robots: null,
    indexing: null,
    fetch: null,
    crawledAt: null,
    userCanonical: null,
    googleCanonical: null,
    richResults: null,
    amp: null,
    referring: [],
    sitemaps: [],
  }
  assert.equal(inspectionHint(row), undefined)
  assert.equal(inspectionHint({ ...row, robots: 'DISALLOWED' }), 'giRobotsHint')
  assert.equal(inspectionHint({ ...row, indexing: 'BLOCKED_BY_HTTP_HEADER' }), 'giNoindexHint')
  assert.equal(inspectionHint({ ...row, fetch: 'REDIRECT_ERROR' }), 'giFetchHint')
  assert.equal(inspectionHint({ ...row, fetch: 'NEW_STATUS', googleCanonical: origin }), undefined)
  assert.equal(
    inspectionHint({ ...row, userCanonical: origin + '/', googleCanonical: origin + '/news/' }),
    'giCanonicalHint',
  )
})
