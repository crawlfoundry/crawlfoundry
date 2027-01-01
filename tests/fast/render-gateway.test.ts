import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  FetchJob,
  Fetched,
  HttpsBinding,
  PublicHttpsBinding,
  type PublicHttpsProfile,
} from '@crawlfoundry/contracts/fetch'
import { publicHttpsGateway, readResponse } from '@crawlfoundry/worker/gateway'
import { message } from './gateway-message.ts'

const domain = 'garden.auditfixture'
const origin = 'https://' + domain
const identity = HttpsBinding.parse({
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  approvalId: randomUUID(),
})
const binding = PublicHttpsBinding.parse({ ...identity, kind: 'public' })
const profile: PublicHttpsProfile = { ...binding, origin, expiresAt: Date.now() + 3600000 }
const ip = '93.184.216.10'
const network = {
  approvalId: binding.approvalId,
  contact: 'crawler@' + domain,
  destinations: [ip],
  nameserver: '93.184.216.11',
  own: ['93.184.216.12'],
}
const job = { run: randomUUID(), origin, path: '/assets/page.mjs', binding, resource: 'script' } as const
const allow = () => Promise.resolve(true)
const isolated = () => undefined
const denied = { ok: false, reason: 'denied' }

// In-memory response only. No listener, DNS resolution or outbound connection.

await test('unreadable robots never authorizes a request', async () => {
  for (const policy of [
    message('text/plain', '', { 'content-encoding': ['unknown'] }),
    message('text/plain', '', { location: ['/robots.txt'] }, 301),
    message('text/plain', ' '.repeat(524289)),
    message('text/plain', Buffer.from([0xff])),
  ]) {
    const paths: string[] = []
    const { fetchPage } = publicHttpsGateway(profile, network, {
      isolated,
      resolve: () => Promise.resolve([ip]),
      send(url) {
        paths.push(url.pathname)
        return readResponse(policy, true)
      },
    })
    assert.deepEqual(await fetchPage(job, AbortSignal.timeout(3000), allow), {
      ok: false,
      reason: 'robots',
      unreadable: true,
    })
    assert.deepEqual(paths, ['/robots.txt'])
  }
})

await test('scripts require a public approval, a clean script path and a current permit before DNS', async () => {
  const never = () => assert.fail('Unexpected contact')
  const { fetchPage } = publicHttpsGateway(profile, network, { isolated, resolve: never, send: never })
  const signal = AbortSignal.timeout(3000)
  for (const change of [
    { binding: undefined },
    { binding: identity },
    { origin: 'http://' + domain },
    { verification: 'a'.repeat(64) },
    { resource: false },
    ...[
      '/page.css',
      '/file.js/',
      '/file.js?token=1',
      '/api/main.js',
      '//foreign.example/a.js',
      '/x%2fy.js',
      '/path#fragment.js',
      'https://user:pass@' + domain + '/a.js',
    ].map((path) => ({ path })),
  ])
    assert.equal(FetchJob.safeParse({ ...job, ...change }).success, false)
  assert.deepEqual(await fetchPage(job, signal), denied)
  assert.deepEqual(await fetchPage(job, signal, () => Promise.resolve(false)), denied)
  assert.deepEqual(
    await fetchPage({ ...job, binding: { ...binding, approvalId: randomUUID() } }, signal, allow),
    denied,
  )
  assert.deepEqual(
    await fetchPage({ ...job, origin: 'https://other.auditfixture' }, signal, allow),
    denied,
  )
})

await test('the public route pins every script GET, shares its rate limit and returns UTF-8 text only', async () => {
  const calls: { path: string; at: number }[] = []
  const scriptText = 'document.title = "Frühling"'
  let permits = 0
  const { fetchPage } = publicHttpsGateway(profile, network, {
    isolated,
    resolve(host) {
      assert.equal(host, domain)
      return Promise.resolve([ip])
    },
    send(url, address, policy, _signal, contact, script) {
      calls.push({ path: url.pathname, at: Date.now() })
      assert.equal(address, ip)
      assert.equal(url.origin, origin)
      assert.equal(contact, network.contact)
      if (policy) {
        assert.equal(script, undefined)
        return readResponse(message('text/plain', 'User-agent: *\nDisallow: /closed'), policy)
      }
      assert.equal(script, 'script')
      return readResponse(
        message('application/javascript; charset="UTF-8"', scriptText, {
          'content-security-policy': ["script-src 'none'"],
          'x-robots-tag': ['none'],
        }),
        policy,
        script,
      )
    },
  })
  const authorize = () => {
    permits++
    return allow()
  }
  const signal = AbortSignal.timeout(10000)
  const result = await fetchPage(job, signal, authorize)
  assert.deepEqual(Fetched.parse(result), {
    ok: true,
    path: job.path,
    status: 200,
    redirects: 0,
    html: scriptText,
  })
  assert.deepEqual(
    calls.map((row) => row.path),
    ['/robots.txt', job.path],
  )
  // The host bucket allows three requests per second after the first.
  assert.ok(calls[0] && calls[1] && calls[1].at - calls[0].at >= 320)
  assert.equal(permits, 4)
  assert.deepEqual(await fetchPage({ ...job, path: '/closed/main.js' }, signal, authorize), {
    ok: false,
    reason: 'robots',
  })
  assert.equal(calls.length, 2)
  assert.equal(permits, 4)
})

