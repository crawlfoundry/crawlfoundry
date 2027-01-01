import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { HttpsBinding, PublicHttpsBinding, type FetchPage } from '@crawlfoundry/contracts/fetch'
import { serveBridge } from '@crawlfoundry/worker/bridge'
import { checkBrowser, localFetch } from '@crawlfoundry/worker/fetch-client'
import {
  siteGateway,
  siteGatewayOrOff,
  verifySiteIsolation,
  type SiteNotice,
} from '@crawlfoundry/worker/gateway'
import { selectPublicAddress, systemResolver } from '@crawlfoundry/worker/targets'
import { samples } from '@crawlfoundry/worker/sample'

// No public traffic. Synthetic DNS and HTTPS only, plus the private worker socket.
const domain = 'garden.auditfixture'
const origin = 'https://' + domain
const ip = '93.184.216.10'
const identity = HttpsBinding.parse({
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  approvalId: randomUUID(),
})
const binding = PublicHttpsBinding.parse({ ...identity, kind: 'public' })
const job = { run: randomUUID(), origin, path: '/', binding }
const contact = 'crawler@operator.auditfixture'
const own = ['93.184.216.12']
const isolated = () => undefined
const allow = () => Promise.resolve(true)
const denied = { ok: false, reason: 'denied' }
const never = () => assert.fail('Unexpected outbound request')
async function socket() {
  if (process.platform === 'win32') return '\\\\.\\pipe\\cf-' + randomUUID()
  await mkdir('.agent-work/staging', { recursive: true })
  return resolve('.agent-work/staging/' + randomUUID() + '.sock')
}

await test('a site crawl rejects private addresses and explicitly excluded public addresses', () => {
  assert.equal(selectPublicAddress(own, [ip, '2606:2800:220:1:248:1893:25c8:1946']), ip)
  for (const answers of [
    [],
    ['10.0.0.1'],
    ['127.0.0.1'],
    ['168.63.129.16'],
    [ip, '168.63.129.16'],
    ['169.254.169.254'],
    ['100.64.0.1'],
    ['192.168.1.1'],
    ['0.0.0.0'],
    [ip, '172.16.0.1'],
    [ip, '::ffff:169.254.169.254'],
    [ip, '::1'],
    [ip, 'fd00::1'],
    [ip, ...own],
    ['2606:2800:220:1:248:1893:25c8:1946'],
    Array<string>(17).fill(ip),
  ])
    assert.throws(() => selectPublicAddress(own, answers), /address/, answers.join(','))
})

await test('the default crawl permits shared public hosting and documents the firewall boundary', async () => {
  const service = siteGateway(
    {},
    {
      isolated,
      resolve: () => Promise.resolve(own),
      send: (url, address, policy) => {
        assert.equal(address, own[0])
        assert.equal(url.hostname, domain)
        const rules = 'User-agent: *\nDisallow: /\n\nUser-agent: CrawlFoundry\nAllow: /'
        return Promise.resolve({ status: 200, body: policy ? rules : '<title>Site</title>' })
      },
    },
  )
  assert.ok((await service.fetchPage(job, AbortSignal.timeout(3000), allow)).ok)
  for (const [file, shared] of [
    ['docs/public/public-https.md', /same public IP address/],
    ['docs/public/de/public-https.md', /dieselbe öffentliche IP-Adresse/],
  ] as const) {
    const guide = await readFile(file, 'utf8')
    assert.match(guide, shared)
    assert.doesNotMatch(guide, /public and outside the installation|außerhalb der Installation liegen/)
  }
})

await test('site isolation needs no IPv6 routes and missing seccomp leaves only the socket', async () => {
  const state = {
    interfaces: [{ name: 'eth0', address: '172.18.0.2' }],
    status: 'CapEff:\t00000000\nCapPrm:\t00000000\nNoNewPrivs:\t1\nSeccomp:\t2\n',
  }
  const transport = { isolated: () => verifySiteIsolation(state), resolve: never, send: never }
  const active = siteGatewayOrOff({}, transport)
  assert.ok(active)
  assert.equal(active.ready(), true)
  state.status = state.status.replace('Seccomp:\t2', 'Seccomp:\t0')
  assert.equal(active.ready(), false)
  const service = siteGatewayOrOff({}, transport)
  assert.equal(service, undefined)
  const route = await socket()
  await using bridge = await serveBridge(route, service)
  assert.ok(bridge.listening)
  assert.equal(await checkBrowser(route), 'socket')
  assert.deepEqual(await localFetch(route)(job, AbortSignal.timeout(3000), allow), {
    ok: false,
    reason: 'unreachable',
  })
})

