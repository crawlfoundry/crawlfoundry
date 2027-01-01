import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { localLink, PagePath, Fetched, pageHtmlBytes } from '@crawlfoundry/contracts/fetch'
import { collect, parserNodeLimit } from '@crawlfoundry/core/worker'
import { gateway } from '@crawlfoundry/worker/gateway'
import { publicAddress, selectAddress, AllowedOrigin } from '@crawlfoundry/worker/targets'
import { robots } from '@crawlfoundry/worker/robots'
import { serveBridge } from '@crawlfoundry/worker/bridge'
import { localFetch, checkBrowser } from '@crawlfoundry/worker/fetch-client'

// All connections are simulated except for the private worker socket.
const origin = 'https://studio.example'
const address = '93.184.216.34'
const allowed = { origin, nameserver: '10.0.0.2', destinations: [address], own: ['93.184.216.35'] }
const blocked = [
  '0.0.0.0',
  '10.0.0.1',
  '100.100.100.200',
  '127.0.0.1',
  '169.254.169.254',
  '172.31.0.2',
  '192.0.0.9',
  '192.0.2.1',
  '192.168.3.4',
  '198.18.0.1',
  '198.51.100.12',
  '203.0.113.1',
  '224.0.0.1',
  '240.0.0.1',
  '255.255.255.255',
  '::',
  '::1',
  '::ffff:7f00:1',
  '::ffff:169.254.169.254',
  '::ffff:93.184.216.34',
  '64:ff9b::1',
  '2001::1',
  '2002::1',
  '2001:db8::1',
  '3fff::123',
  'fe80::1%12',
  'fc00::1',
  'fd00::1',
  'ff00::1',
  '127.1',
  '0177.0.0.1',
  '0x7f000001',
  'not-an-address',
]
await test('only the configured host, safe paths and an entirely public pinned answer set are eligible', () => {
  assert.ok(publicAddress(address))
  assert.ok(publicAddress('2606:2800:220:1:248:1893:25c8:1946'))
  for (const ip of blocked) {
    assert.equal(publicAddress(ip), false, ip)
    assert.throws(() => selectAddress(allowed, [address, ip]))
  }
  assert.throws(() => selectAddress({ ...allowed, own: [address] }, [address]))
  assert.throws(() => selectAddress(allowed, ['93.184.216.35']))
  assert.throws(() => selectAddress(allowed, []))
  for (const invalid of [
    'http://127.1',
    'https://[::1]',
    'https://addr.local',
    'https://user@studio.example',
    'file:///x',
    'https://studio.example:443',
    'https://studio.example:9000',
    'http://metadata.internal',
    'https://localhost',
  ]) {
    assert.equal(AllowedOrigin.safeParse(invalid).success, false, invalid)
  }
  for (const invalid of [
    '/admin?token=x',
    '//evil.example',
    '/a%2fb',
    '/a%5cb',
    '/%252e%252e',
    '/../admin',
    '/a%00b',
    '/a#tag',
    '/hello world',
    '/' + 'f'.repeat(48),
    // One piece of 40 or more letters and digits without a separator is a token.
    '/download/' + 'Xk3pQ9'.repeat(7),
    '/blog/guide-' + 'Zq7Wm2'.repeat(7) + '.html',
    '/s/' + 'AbCdEfGhIj'.repeat(4) + '_tail',
    '/d/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b',
    '/a/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig-nat_ure',
  ])
    assert.equal(PagePath.safeParse(invalid).success, false, invalid)
  // Long slugs of hyphenated words are ordinary articles.
  for (const valid of [
    '/de/blog/ga4-bigquery-consent-mode-modellierung-export',
    '/blog/ein-sehr-langer-artikel-ueber-gartenpflege-im-herbst-und-winter-fuer-einsteiger',
    '/de/glossar/suchmaschinenoptimierung_fuer_lokale_unternehmen-im-vergleich.html',
  ])
    assert.equal(PagePath.safeParse(valid).success, true, valid)
  assert.equal(localLink('über-uns#team', origin, '/de/'), '/de/%C3%BCber-uns')
  assert.equal(localLink('https://studio.example:8080', origin, '/'), undefined)
  assert.equal(localLink('https://a@studio.example', origin, '/'), undefined)
})