await test('script redirects, wrong media, invalid UTF-8 and oversized responses fail closed', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const calls: string[] = []
  const { fetchPage } = publicHttpsGateway(profile, network, {
    isolated,
    resolve: () => Promise.resolve([ip]),
    send(url, _address, policy, _signal, _contact, script) {
      now += 1001
      calls.push(url.pathname)
      if (policy) return Promise.resolve({ status: 404, body: '' })
      if (url.pathname === '/redirect.js')
        return readResponse(
          message('text/javascript', 'ignored', { location: ['/other.js'] }, 302),
          policy,
          script,
        )
      const type = url.pathname === '/html.js' ? 'text/html' : 'text/javascript'
      return readResponse(message(type, 'ignored'), policy, script)
    },
  })
  const signal = AbortSignal.timeout(3000)
  assert.deepEqual(await fetchPage({ ...job, path: '/redirect.js' }, signal, allow), denied)
  assert.deepEqual(await fetchPage({ ...job, path: '/html.js' }, signal, allow), {
    ok: false,
    reason: 'unsupported',
  })
  let checks = 0
  assert.deepEqual(await fetchPage(job, signal, () => Promise.resolve(++checks === 1)), denied)
  assert.equal(checks, 2)
  assert.deepEqual(calls, ['/robots.txt', '/redirect.js', '/html.js'])
  for (const invalid of [
    message('text/javascript; charset=iso-8859-1', 'ignored'),
    message('application/ecmascript', 'ignored'),
    message('application/javascript', Buffer.from([255])),
    message('text/javascript', 'ignored', { 'content-type': ['text/javascript', 'text/html'] }),
  ])
    await assert.rejects(readResponse(invalid, false, 'script'), { message: 'unsupported' })
  const limit = 'ä'.repeat(262144)
  assert.equal((await readResponse(message('text/javascript', limit), false, 'script')).body, limit)
  await assert.rejects(readResponse(message('text/javascript', limit + '!'), false, 'script'), {
    message: 'oversize',
  })
})

await test('HTML forwards every enforcing CSP and scoped robots restrictions, with no automatic script fetch', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const html = '<script src="/assets/page.mjs"></script>'
  const csp = ["default-src 'self'", "script-src 'nonce-a,b'"]
  const calls: string[] = []
  const { fetchPage } = publicHttpsGateway(profile, network, {
    isolated,
    resolve: () => Promise.resolve([ip]),
    send(url, _address, policy) {
      now += 1001
      calls.push(url.pathname)
      if (policy) return Promise.resolve({ status: 404, body: '' })
      return readResponse(
        message('text/html', html, {
          'content-security-policy': csp,
          'content-security-policy-report-only': ["script-src 'none'"],
          'x-robots-tag': ['googlebot: noindex, nofollow', 'max-snippet: 20, NOFOLLOW'],
          'set-cookie': ['private'],
          'x-other': ['hidden'],
        }),
        policy,
      )
    },
  })
  const result = await fetchPage(
    { ...job, path: '/', resource: undefined },
    AbortSignal.timeout(3000),
    allow,
  )
  // The response time varies. The security bit mask has CSP only.
  assert.ok(result.ok && result.elapsed !== undefined && result.headers === 2)
  const fields: Record<string, unknown> = { ...Fetched.parse(result) }
  delete fields.elapsed
  delete fields.headers
  assert.deepEqual(fields, {
    ok: true,
    path: '/',
    status: 200,
    redirects: 0,
    html,
    csp,
    robots: { noindex: false, nofollow: true, googlebot: { noindex: true, nofollow: true } },
  })
  assert.deepEqual(calls, ['/robots.txt', '/'])
  for (const field of ['googlebot: noindex', 'googlebot: none', 'bingbot: noindex, nofollow', 'all']) {
    const reply = await readResponse(message('text/html', html, { 'x-robots-tag': [field] }), false)
    const robots =
      field === 'all'
        ? undefined
        : {
            noindex: false,
            nofollow: false,
            [field.split(':')[0]!]: { noindex: true, nofollow: field !== 'googlebot: noindex' },
          }
    // A ban on indexing also counts as a ban on use by an AI.
    assert.deepEqual(reply, { status: 200, body: html, ...(robots && { robots, reserved: true }) })
  }
  for (const field of ['none', '*: noindex, nofollow', 'NOINDEX NOFOLLOW']) {
    const reply = await readResponse(message('text/html', html, { 'x-robots-tag': [field] }), false)
    assert.deepEqual(reply.robots, { noindex: true, nofollow: true })
  }
  assert.equal(Fetched.safeParse({ ...result, csp: ['ok\r\nUnexpected: header'] }).success, false)
})