await test('site crawls require isolation with or without a public contact', () => {
  for (const input of [{ own }, { contact, own }]) {
    assert.throws(
      () => siteGateway(input, { isolated: () => assert.fail('isolation') }),
      /Site crawl isolation unavailable/,
    )
    assert.ok(siteGateway(input, { isolated, resolve: never, send: never }).ready())
  }
  assert.throws(() => siteGateway({ contact: 'invalid' }, { isolated }))
})

await test('only a public job binding of a public HTTPS origin reaches DNS', async () => {
  const service = siteGateway({ contact, own }, { isolated, resolve: never, send: never })
  const signal = AbortSignal.timeout(3000)
  for (const candidate of [
    { ...job, binding: undefined },
    { ...job, binding: identity },
    { ...job, origin: 'https://garden.example' },
    { ...job, origin: 'https://localhost' },
    { ...job, origin: 'http://' + domain },
    { ...job, origin: 'https://10.0.0.1' },
    { ...job, path: '/crawl-foundry-verification.txt' },
  ])
    assert.deepEqual(await service.fetchPage(candidate as never, signal, allow), denied)
  assert.deepEqual(await service.fetchPage(job, signal), denied)
  assert.deepEqual(await service.fetchPage(job, signal, () => Promise.resolve(false)), denied)
})

await test('mobile loops, missing destinations and a sixth hop have distinct causes', async () => {
  for (const kind of ['loop', 'missing', 'limit'] as const) {
    const paths: string[] = []
    const service = siteGateway(
      { contact, own },
      {
        isolated,
        resolve: () => Promise.resolve([ip]),
        send(url, _address, policy) {
          if (policy) return Promise.resolve({ status: 404, body: '' })
          paths.push(url.pathname)
          const location = kind === 'loop' ? '/' : '/' + paths.length
          return Promise.resolve({ status: 301, body: '', ...(kind !== 'missing' && { location }) })
        },
      },
    )
    assert.deepEqual(await service.fetchPage(job, AbortSignal.timeout(10000), allow), {
      ok: false,
      reason: 'redirect',
      redirectCause: kind,
    })
    assert.deepEqual(paths, kind === 'limit' ? ['/', '/1', '/2', '/3', '/4', '/5'] : ['/'])
  }
})

await test('external robots pauses cover HEAD and GET and unreadable policies pause this run', async () => {
  for (const status of [200, 500]) {
    const paths: string[] = []
    const service = siteGateway(
      { contact, own },
      {
        isolated,
        resolve: () => Promise.resolve([ip]),
        send: (url) => {
          paths.push(url.pathname)
          return Promise.resolve({ status, body: 'User-agent: CrawlFoundry\nCrawl-delay: 5' })
        },
      },
    )
    for (const path of ['/a', '/b']) {
      const result = await service.fetchPage(
        { ...job, resource: 'link', path },
        AbortSignal.timeout(3000),
        allow,
      )
      assert.ok(!result.ok)
      if (status === 200) assert.equal(result.reason, 'throttled')
      else assert.deepEqual(result, { ok: false, reason: 'robots', unreadable: true })
    }
    assert.deepEqual(paths, ['/robots.txt'])
  }
})

await test('IPv6-only and transient DNS answers leave link targets unverified before HTTP', async () => {
  for (const answers of [['2606:4700:4700::1111'], undefined]) {
    const service = siteGateway(
      { contact, own },
      {
        isolated,
        explain: () => undefined,
        resolve: () => (answers ? Promise.resolve(answers) : Promise.reject(new Error('temporary'))),
        send: () => assert.fail('Unexpected contact'),
      },
    )
    assert.deepEqual(
      await service.fetchPage({ ...job, resource: 'link' }, AbortSignal.timeout(3000), allow),
      { ok: false, reason: 'dns' },
    )
  }
})