await test('robots policy combines applicable groups and keeps the longest match', () => {
  const permitted = robots(
    'User-agent: *\nDisallow: /\nUser-agent: CrawlFoundry\nDisallow: /intern/\nAllow: /intern/start$\nUser-agent: crawlfoundry\nDisallow: /*.pdf$\nDisallow: /privat # no access',
  )
  const catalog = robots('User-agent: *\nDisallow: /shop/*/archive/*.pdf$')
  assert.equal(catalog('/shop/books/archive/spring.pdf'), false)
  assert.equal(catalog('/shop/books/archive/spring.pdf.html'), true)
  assert.ok(permitted('/'))
  assert.ok(permitted('/intern/start'))
  for (const target of ['/intern/start/here', '/x.pdf', '/privat', '/intern/'])
    assert.equal(permitted(target), false)
  // Lenient like Google: malformed lines are ignored, a pattern without a slash
  // starts at the root, Sitemap lines are collected.
  assert.ok(robots('<html>unexpected</html>')('/anything'))
  assert.throws(() => robots('\u0001\u0002 unreadable'), /robots/)
  const lenient = robots(
    'Sitemap: https://studio.example/news.xml\nUser-agent: *\nDisallow: bad\nnonsense\nDisallow: *?s=\nDisallow: /%zz',
  )
  assert.equal(lenient('/bad'), false)
  assert.equal(lenient('/search?s=x'), false)
  assert.ok(lenient('/good'))
  assert.deepEqual(lenient.sitemaps, ['https://studio.example/news.xml'])
})

await test('robots refuses incomplete policies and matches encoded octets literally', () => {
  const group = 'User-agent: *\n'
  assert.throws(() => robots(group + 'Allow: /\n'.repeat(10_000) + 'Disallow: /shop'))
  assert.throws(() => robots(group + 'Other: x\n'.repeat(16_383) + 'Disallow: /shop'))
  const allowed = robots(group + 'Disallow: /a%2Fb\nDisallow: /q?v=%24\nDisallow: /%2A')
  assert.equal(allowed('/a%2fb'), false)
  assert.equal(allowed('/a/b'), true)
  assert.equal(allowed('/q?v=%24'), false)
  assert.equal(allowed('/q?v=$'), true)
  assert.equal(allowed('/%2a'), false)
  assert.equal(robots(group + 'Disallow: /猫*\nAllow: /*ab')('/%E7%8C%ABab'), false)
  assert.equal(robots(group + 'Disallow: /%7e')('/~'), false)
})

await test('a change in DNS during redirects never reaches the protected endpoint or yields its contents', async () => {
  const contacts: string[] = []
  let lookups = 0
  const fetch = gateway(
    allowed,
    () => Promise.resolve(++lookups < 3 ? [address] : [address, '169.254.169.254']),
    (url, ip, policy) => {
      assert.equal(ip, address)
      contacts.push(url.pathname)
      return Promise.resolve(
        policy
          ? { status: 404, body: '' }
          : { status: 302, location: '/next', body: 'never-return-this' },
      )
    },
  )
  const answer = await fetch({ origin, run: randomUUID(), path: '/' }, AbortSignal.timeout(5000))
  assert.equal(lookups, 3)
  assert.deepEqual(contacts, ['/robots.txt', '/'])
  assert.deepEqual(answer, { ok: false, reason: 'denied' })
})