await test('one approved standby address can replace a failed TCP connect before the first byte', async () => {
  const backup = '93.184.216.13'
  const unreachable = Object.assign(new Error('connect'), { syscall: 'connect', code: 'ECONNREFUSED' })
  for (const scenario of ['connect', 'tls', 'body', 'server', 'revoked', 'mixed'] as const) {
    const calls: string[] = []
    let permits = 0
    const { fetchPage } = publicHttpsGateway(
      profile,
      { ...network, destinations: [ip, backup] },
      {
        isolated,
        resolve: () => Promise.resolve(scenario === 'mixed' ? [ip, backup, '127.0.0.1'] : [ip, backup]),
        send: (target, address) => {
          calls.push(target.pathname + ' ' + address)
          if (address === ip) {
            if (scenario === 'server') return Promise.resolve({ status: 503, body: '' })
            if (scenario === 'tls') throw Object.assign(new Error(), { code: 'CERT_HAS_EXPIRED' })
            if (scenario === 'body')
              throw Object.assign(new Error(), { code: 'ECONNRESET', syscall: 'read' })
            throw unreachable
          }
          return Promise.resolve({ status: 200, body: '' })
        },
      },
    )
    const reply = await fetchPage(job, AbortSignal.timeout(6000), () =>
      Promise.resolve(++permits !== 3 || scenario !== 'revoked'),
    )
    assert.deepEqual(
      calls,
      scenario === 'mixed'
        ? []
        : scenario === 'connect'
          ? ['/robots.txt ' + ip, '/robots.txt ' + backup, job.path + ' ' + backup]
          : ['/robots.txt ' + ip],
    )
    assert.equal(reply.ok, scenario === 'connect')
    if (scenario === 'revoked' || scenario === 'mixed') assert.deepEqual(reply, denied)
    if (scenario === 'connect') assert.equal(permits, 5)
  }
})

await test('XML discovery requires approved public XML paths and the expected response type', async () => {
  const base = { ...job, path: '/sitemap.xml', resource: 'sitemap' }
  assert.equal(FetchJob.safeParse(base).success, true)
  for (const patch of [
    { binding: undefined },
    { binding: identity },
    { path: '/private' },
    { path: '/file.xml?user=1' },
    { verification: 'b'.repeat(64) },
  ]) {
    assert.equal(FetchJob.safeParse({ ...base, ...patch }).success, false)
  }
  // A sitemap is judged by its content and reduced to its root and loc entries.
  for (const type of ['application/xml', 'text/xml; charset=utf-8', 'text/html', '', undefined])
    assert.equal(
      (await readResponse(message(type, '<urlset/>'), false, 'sitemap')).body,
      '<urlset></urlset>',
    )
  await assert.rejects(
    readResponse(
      message('application/xml', '<!DOCTYPE x [<!ENTITY a "b">]><urlset/>'),
      false,
      'sitemap',
    ),
  )
})

await test('page restrictions are rechecked before a redirect can leave the chosen path', async () => {
  const paths: string[] = []
  const { fetchPage } = publicHttpsGateway(profile, network, {
    isolated,
    resolve: () => Promise.resolve([ip]),
    send: (url) => {
      paths.push(url.pathname)
      return Promise.resolve(
        url.pathname === '/robots.txt'
          ? { status: 404, body: '' }
          : { status: 302, body: '', location: '/blog/archiv/page' },
      )
    },
  })
  const page = {
    origin,
    run: job.run,
    binding,
    path: '/blog',
    scope: { include: ['/blog'], exclude: ['/blog/archiv'] },
  }
  const signal = AbortSignal.timeout(6000)
  for (const path of ['/blogger', '/blog/%61rchiv', '/blog/archiv/new', '/blog//archiv', '/blog/%zz']) {
    assert.deepEqual(await fetchPage({ ...page, path }, signal, allow), denied)
  }
  assert.deepEqual(paths, [])
  assert.deepEqual(await fetchPage(page, signal, allow), { ok: false, reason: 'unsupported' })
  assert.deepEqual(paths, ['/robots.txt', '/blog'])
  assert.equal(FetchJob.safeParse({ ...page, binding: identity }).success, false)
  assert.equal(FetchJob.safeParse({ ...page, binding: undefined }).success, false)
})
