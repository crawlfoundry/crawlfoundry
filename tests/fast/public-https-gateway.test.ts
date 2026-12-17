import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  FetchJob,
  HttpsBinding,
  HttpsProfile,
  PublicHttpsBinding,
  PublicHttpsOrigin,
  PublicHttpsProfile,
} from '@crawlfoundry/contracts/fetch'
import { serveBridge } from '@crawlfoundry/worker/bridge'
import { checkBrowser, localFetch } from '@crawlfoundry/worker/fetch-client'
import { publicHttpsGateway, verifyPublicIsolation } from '@crawlfoundry/worker/gateway'
import { robots } from '@crawlfoundry/worker/robots'
import { samples } from '@crawlfoundry/worker/sample'

// No public traffic. Synthetic DNS and HTTPS only, plus the private worker socket.
const domain = 'garden.auditfixture'
const origin = 'https://' + domain
const identity = HttpsBinding.parse({
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  approvalId: randomUUID(),
})
const binding = PublicHttpsBinding.parse({ ...identity, kind: 'public' })
const profile = PublicHttpsProfile.parse({ ...binding, origin, expiresAt: Date.now() + 3_600_000 })
const ip = '93.184.216.10'
const ipv6 = '2606:2800:220:1:248:1893:25c8:1946'
const network = {
  approvalId: binding.approvalId,
  contact: 'crawler@' + domain,
  destinations: [ip, ipv6],
  nameserver: '93.184.216.11',
  own: ['93.184.216.12'],
}
const job = { run: randomUUID(), origin, path: '/', binding }
const isolated = () => undefined
const allow = () => Promise.resolve(true)
const answer = () => Promise.resolve([ip, ipv6])
const denied = { ok: false, reason: 'denied' }
const never = () => assert.fail('Unexpected outbound request')
const noTraffic = { isolated, resolve: never, send: never }
async function socket() {
  if (process.platform === 'win32') return '\\\\.\\pipe\\cf-' + randomUUID()
  await mkdir('.agent-work/staging', { recursive: true })
  return resolve('.agent-work/staging/' + randomUUID() + '.sock')
}

await test('only one canonical public HTTPS name and the matching operator network are eligible', () => {
  assert.ok(PublicHttpsOrigin.safeParse(origin).success)
  for (const host of [
    'garden.test',
    'garden.example',
    'garden.internal',
    'garden.local',
    'garden.arpa',
    'garden.invalid',
    'localhost',
    '127.1',
    '[::1]',
    '010.0.0.1',
    'user@' + domain,
    domain + '.',
    domain + ':443',
    domain + '/path',
    domain + '?secret',
    domain + '#fragment',
    domain.toUpperCase(),
  ])
    assert.equal(PublicHttpsOrigin.safeParse('https://' + host).success, false, host)
  assert.equal(PublicHttpsOrigin.safeParse('http://' + domain).success, false)
  assert.equal(HttpsProfile.safeParse({ ...profile, slot: 1 }).success, false)
  assert.equal(PublicHttpsProfile.safeParse({ ...profile, ...network }).success, false)
  assert.equal(FetchJob.safeParse({ ...job, binding: { ...binding, ...network } }).success, false)
  for (const extra of [
    { destinations: [] },
    { destinations: [ipv6] },
    { destinations: [ip, '::ffff:7f00:1'] },
    { destinations: [ip, ip] },
    { destinations: [ip, '169.254.169.254'] },
    { destinations: [ip, network.nameserver] },
    { nameserver: '10.0.0.1' },
    { own: [] },
    { own: ['10.0.0.1'] },
    { own: [ip] },
    { own: [ipv6] },
    { own: [network.nameserver] },
    { approvalId: randomUUID() },
    { contact: 'crawler@foreign.auditfixture' },
    { contact: 'crawler@' + domain + '\r\nsecret' },
    { rejectUnauthorized: false },
    { port: 8080 },
  ])
    assert.throws(() => publicHttpsGateway(profile, { ...network, ...extra }, noTraffic))
  for (const expiresAt of [1, Date.now() + 86_500_000])
    assert.throws(() => publicHttpsGateway({ ...profile, expiresAt }, network, noTraffic))
  for (const [cadence, days] of [
    ['hourly', 1],
    ['daily', 7],
    ['weekly', 28],
  ] as const) {
    const expiresAt = Date.now() + days * 86_400_000
    assert.ok(publicHttpsGateway({ ...profile, cadence, expiresAt }, network, noTraffic).ready())
    assert.throws(() =>
      publicHttpsGateway({ ...profile, cadence, expiresAt: expiresAt + 60_000 }, network, noTraffic),
    )
  }
  assert.equal(PublicHttpsProfile.safeParse({ ...profile, cadence: 'monthly' }).success, false)
  assert.throws(() => publicHttpsGateway(profile, network, { ...noTraffic, isolated: never }))
})

