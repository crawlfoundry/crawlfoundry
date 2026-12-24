import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  fetchable,
  inTarget,
  marketTarget,
  MarketTarget,
  readTarget,
  targetKey,
  targetPathLimit,
  targetText,
  type TargetScope,
} from '@crawlfoundry/contracts/market-target'
import {
  MarketReport,
  RequestedReport,
  TargetLinkReportDocument,
  TargetReportDocument,
} from '@crawlfoundry/contracts/market-reports'

const domain = 'example.com'
const url = (path: string) => 'https://' + domain + path

await test('each kind of target takes its own addresses and no others', () => {
  const cases: [string, TargetScope | 'domain', string | undefined, string[], string[]][] = [
    ['example.com', 'domain', undefined, [url('/a'), 'https://shop.example.com/a'], []],
    [
      'www.example.com',
      'host',
      'host:',
      [url('/a'), 'https://www.example.com/a'],
      ['https://shop.example.com/a'],
    ],
    [
      'example.com/blog/',
      'folder',
      'folder:/blog',
      ['/blog', '/blog/', '/blog/a', '/blog?p=2'].map(url),
      ['/blogger', '/Blog', '/de/blog'].map(url),
    ],
    ['EXAMPLE.com/Blog', 'folder', 'folder:/Blog', [url('/Blog/a')], [url('/blog/a')]],
    ['example.com/küche', 'folder', 'folder:/k%C3%BCche', [url('/k%c3%bcche/a')], [url('/kueche')]],
    ['example.com/a_b', 'folder', 'folder:/a_b', [url('/a_b/x')], [url('/aXb/x')]],
    [
      'example.com/blog/a',
      'page',
      'page:/blog/a',
      ['/blog/a', '/blog/a/', '/blog/a?x=1'].map(url),
      [url('/blog/a/b')],
    ],
    [
      'example.com/',
      'page',
      'page:/',
      [url('/'), url('/?x=1'), 'https://www.example.com/'],
      [url('/blog')],
    ],
  ]
  for (const [input, scope, key, hits, misses] of cases) {
    const read = readTarget(input, scope)
    assert.ok(read, input)
    assert.equal(read.domain, domain, input)
    assert.equal(read.target && targetKey(read.target), key, input)
    for (const hit of hits) assert.ok(inTarget(hit, domain, read.target), input + ' ' + hit)
    for (const miss of misses) assert.ok(!inTarget(miss, domain, read.target), input + ' ' + miss)
    for (const foreign of ['https://notexample.com/blog', 'https://example.com.evil.test/blog'])
      assert.ok(!inTarget(foreign, domain, read.target), foreign)
  }
  const shop = readTarget('shop.example.com', 'host')
  assert.ok(shop?.target)
  assert.ok(inTarget('https://shop.example.com/a', shop.domain, shop.target))
  assert.ok(!inTarget(url('/a'), shop.domain, shop.target))
})

await test('the scope follows the typed address', () => {
  assert.equal(readTarget('www.example.com')?.scope, 'domain')
  assert.equal(readTarget('example.com/')?.scope, 'domain')
  assert.equal(readTarget('example.com/blog')?.scope, 'folder')
  assert.equal(readTarget('example.com/blog/a.html')?.scope, 'page')
  assert.equal(readTarget('www.de')?.domain, 'www.de')
  assert.equal(readTarget('www.co.uk')?.domain, 'www.co.uk')
})

await test('one target has one spelling', () => {
  const key = (input: string, scope: TargetScope = 'folder') => {
    const target = readTarget(input, scope)?.target
    return target && targetKey(target)
  }
  assert.equal(key('example.com/blog'), key('example.com/blog/'))
  assert.equal(key('example.com/'), 'host:')
  assert.deepEqual(marketTarget('folder', '/'), { scope: 'host', path: '' })
  assert.equal(key('example.com/küche'), key('example.com/k%C3%BCche'))
  assert.equal(key('example.com/küche'), key('example.com/k%c3%bcche'))
  const read = readTarget('https://example.com/a?x=1#y', 'page')
  assert.equal(read?.target && targetKey(read.target), 'page:/a')
  assert.equal(read?.dropped, true)
  assert.equal(readTarget('example.com/a')?.dropped, false)
  assert.equal(targetText(domain, { scope: 'folder', path: '/k%C3%BCche' }), 'example.com/küche')
  // A stored target is written in that one form or refused.
  assert.ok(!MarketTarget.safeParse({ scope: 'folder', path: '/blog/' }).success)
  assert.ok(!MarketTarget.safeParse({ scope: 'folder', path: '/' }).success)
  assert.ok(!MarketTarget.safeParse({ scope: 'host', path: '/blog' }).success)
})

