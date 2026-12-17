import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { CrawlData } from '@crawlfoundry/contracts/evidence'
import {
  AssetPath,
  CrawlPath,
  FetchJob,
  PagePath,
  pageLink,
  pageQuery,
  queryVariantLimit,
  withinCrawl,
  type FetchPage,
} from '@crawlfoundry/contracts/fetch'
import { collect } from '@crawlfoundry/core/worker'
import { gateway } from '@crawlfoundry/worker/gateway'
import { robots } from '@crawlfoundry/worker/robots'

const origin = 'https://studio.example'
const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln'

await test('a page query is normalized: tracking and session ids removed, parameters sorted', () => {
  assert.equal(pageQuery(''), '')
  assert.equal(pageQuery('?utm_source=x&gclid=1&fbclid=2&msclkid=3&mc_cid=4&mc_eid=5&_ga=6&ref=7'), '')
  assert.equal(pageQuery('?sid=1&PHPSESSID=abc&JSESSIONID=d&session=e&sessionid=f'), '')
  assert.equal(pageQuery('?page=2&color=rot&color=blau'), 'color=blau&color=rot&page=2')
  assert.equal(pageQuery('?q=gr%C3%BCne+t%C3%B6pfe&a=x/y'), 'a=x%2Fy&q=gr%C3%BCne%20t%C3%B6pfe')
  // Normalizing twice changes nothing.
  const once = pageQuery('?b=1&a=%20')
  assert.equal(once !== undefined && pageQuery(once), once)
  assert.equal(pageLink('/shop?utm_campaign=x&page=3#top', origin, '/'), '/shop?page=3')
  assert.equal(pageLink('/shop?utm_campaign=x', origin, '/'), '/shop')
  assert.equal(pageLink('?page=2', origin, '/blog/'), '/blog/?page=2')
})

await test('credentials, tokens, e-mail addresses and URLs in a query refuse the whole URL', () => {
  for (const search of [
    '?token=abc',
    '?key=abc',
    '?auth=1',
    '?access_token=abc',
    '?api_key=abc',
    '?password=x',
    '?code=123&state=x',
    '?v=' + 'a1'.repeat(20),
    '?t=' + jwt,
    '?to=person@example.com',
    '?next=https://elsewhere.example/',
    '?' + Array.from({ length: 21 }, (_, i) => 'p' + i + '=1').join('&'),
    '?q=' + 'x'.repeat(400),
  ]) {
    assert.equal(pageQuery(search), undefined, search)
    assert.equal(pageLink('/shop' + search, origin, '/'), undefined, search)
  }
  // The path rules stay: a private segment refuses the URL whatever its query.
  assert.equal(pageLink('/account?page=2', origin, '/'), undefined)
  assert.equal(pageLink('https://other.example/a?page=2', origin, '/'), undefined)
})

await test('stored paths accept only a normalized query, resources never carry one', () => {
  assert.ok(CrawlPath.safeParse('/shop?page=2').success)
  for (const bad of ['/shop?', '/shop?b=1&a=2', '/shop?utm_source=x', '/shop?page=2#x', '/shop?token=1'])
    assert.equal(CrawlPath.safeParse(bad).success, false, bad)
  assert.equal(PagePath.safeParse('/shop?page=2').success, false)
  assert.equal(AssetPath.safeParse('/a.png?v=1').success, false)
  const job = { run: randomUUID(), origin, path: '/shop?page=2' }
  assert.ok(FetchJob.safeParse(job).success)
  assert.equal(FetchJob.safeParse({ ...job, path: '/shop?b=1&a=2' }).success, false)
  // Scope rules and robots.txt see the path, and robots.txt also the query.
  assert.ok(withinCrawl({ include: ['/shop'] }, '/shop?page=2'))
  assert.equal(withinCrawl({ exclude: ['/shop'] }, '/shop?page=2'), false)
  const allowed = robots('User-agent: *\nDisallow: /*?sort=')
  assert.equal(allowed('/shop?sort=price'), false)
  assert.ok(allowed('/shop?page=2'))
})

await test('a crawl checks query pages, merges tracking variants and caps variants per path', async () => {
  const requested: string[] = []
  const links =
    Array.from(
      { length: queryVariantLimit + 10 },
      (_, i) => '<a href="/list?page=' + i + '">' + i + '</a>',
    ).join('') +
    '<a href="/list?page=1&utm_source=mail">same</a><a href="/shop?token=' +
    'b'.repeat(8) +
    '">secret</a>' +
    '<a href="/shop?color=red">red</a>'
  const fetch: FetchPage = ({ path }) => {
    requested.push(path)
    return Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      html:
        path === '/'
          ? links
          : '<title>' + path + '</title><link rel="canonical" href="/shop?utm_medium=x&color=red">',
    })
  }
  const result = await collect(origin, randomUUID(), 200, fetch, AbortSignal.timeout(10_000))
  assert.ok(result.ok)
  assert.ok(CrawlData.safeParse(result.details).success)
  const paths = result.details.pages.map((page) => page.path)
  assert.ok(paths.includes('/list?page=1') && paths.includes('/shop?color=red'))
  assert.equal(paths.filter((path) => path.startsWith('/list?')).length, queryVariantLimit)
  assert.equal(result.crawl.variantsSkipped, 10)
  // The tracking variant is the same page, the secret link is never requested.
  assert.equal(new Set(requested).size, requested.length)
  assert.ok(!requested.some((path) => path.includes('utm_') || path.includes('token')))
  const red = result.details.pages.find((page) => page.path === '/shop?color=red')
  assert.equal(red?.facts?.technical?.canonical, 'self')
})

await test('the gateway sends the query and normalizes a redirect target', async () => {
  const address = '93.184.216.34'
  const allowed = { origin, nameserver: '10.0.0.2', destinations: [address], own: ['93.184.216.35'] }
  const sent: string[] = []
  const fetch = gateway(
    allowed,
    () => Promise.resolve([address]),
    (url, _ip, policy) => {
      if (policy) return Promise.resolve({ status: 404, body: '' })
      sent.push(url.pathname + url.search)
      return Promise.resolve(
        url.search === '?page=2'
          ? { status: 301, location: '/list?utm_source=x&page=3', body: '' }
          : { status: 200, body: '<title>ok</title>' },
      )
    },
  )
  const answer = await fetch(
    { origin, run: randomUUID(), path: '/list?page=2' },
    AbortSignal.timeout(5000),
  )
  assert.ok(answer.ok)
  assert.equal(answer.path, '/list?page=3')
  assert.deepEqual(sent, ['/list?page=2', '/list?page=3'])
})