await test('a 500 during a policy refresh is no explicit sitemap block', async () => {
  const fetch = gateway(
    allowed,
    () => Promise.resolve([address]),
    (_url, _ip, policy) => {
      assert.ok(policy)
      return Promise.resolve({ status: 500, body: '' })
    },
  )
  const signal = AbortSignal.timeout(5000)
  const reply = await fetch({ origin, run: randomUUID(), path: '/policy' }, signal)
  assert.deepEqual(reply, { ok: false, reason: 'robots', unreadable: true })
  const paths = new Set(['/policy', '/blocked', '/dns', '/gone'])
  const result = await collect(
    origin,
    randomUUID(),
    10,
    ({ path }) => {
      if (path === '/policy') return Promise.resolve(reply)
      if (path === '/blocked') return Promise.resolve({ ok: false, reason: 'robots' })
      if (path === '/dns') return Promise.resolve({ ok: false, reason: 'dns' })
      return Promise.resolve({
        ok: true,
        path,
        status: path === '/gone' ? 404 : 200,
        html: '',
        redirects: 0,
      })
    },
    signal,
    { retries: [], sitemap: () => Promise.resolve({ paths, limited: false }) },
  )
  assert.ok(result.ok)
  assert.deepEqual(result.details.pages[0]?.facts?.listing, {
    errors: 1,
    errorPaths: ['/gone'],
    blocked: 1,
    blockedPaths: ['/blocked'],
    files: 0,
    transport: 1,
    unknownPolicy: 1,
  })
})

await test('worker socket has no default route and the guarded channel denies foreign redirects and a disallowed page', async () => {
  await mkdir('.agent-work/staging', { recursive: true })
  const socket = () =>
    process.platform === 'win32'
      ? '\\\\.\\pipe\\cf-test-' + randomUUID()
      : resolve('.agent-work/staging/' + randomUUID() + '.sock')
  const off = socket()
  await using isolated = await serveBridge(off)
  assert.ok(isolated.listening)
  const job = { run: randomUUID(), origin, path: '/' }
  const signal = AbortSignal.timeout(10000)
  assert.equal(await checkBrowser(off), 'socket')
  assert.deepEqual(await localFetch(off)(job, signal), { ok: false, reason: 'unreachable' })
  const enabled = socket()
  const contacts: string[] = []
  await using service = await serveBridge(
    enabled,
    gateway(
      allowed,
      () => Promise.resolve([address]),
      (url, _ip, policy) => {
        contacts.push(url.pathname)
        if (policy) return Promise.resolve({ status: 200, body: 'User-agent: *\nDisallow: /secret' })
        if (url.pathname === '/')
          return Promise.resolve({ status: 302, location: 'http://127.0.0.1:8080/private', body: '' })
        return Promise.resolve({ status: 200, body: '<title>Studio</title>' })
      },
    ),
  )
  assert.ok(service.listening)
  assert.equal(await checkBrowser(enabled), 'http')
  const client = localFetch(enabled)
  assert.deepEqual(await client(job, signal), { ok: false, reason: 'denied' })
  assert.equal(contacts.length, 0)
  const fetch = (page: typeof job, s: AbortSignal) => client(page, s, () => Promise.resolve(true))
  assert.deepEqual(await fetch(job, signal), { ok: false, reason: 'denied' })
  assert.deepEqual(await fetch({ ...job, path: '/secret' }, signal), { ok: false, reason: 'robots' })
  assert.deepEqual(await fetch({ ...job, origin: 'https://different.example' }, signal), {
    ok: false,
    reason: 'denied',
  })
  const valid = await fetch({ ...job, path: '/team' }, signal)
  assert.deepEqual(valid, {
    ok: true,
    path: '/team',
    html: '<title>Studio</title>',
    redirects: 0,
    status: 200,
  })
  assert.deepEqual(contacts, ['/robots.txt', '/', '/team'])
})