await test('a site crawl rate spaces requests and an ambiguous one stops the crawl', () => {
  const wildcard = 'User-agent: *\n'
  assert.equal(robots(wildcard + 'Crawl-delay: 1', true).delay, 1000)
  assert.equal(robots('User-agent: Other\nCrawl-delay: 2\n' + wildcard + 'Allow: /', true).delay, 0)
  assert.equal(robots(wildcard + 'Crawl-delay: 2.5', true).delay, 2500)
  assert.equal(robots(wildcard + 'Request-rate: 1/5s', true).delay, 5000)
  assert.equal(robots(wildcard + 'Request-rate: 6/1m\nCrawl-delay: 3', true).delay, 10000)
  for (const directive of ['Crawl-delay: unknown', 'Request-rate: 0/5s', 'Crawl-delay: 90000'])
    assert.throws(() => robots(wildcard + directive, true))
})

await test('incomplete or conflicting public settings cannot start or disclose any profile', async () => {
  const route = await socket()
  const options = {
    CF_PUBLIC_HTTPS_PROFILE: JSON.stringify(profile),
    CF_PUBLIC_HTTPS_NETWORK: JSON.stringify(network),
  }
  for (const settings of [
    { CF_PUBLIC_HTTPS_PROFILE: options.CF_PUBLIC_HTTPS_PROFILE },
    { CF_PUBLIC_HTTPS_NETWORK: options.CF_PUBLIC_HTTPS_NETWORK },
    { ...options, CF_PUBLIC_HTTPS_NETWORK: '{' },
    { ...options, CF_HTTPS_PROFILE: '{}' },
    { ...options, CF_PREVIEW_SLOT: '0' },
    { ...options, CF_PREVIEW_ORIGIN: 'http://garden.example' },
    { ...options, HTTPS_PROXY: 'forbidden' },
    { ...options, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
  ]) {
    const result = spawnSync(process.execPath, ['apps/worker/src/browser.ts'], {
      env: { ...settings, CF_FETCH_SOCKET: route },
      windowsHide: true,
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(result.status, 1)
    assert.equal(result.stderr.trim(), 'Fetch socket or isolation policy could not start')
    assert.equal(result.stdout, '')
  }
})

await test('the Linux namespace has only reviewed host routes and cannot change its own controls', () => {
  const state = {
    interfaces: [{ name: 'cf0', address: '93.184.216.12' }],
    status: 'CapEff:\t00000000\nCapPrm:\t00000000\nNoNewPrivs:\t1\nSeccomp:\t2\n',
    routes:
      'Iface Destination Gateway Flags RefCnt Use Metric Mask\n' +
      'cf0 0AD8B85D 00000000 0005 0 0 0 FFFFFFFF\n' +
      'cf0 0BD8B85D 00000000 0005 0 0 0 FFFFFFFF\n',
    ipv6: '00000000000000000000000000000000 00 00000000 lo\n',
  }
  verifyPublicIsolation(network, state)
  for (const extra of [
    { interfaces: [] },
    { interfaces: [...state.interfaces, { name: 'eth1', address: '10.0.0.2' }] },
    { interfaces: [{ name: 'cf0', address: '10.0.0.2' }] },
    { status: state.status.replace('00000000', '00000001') },
    { status: state.status.replace('Privs:\t1', 'Privs:\t0') },
    { status: state.status.replace('Seccomp:\t2', 'Seccomp:\t0') },
    { routes: state.routes.replace('FFFFFFFF', '00FFFFFF') },
    { routes: state.routes.replace('0AD8B85D', '0BD8B85D') },
    { routes: state.routes.replace('00000000', '0100000A') },
    { routes: state.routes.replace('cf0', 'eth0') },
    { routes: state.routes + 'cf0 00000000 0100000A 0003 0 0 0 00000000\n' },
    { ipv6: state.ipv6.replace('lo', 'cf0') },
    { routes: '' },
  ])
    assert.throws(() => verifyPublicIsolation(network, { ...state, ...extra }))
})

await test('a public approval never substitutes for the lab or admits a different tenant or host', async (t) => {
  const resolve = t.mock.fn(answer)
  const send = t.mock.fn(never)
  const service = publicHttpsGateway(profile, network, { isolated, resolve, send })
  const signal = AbortSignal.timeout(3000)
  assert.deepEqual(await service.fetchPage(job, signal), denied)
  assert.deepEqual(await service.fetchPage(job, signal, () => Promise.resolve(false)), denied)
  for (const other of [
    { origin: 'https://other.auditfixture' },
    { origin: 'http://' + domain },
    { path: '/login' },
    { binding: undefined },
    { binding: identity },
    { binding: { ...binding, approvalId: randomUUID() } },
    { binding: PublicHttpsBinding.parse({ ...binding, organizationId: randomUUID() }) },
    { binding: PublicHttpsBinding.parse({ ...binding, workspaceId: randomUUID() }) },
  ])
    assert.deepEqual(await service.fetchPage({ ...job, ...other }, signal, allow), denied)
  assert.equal(resolve.mock.callCount(), 0)
  assert.equal(send.mock.callCount(), 0)
})

await test('the worker checks the same approval before DNS and every GET, and keeps operator data private', async () => {
  const route = await socket()
  const calls: string[] = []
  const service = publicHttpsGateway(profile, network, {
    isolated,
    resolve: (host) => {
      calls.push('DNS ' + host)
      return answer()
    },
    send(url, address, policy, _signal, contact) {
      assert.equal(url.origin, origin)
      assert.equal(address, ip)
      assert.equal(contact, network.contact)
      calls.push(url.pathname)
      if (policy) return Promise.resolve({ status: 200, body: 'User-agent: *\nDisallow: /closed' })
      if (url.pathname === '/')
        return Promise.resolve({ status: 302, location: '/home', body: 'excluded' })
      const body =
        '<title>Garden</title><a href="/closed">No</a><script src="/code"></script>' +
        '<iframe src="/frame"></iframe><img src="http://169.254.169.254/"><a href="//other.auditfixture/">Out</a>'
      return Promise.resolve({ status: 200, body })
    },
  })
  await using bridge = await serveBridge(route, service)
  assert.ok(bridge.listening)
  assert.deepEqual(await checkBrowser(route), profile)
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
  const signal = AbortSignal.timeout(12000)
  const source = samples(undefined, localFetch(route))
  const input = { mode: 'http', pageLimit: 25 } as const
  for (const extra of [
    { publicApprovalId: null },
    { approvalId: identity.approvalId },
    { domain: 'other.auditfixture' },
    { origin: 'https://garden.example' },
  ]) {
    const result = await source.run(randomUUID(), input, signal, { ...target, ...extra }, allow)
    assert.ok(result && 'failure' in result && result.failure === 'denied')
  }
  const over = await source.run(randomUUID(), { ...input, pageLimit: 5001 }, signal, target, allow)
  assert.ok(over && 'failure' in over && over.failure === 'denied')
  assert.equal(calls.length, 0)
  const result = await source.run(randomUUID(), input, signal, target, () => {
    calls.push('check')
    return allow()
  })
  assert.ok(result && 'details' in result && result.details)
  assert.deepEqual(calls, [
    'check',
    'check',
    'DNS ' + domain,
    'check',
    '/robots.txt',
    'check',
    'DNS ' + domain,
    'check',
    '/',
    'check',
    'DNS ' + domain,
    'check',
    '/home',
    'check',
    // Rule set 13. The desktop request of the template sample passes the same checks.
    'check',
    'check',
    'DNS ' + domain,
    'check',
    '/home',
  ])
  assert.deepEqual(
    result.details.pages.map(({ path }) => path),
    ['/home'],
  )
  // Refused and off-site paths are skipped. Only a limit, the time or an abort cut a run.
  assert.equal(result.metrics.coverage, 'complete')
  assert.equal(result.charge, 0)
  assert.doesNotMatch(JSON.stringify(result), /excluded|169\.254|approvalId|crawler@|93\.184/)
})

await test('an unsafe DNS set or redirect cannot reach another endpoint or release its body', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const cases: [string, string[]][] = [
    ['http://' + domain + '/', [ip]],
    ['https://other.auditfixture/', [ip]],
    ['//169.254.169.254/', [ip]],
    ['/next?secret', [ip]],
    ['/api', [ip]],
    ['/next', []],
    ['/next', [ipv6]],
    ['/next', [ip, '10.0.0.1']],
    ['/next', [ip, '::ffff:169.254.169.254']],
    ['/next', [ip, '93.184.216.13']],
    ['/next', [ip, network.nameserver]],
    ['/next', [ip, ...network.own]],
    ['/next', Array<string>(17).fill(ip)],
  ]
  for (const [location, changed] of cases) {
    // Each case is its own run with its own deadline. Its host pool paces requests.
    const signal = AbortSignal.timeout(3000)
    let queries = 0
    const calls: string[] = []
    const service = publicHttpsGateway(profile, network, {
      isolated,
      resolve: () => Promise.resolve(++queries < 3 ? [ip] : changed),
      send: (url, address, policy) => {
        calls.push(address + url.pathname)
        now += 1001
        return Promise.resolve(
          policy ? { status: 404, body: '' } : { status: 302, location, body: 'private' },
        )
      },
    })
    assert.deepEqual(await service.fetchPage(job, signal, allow), denied)
    assert.equal(queries, location === '/next' ? 3 : 2)
    assert.deepEqual(calls, [ip + '/robots.txt', ip + '/'])
  }
})

await test('withdrawal before DNS or GET stops contact and lost isolation discards in-flight evidence', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (const stop of [
    'beforeDNS',
    'beforeGET',
    'isolation',
    'expired',
    'cancel',
    'robots',
    'overload',
  ]) {
    const controller = new AbortController()
    let online = true
    let queries = 0
    const calls: string[] = []
    const service = publicHttpsGateway(profile, network, {
      isolated() {
        if (!online) throw new Error('namespace changed')
      },
      resolve() {
        queries++
        return answer()
      },
      send(url, _address, policy) {
        calls.push(url.pathname)
        now += 1001
        if (policy)
          return Promise.resolve(
            stop === 'robots'
              ? { status: 200, body: 'User-agent: CrawlFoundry\nDisallow: /' }
              : { status: 404, body: '' },
          )
        if (stop === 'isolation') online = false
        if (stop === 'expired') now = profile.expiresAt
        if (stop === 'cancel') controller.abort()
        return Promise.resolve({ status: stop === 'overload' ? 429 : 200, body: 'withheld evidence' })
      },
    })
    const result = await service.fetchPage(job, controller.signal, () =>
      Promise.resolve(stop !== 'beforeDNS' && !(stop === 'beforeGET' && queries > 0)),
    )
    assert.deepEqual(result, {
      ok: false,
      reason:
        stop === 'robots'
          ? 'robots'
          : stop === 'cancel'
            ? 'unreachable'
            : stop === 'overload'
              ? 'throttled'
              : 'denied',
      ...(stop === 'overload' && { retryAfter: 2000, status: 429 }),
    })
    assert.equal(queries, stop === 'beforeDNS' ? 0 : ['beforeGET', 'robots'].includes(stop) ? 1 : 2)
    assert.deepEqual(
      calls,
      stop.startsWith('before') ? [] : stop === 'robots' ? ['/robots.txt'] : ['/robots.txt', '/'],
    )
    if (stop === 'expired') now = profile.expiresAt - 3_600_000
  }
})