await test('private DNS answers and foreign redirects never receive a request', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const home = 'https://' + domain
  for (const [answers, location, reason, notice] of [
    [['10.0.0.1'], undefined, 'dns', { code: 'dns_private', origin: home }],
    [['169.254.169.254'], undefined, 'dns', { code: 'dns_private', origin: home }],
    [[ip, '168.63.129.16'], undefined, 'dns', { code: 'dns_private', origin: home }],
    [[ip, '127.0.0.1'], undefined, 'dns', { code: 'dns_private', origin: home }],
    [
      [ip],
      'https://other.auditfixture/',
      'redirect',
      { code: 'redirect_away', origin: 'https://other.auditfixture' },
    ],
    [[ip], 'http://' + domain + '/', 'redirect', { code: 'redirect_away', origin: 'http://' + domain }],
    [
      [ip],
      '//169.254.169.254/',
      'redirect',
      { code: 'redirect_away', origin: 'https://169.254.169.254' },
    ],
  ] as const) {
    const calls: string[] = []
    const reported: SiteNotice[] = []
    const service = siteGateway(
      { contact, own },
      {
        explain: (line) => void reported.push(line),
        isolated,
        resolve: () => Promise.resolve([...answers]),
        send: (url, address, policy) => {
          calls.push(address + ' ' + url.href)
          now += 1001
          return Promise.resolve(
            policy
              ? { status: 404, body: '' }
              : location
                ? { status: 302, location, body: 'private' }
                : { status: 200, body: '<title>x</title>' },
          )
        },
      },
    )
    assert.deepEqual(await service.fetchPage(job, AbortSignal.timeout(3000), allow), {
      ok: false,
      reason,
      ...(location === 'https://other.auditfixture/'
        ? { redirectCause: 'away', targetHash: createHash('sha256').update(location).digest('hex') }
        : location && { redirectCause: 'unsafe' }),
    })
    assert.deepEqual(reported, [notice])
    for (const call of calls) assert.ok(call.startsWith(ip + ' ' + origin + '/'), call)
  }
})

await test('a redirect rechecks DNS against explicit exclusions and the Azure platform address', async () => {
  for (const blocked of [own[0]!, '168.63.129.16']) {
    const sent: string[] = []
    const service = siteGateway(
      { own },
      {
        isolated,
        explain: () => undefined,
        resolve: () => Promise.resolve(sent.includes('/') ? [ip, blocked] : [ip]),
        send: (url, _address, policy) => {
          sent.push(url.pathname)
          return Promise.resolve(
            policy ? { status: 404, body: '' } : { status: 302, location: '/next', body: '' },
          )
        },
      },
    )
    assert.deepEqual(await service.fetchPage(job, AbortSignal.timeout(3000), allow), {
      ok: false,
      reason: 'dns',
    })
    assert.deepEqual(sent, ['/robots.txt', '/'])
  }
})

await test('websites of different workspaces crawl in parallel with the operator contact', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const seen: string[] = []
  const route = await socket()
  const service = siteGateway(
    { contact, own },
    {
      isolated,
      resolve: () => Promise.resolve([ip]),
      send: (url, address, policy, _signal, sent) => {
        assert.equal(address, ip)
        assert.equal(sent, contact)
        seen.push(url.href)
        now += 1001
        return Promise.resolve(
          policy ? { status: 404, body: '' } : { status: 200, body: '<title>Garden</title>' },
        )
      },
    },
  )
  await using bridge = await serveBridge(route, service)
  assert.ok(bridge.listening)
  assert.equal(await checkBrowser(route), 'public')
  const fetch = localFetch(route)
  const other = 'https://shop.auditfixture'
  const [first, second] = await Promise.all([
    fetch(job, AbortSignal.timeout(8000), allow),
    fetch({ ...job, run: randomUUID(), origin: other }, AbortSignal.timeout(8000), allow),
  ])
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.ok(seen.includes(origin + '/'))
  assert.ok(seen.includes(other + '/'))
})

await test('the system resolver answers without the bundled DNS configuration', async () => {
  const answers = await systemResolver()('localhost', AbortSignal.timeout(3000))
  assert.ok(answers.length > 0)
  assert.throws(() => selectPublicAddress(own, answers), /address/)
})

await test('a website that redirects to its www name is crawled there and other links skip', async () => {
  const pages: Record<string, string> = {
    '/': '<title>Start</title><main><a href="/a">A</a><a href="/go">Instagram</a></main>',
    '/a': '<title>A</title><main><a href="/">Start</a></main>',
  }
  const asked: string[] = []
  const fetch: FetchPage = ({ origin: from, path }) => {
    asked.push(from + path)
    if (from === origin) return Promise.resolve({ ok: false, reason: 'redirect', redirectCause: 'twin' })
    if (path === '/go') return Promise.resolve({ ok: false, reason: 'redirect' })
    const html = pages[path]
    return Promise.resolve(
      html === undefined
        ? { ok: true, path, status: 404, html: '', redirects: 0 }
        : { ok: true, path, status: 200, html, redirects: 0 },
    )
  }
  const target = {
    organizationId: identity.organizationId,
    workspaceId: identity.workspaceId,
    publicApprovalId: binding.approvalId,
    approvalId: null,
    domain,
    origin,
    accessRevision: 'b'.repeat(64),
    sampleTitle: null,
    sampleDescription: null,
  }
  const result = await samples(undefined, fetch).run(
    randomUUID(),
    { mode: 'http', pageLimit: 25 },
    AbortSignal.timeout(8000),
    target,
    allow,
  )
  assert.ok(result && 'details' in result && result.details, JSON.stringify(result))
  assert.deepEqual(result.details.pages.map(({ path }) => path).sort(), ['/', '/a'])
  assert.ok(asked.includes('https://www.' + domain + '/a'))
})