await test('a path no list can hold is refused before any offer', () => {
  for (const path of ['/100%25', '/a%2Fb', '/login/x', '/api']) {
    const read = readTarget(domain + path)
    assert.equal(read?.refused, true, path)
    assert.equal(read.target, undefined, path)
    for (const schema of [MarketReport, RequestedReport])
      assert.ok(
        !schema.safeParse({ type: 'targetKeywords', target: { scope: 'folder', path } }).success,
        path,
      )
  }
})

await test('a long path still filters but has no fetch of its own', () => {
  const word = (length: number) => '/' + 'wort-'.repeat(60).slice(0, length - 1)
  for (const [path, open] of [
    [word(targetPathLimit), true],
    [word(targetPathLimit + 1), false],
    // Umlauts count as they are sent, six characters each.
    ['/ü' + word(targetPathLimit - 7), true],
    ['/ü' + word(targetPathLimit - 6), false],
  ] as const) {
    const target = marketTarget('folder', path)
    assert.ok(target, path)
    assert.equal(fetchable(target), open, String(target.path.length))
    assert.ok(inTarget(url(target.path + '/a'), domain, target))
  }
})

await test('only the lists of a part of a domain carry a target', () => {
  const target = { scope: 'folder', path: '/blog' } as const
  for (const type of ['targetKeywords', 'targetPages', 'targetReferrers', 'targetLinks'] as const) {
    assert.ok(MarketReport.safeParse({ type, target }).success, type)
    assert.ok(!MarketReport.safeParse({ type }).success, type)
  }
  for (const type of ['pages', 'totals', 'referrers', 'anchors'] as const)
    assert.ok(!MarketReport.safeParse({ type, target }).success, type)
  const page = { scope: 'page', path: '/blog/a' } as const
  assert.ok(!MarketReport.safeParse({ type: 'targetPages', target: page }).success)
  assert.ok(MarketReport.safeParse({ type: 'targetLinks', target: page }).success)
})

await test('a shortened address in a list has to be a readable one', () => {
  const target = { scope: 'folder', path: '/blog' } as const
  const info = {
    domain,
    date: '2026-12-01',
    market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
    partial: true,
    source: 'Test index',
    delivery: 'purchase',
  }
  const keywords = (address: string) =>
    TargetReportDocument.safeParse({
      ...info,
      kind: 'targetReport',
      report: {
        type: 'targetKeywords',
        target,
        rows: [{ phrase: 'rosen', organic: [{ position: 1, url: address, cut: true }] }],
      },
    }).success
  const pages = (address: string) =>
    TargetReportDocument.safeParse({
      ...info,
      kind: 'targetReport',
      report: {
        type: 'targetPages',
        target,
        rows: [{ url: address, cut: true, organic: { keywords: 1, traffic: 1 } }],
      },
    }).success
  const links = (from: string, to: string) =>
    TargetLinkReportDocument.safeParse({
      ...info,
      kind: 'targetLinkReport',
      report: {
        type: 'targetLinks',
        target,
        rows: [
          { from, to, fromCut: true, toCut: true, anchor: null, follow: null, first: null, lost: null },
        ],
      },
    }).success
  const source = 'https://quelle.example/'
  assert.deepEqual([keywords(url('/')), pages(url('/')), links(source, url('/'))], [true, true, true])
  for (const bad of ['kein', 'https://[', url('/blog/a'), source])
    assert.deepEqual([keywords(bad), pages(bad), links(source, bad)], [false, false, false], bad)
  for (const bad of ['kein', 'https://[', source + 'a', url('/')])
    assert.equal(links(bad, url('/')), false, bad)
})