await test('too many HTML nodes are a size failure even below the byte limit', async () => {
  const html = '<br>'.repeat(parserNodeLimit + 1)
  const result = await collect(
    origin,
    randomUUID(),
    1,
    ({ path }) => Promise.resolve({ ok: true, status: 200, html, path, redirects: 0 }),
    AbortSignal.timeout(10000),
  )
  assert.deepEqual(result, { ok: false, reason: 'oversize' })
})
await test('an audit skips a large page and reads the next address once', async () => {
  const calls: string[] = []
  const pages = new Map([
    ['/', '<main><a href="/archive">Archive</a><a href="/team">Team</a></main>'],
    ['/archive', '<ul>' + '<li>Article</li>'.repeat(parserNodeLimit / 2) + '</ul>'],
    ['/team', '<title>Team</title><h1>Our team</h1>'],
  ])
  const entries: unknown[] = []
  const run = randomUUID()
  const read = () =>
    collect(
      origin,
      run,
      8,
      ({ path }) => {
        calls.push(path)
        return Promise.resolve({ ok: true, status: 200, html: pages.get(path)!, path, redirects: 0 })
      },
      AbortSignal.timeout(10000),
      {
        journal: {
          replay: entries.slice(),
          record: (index, entry) => {
            entries[index] = entry
            return Promise.resolve(true)
          },
        },
      },
    )
  for (const result of [await read(), await read()]) {
    assert.ok(result.ok)
    assert.deepEqual(result.keys, ['/', '/team'])
    assert.equal(result.crawl.stop, 'skipped')
  }
  assert.partialDeepStrictEqual(entries[1], { path: '/archive', observation: { analysis: 'oversize' } })
  assert.deepEqual(calls, ['/', '/archive', '/team'])
})
await test('sensitive and ambiguous routes, invalid policies, over-budget bodies and incomplete responses never enter evidence', () => {
  for (const route of [
    '/reset/DEMO-123',
    '/invite/abc',
    '/%72eset/tiny',
    '/verify/short',
    '/login',
    '/a/' + 'x'.repeat(40),
    '/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
  ]) {
    assert.equal(PagePath.safeParse(route).success, false)
    assert.equal(localLink(route, origin, '/'), undefined)
  }
  // Product and article ids are ordinary paths since rule set 7.
  for (const route of [
    '/member/00960013-00dc-4447-b9e0-c5673eada755',
    '/produkt-4006381333931',
    '/1234567890123456',
    '/build/0123456789abcdef0123/app.js',
    '/c++/(neu)/a,b/@team/kategorie:x/[locale]',
  ])
    assert.equal(PagePath.safeParse(route).success, true, route)
  // A rule without a group and an unreadable escape are ignored, not fatal.
  assert.ok(robots('Disallow: /')('/x'))
  assert.equal(robots('User-agent: *\nDisallow: /\nAllow: /%2A')('/x'), false)
  // A page may hold up to 8 MiB of UTF-8. Each 'ä' takes two bytes.
  assert.equal(pageHtmlBytes, 8_388_608)
  const data = { ok: true, status: 200, redirects: 0, path: '/', html: 'ä'.repeat(pageHtmlBytes / 2) }
  assert.ok(Fetched.safeParse(data).success)
  assert.equal(Fetched.safeParse({ ...data, html: data.html + 'a' }).success, false)
  for (const status of [301, 302, 307, 404, 500]) {
    assert.equal(Fetched.safeParse({ ...data, status, html: 'not a page' }).success, false)
  }
})
await test('the gateway releases its slot after cancellation without collecting the delayed body', async () => {
  const entered = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const controller = new AbortController()
  const guarded = gateway(
    allowed,
    () => Promise.resolve([address]),
    async (_url, _ip, policy) => {
      if (policy) return { status: 404, body: '' }
      entered.resolve()
      await finish.promise
      return { status: 200, body: '<p>unavailable until released</p>' }
    },
  )
  const job = { origin, run: randomUUID(), path: '/' }
  const result = guarded(job, controller.signal)
  await entered.promise
  assert.deepEqual(await guarded(job, controller.signal), { ok: false, reason: 'busy' })
  controller.abort()
  finish.resolve()
  assert.deepEqual(await result, { ok: false, reason: 'unreachable' })
  assert.ok((await guarded(job, AbortSignal.timeout(3000))).ok)
})