await test('study permits distinguish DNS, robots and every page including redirects', async () => {
  const calls: string[] = []
  const service = siteGateway(
    { own },
    {
      isolated,
      resolve: () => Promise.resolve([ip]),
      send: (url, _address, policy) =>
        Promise.resolve(
          policy
            ? { status: 404, body: '' }
            : url.pathname === '/'
              ? { status: 302, location: '/next', body: '' }
              : { status: 200, body: 'ok' },
        ),
    },
  )
  const route = await socket()
  await using bridge = await serveBridge(route, service)
  assert.ok(bridge.listening)
  const result = await localFetch(route)({ ...job, study: true }, AbortSignal.timeout(8000), (req) => {
    assert.equal(req?.host, domain)
    calls.push(req.kind)
    return Promise.resolve(true)
  })
  assert.ok(result.ok)
  assert.deepEqual(calls, ['dns', 'robots', 'dns', 'page', 'dns', 'page'])
})
await test('study pages fail closed on unknown or reserved access and before a revoked send', async () => {
  for (const robots of [
    { status: 403, body: '' },
    { status: 500, body: '' },
    { status: 200, body: 'User-agent: *\nDisallow: /' },
    { status: 200, body: 'Content-Signal: ai-input=no' },
    { status: 200, body: '<html>unknown</html>' },
  ]) {
    const service = siteGateway(
      { own },
      {
        isolated,
        resolve: () => Promise.resolve([ip]),
        send: (_url, _address, policy) => (policy ? Promise.resolve(robots) : never()),
      },
    )
    assert.equal(
      (await service.fetchPage({ ...job, study: true }, AbortSignal.timeout(4000), allow)).ok,
      false,
    )
  }
  const reserved = siteGateway(
    { own },
    {
      isolated,
      resolve: () => Promise.resolve([ip]),
      send: (_url, _address, policy) =>
        Promise.resolve(
          policy
            ? { status: 404, body: '' }
            : { status: 200, body: 'excluded', robots: { noindex: true, nofollow: false } },
        ),
    },
  )
  assert.equal(
    (await reserved.fetchPage({ ...job, study: true }, AbortSignal.timeout(5000), allow)).ok,
    false,
  )
  const service = siteGateway({ own }, { isolated, resolve: () => Promise.resolve([ip]), send: never })
  for (const path of ['/', '/?q=1']) {
    const result = await service.fetchPage(
      { ...job, path, study: true },
      AbortSignal.timeout(3000),
      (req) => Promise.resolve(req?.kind === 'dns'),
    )
    assert.equal(result.ok, false)
  }
})

await test('a study page never reaches a private address, another host or a forbidden path', async () => {
  const sent: string[] = []
  const site = (address: string, location?: string) =>
    siteGateway(
      { own },
      {
        isolated,
        resolve: () => Promise.resolve([address]),
        send: (url, _address, policy) => {
          sent.push(url.pathname)
          return Promise.resolve(
            policy
              ? { status: 200, body: 'User-agent: *\nDisallow: /blumen' }
              : url.pathname === '/' && location
                ? { status: 302, location, body: '' }
                : { status: 200, body: 'ok' },
          )
        },
      },
    )
  const ask = (service: ReturnType<typeof site>, change: object = {}) =>
    service.fetchPage({ ...job, study: true, ...change }, AbortSignal.timeout(8000), allow)
  for (const address of ['127.0.0.1', '10.0.0.7', '169.254.169.254', '192.168.1.1', ...own])
    assert.equal((await ask(site(address))).ok, false, address)
  assert.deepEqual(sent, [])
  for (const location of [
    'https://shop.auditfixture/',
    'http://' + domain + '/next',
    'https://10.0.0.7/',
    '/blumen/liste',
    '/next?token=1',
  ]) {
    sent.length = 0
    assert.equal((await ask(site(ip, location))).ok, false, location)
    assert.deepEqual(sent, ['/robots.txt', '/'], location)
  }
  sent.length = 0
  assert.equal((await ask(site(ip), { path: '/blumen' })).ok, false)
  assert.equal((await ask(site(ip), { resource: 'asset' })).ok, false)
  assert.deepEqual(sent, ['/robots.txt'])
})
