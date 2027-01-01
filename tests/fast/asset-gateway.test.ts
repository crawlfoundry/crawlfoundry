import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  AssetPath,
  AssetRequestPath,
  FetchJob,
  Fetched,
  HttpsBinding,
  ProofPath,
  PublicHttpsBinding,
  assetEncoding,
  assetRequestLimit,
  type PublicHttpsProfile,
} from '@crawlfoundry/contracts/fetch'
import {
  AssetPath as RelationAssetPath,
  PageRelations,
  ProofPath as RelationProofPath,
} from '@crawlfoundry/contracts/page-relations'
import { publicHttpsGateway, readResponse } from '@crawlfoundry/worker/gateway'
import { message } from './gateway-message.ts'

// Fictitious site, in-memory responses only. No listener, DNS or outbound connection.
const domain = 'orchard.auditfixture'
const origin = 'https://' + domain
const identity = HttpsBinding.parse({
  organizationId: randomUUID(),
  workspaceId: randomUUID(),
  approvalId: randomUUID(),
})
const binding = PublicHttpsBinding.parse({ ...identity, kind: 'public' })
const profile: PublicHttpsProfile = { ...binding, origin, expiresAt: Date.now() + 3600000 }
const ip = '93.184.216.20'
const network = {
  approvalId: binding.approvalId,
  contact: 'crawler@' + domain,
  destinations: [ip],
  nameserver: '93.184.216.21',
  own: ['93.184.216.22'],
}
const job = { run: randomUUID(), origin, path: '/static/logo.png', binding, resource: 'asset' } as const
const allow = () => Promise.resolve(true)
const isolated = () => undefined
const skipped = { ok: false, reason: 'unsupported' }
const denied = { ok: false, reason: 'denied' }

await test('asset requests accept only stored safe static image, script and stylesheet paths', () => {
  assert.equal(assetRequestLimit, 500)
  assert.equal(RelationProofPath, ProofPath)
  assert.equal(RelationAssetPath, AssetPath)
  for (const path of [
    '/static/logo.png',
    '/img/Photo.JPEG',
    '/img/a.jpg',
    '/img/a.webp',
    '/img/a.avif',
    '/img/a.svg',
    '/img/a.gif',
    '/favicon.ico',
    '/css/site.min.css',
    '/js/app.js',
    '/js/app.MJS',
  ])
    assert.equal(AssetRequestPath.safeParse(path).success, true, path)
  for (const path of [
    '/',
    '/static/',
    '/a.txt',
    '/a.html',
    '/a.json',
    '/a.svgz',
    '/file.pdf',
    '/a.png/',
    '/a.png?v=1',
    '/a.png#x',
    '/.png',
    '/a/../b.png',
    '//foreign.example/a.png',
    '/x%2fy.png',
    '/api/a.js',
    '/token/a.png',
    '/assets/session-a.css',
    '/robots.txt',
    '/crawl-foundry-verification.txt',
  ])
    assert.equal(AssetRequestPath.safeParse(path).success, false, path)
})

await test('asset jobs need the public approval and stay within include and exclude rules', () => {
  assert.equal(FetchJob.safeParse(job).success, true)
  for (const scope of [
    { include: ['/static'] },
    { include: ['/blog', '/static'] },
    { include: ['/static/logo.png'] },
    { include: ['/static'], exclude: ['/static/fonts'] },
    { exclude: ['/blog'] },
    { maxDepth: 1 },
  ])
    assert.equal(FetchJob.safeParse({ ...job, scope }).success, true, JSON.stringify(scope))
  for (const change of [
    { binding: undefined },
    { binding: identity },
    { origin: 'http://' + domain },
    { verification: 'a'.repeat(64) },
    { scope: { exclude: ['/static'] } },
    { scope: { include: ['/blog'] } },
    { scope: { include: ['/stat'] } },
    { scope: { include: ['/static'], exclude: ['/static/logo.png'] } },
    { path: '/index.html' },
    { path: '/static/logo.png?v=2' },
  ])
    assert.equal(FetchJob.safeParse({ ...job, ...change }).success, false, JSON.stringify(change))
  // Renderer scripts and sitemaps keep their earlier exemption from include rules.
  const blog = { include: ['/blog'] }
  for (const [resource, path] of [
    ['script', '/js/app.js'],
    ['sitemap', '/sitemap.xml'],
  ] as const) {
    assert.equal(FetchJob.safeParse({ ...job, resource, path, scope: blog }).success, true, resource)
    const excluded = { exclude: [path.slice(0, path.lastIndexOf('/')) || path] }
    assert.equal(FetchJob.safeParse({ ...job, resource, path, scope: excluded }).success, false)
  }
  // Pages without a resource still need the include rules.
  const page = { run: job.run, origin, path: '/shop/a', binding, scope: blog }
  assert.equal(FetchJob.safeParse(page).success, false)
  assert.equal(FetchJob.safeParse({ ...page, path: '/blog/a' }).success, true)
})

await test('asset redirects carry only a status and page results stay unchanged', () => {
  const reply = { ok: true, path: job.path, status: 301, redirects: 0, html: '', asset: true }
  assert.equal(Fetched.safeParse(reply).success, true)
  for (const change of [
    { asset: undefined },
    { asset: false },
    { delivery: { cache: false } },
    { html: 'x' },
    { redirects: 1 },
    { csp: ["default-src 'none'"] },
  ])
    assert.equal(Fetched.safeParse({ ...reply, ...change }).success, false)
})

await test('stored asset proof keeps earlier runs and bounds the optional status', () => {
  const image = { kind: 'image', path: '/a.png', alt: 'present', width: 10, height: 10, lazy: false }
  const style = { kind: 'style', path: '/a.css' }
  for (const httpStatus of [undefined, null, 200, 301, 404, 599]) {
    const assets = [
      { ...image, ...(httpStatus !== undefined && { httpStatus }) },
      { ...style, ...(httpStatus !== undefined && { httpStatus }) },
    ]
    assert.equal(PageRelations.safeParse({ assets }).success, true, String(httpStatus))
  }
  for (const httpStatus of [0, 199, 600, 200.5, '200'])
    assert.equal(PageRelations.safeParse({ assets: [{ ...style, httpStatus }] }).success, false)
})

await test('asset responses close after the headers and never expose a body or Location', async () => {
  for (const path of ['/app.js', '/module.mjs', '/style.css'])
    assert.equal(assetEncoding(path), 'gzip, deflate, br')
  for (const path of ['/logo.svg', '/image.png', '/font.woff2'])
    assert.equal(assetEncoding(path), 'identity')
  const compressed = message('text/javascript', '', {
    'content-length': ['300000'],
    'content-encoding': ['br'],
  })
  assert.deepEqual(await readResponse(compressed, false, 'asset'), {
    status: 200,
    body: '',
    assetBytes: 300000,
    delivery: { type: 'script', cache: false },
  })
  const limited = message('text/plain', '', { 'retry-after': ['9'] }, 429)
  assert.deepEqual(await readResponse(limited, false, 'asset'), {
    status: 429,
    body: '',
    retryAfter: 9000,
  })
  const large = message('image/png', '', { 'content-length': ['1000001'] })
  const response = await readResponse(large, false, 'asset')
  assert.deepEqual(response, {
    status: 200,
    body: '',
    assetBytes: 1000001,
    delivery: { type: 'image', cache: false },
  })
  assert.equal(large.destroyed, true)
  const reply = { ok: true, path: job.path, redirects: 0, status: 200, html: '', assetBytes: 1000001 }
  assert.equal(Fetched.safeParse({ ...reply, asset: true }).success, true)
  assert.equal(Fetched.safeParse(reply).success, false)
  assert.equal(Fetched.safeParse({ ...reply, asset: true, status: 302 }).success, false)
  const image = message('image/png', Buffer.alloc(1024), {}, 200)
  assert.deepEqual(await readResponse(image, false, 'asset'), {
    status: 200,
    body: '',
    delivery: { type: 'image', cache: false },
  })
  assert.equal(image.destroyed, true)
  const moved = message('text/html', '', { location: ['https://elsewhere.example/'] }, 302)
  assert.deepEqual(await readResponse(moved, false, 'asset'), { status: 302, body: '' })
  const bare = message('text/html', '', {}, 301)
  assert.deepEqual(await readResponse(bare, false, 'asset'), { status: 301, body: '' })
  for (const status of [0, 101, 600])
    await assert.rejects(readResponse(message('text/html', '', {}, status), false, 'asset'), {
      message: 'unsupported',
    })
  // For pages a redirect without a single Location is a broken redirect of that
  // page (rule set 7), stored as a failed page instead of ending the run.
  await assert.rejects(readResponse(message('text/html', '', {}, 301), false), { message: 'redirect' })
})

await test('file measurements use only unambiguous types, cache presence and time to headers', async () => {
  const css = message('Text/CSS; charset=utf-8', 'ignored', {
    'content-length': ['0'],
    'cache-control': ['no-store'],
    'x-private': ['ignored'],
  })
  const { delivery, ...rest } = await readResponse(css, false, 'asset', false, performance.now() - 801)
  assert.ok(css.destroyed && delivery?.ttfb !== undefined && delivery.ttfb > 800)
  assert.deepEqual(rest, { status: 200, body: '', assetBytes: 0 })
  assert.deepEqual(delivery, { type: 'style', cache: true, ttfb: delivery.ttfb })
  const html = message('text/html', '', { expires: ['0'] })
  assert.deepEqual((await readResponse(html, false, 'asset')).delivery, { type: 'html', cache: true })
  for (const fields of [[], ['application/octet-stream'], ['text/html', 'text/css']]) {
    const reply = message(undefined, '', { 'content-type': fields })
    assert.deepEqual((await readResponse(reply, false, 'asset')).delivery, { cache: false })
  }
  const base = { ok: true, path: job.path, redirects: 0, status: 200, html: '', delivery }
  assert.equal(Fetched.safeParse(base).success, false)
  assert.equal(Fetched.safeParse({ ...base, asset: true }).success, true)
  for (const extra of [{ type: 'unknown' }, { private: 'ignored' }, { ttfb: -1 }, { cache: null }])
    assert.equal(
      Fetched.safeParse({ ...base, asset: true, delivery: { ...delivery, ...extra } }).success,
      false,
    )
})

await test('asset jobs are denied before any contact without a valid approval or permit', async () => {
  const never = () => assert.fail('Unexpected contact')
  const { fetchPage } = publicHttpsGateway(profile, network, { isolated, resolve: never, send: never })
  const signal = AbortSignal.timeout(3000)
  assert.deepEqual(await fetchPage(job, signal), denied)
  assert.deepEqual(await fetchPage(job, signal, () => Promise.resolve(false)), denied)
  assert.deepEqual(await fetchPage({ ...job, binding: identity }, signal, allow), denied)
  assert.deepEqual(await fetchPage({ ...job, path: '/static/data.json' }, signal, allow), denied)
  for (const scope of [{ include: ['/blog'] }, { exclude: ['/static'] }])
    assert.deepEqual(await fetchPage({ ...job, scope }, signal, allow), denied)
  assert.deepEqual(
    await fetchPage({ ...job, binding: { ...binding, approvalId: randomUUID() } }, signal, allow),
    denied,
  )
})

await test('the gateway reports one status per file, never follows a redirect or repeats a GET', async () => {
  const calls: { path: string; resource?: string }[] = []
  const statuses: Record<string, number> = {
    '/static/logo.png': 302,
    '/static/site.css': 404,
    '/static/app.js': 429,
  }
  const { fetchPage } = publicHttpsGateway(profile, network, {
    isolated,
    resolve: () => Promise.resolve([ip]),
    send(url, address, policy, _signal, contact, resource) {
      assert.equal(address, ip)
      assert.equal(contact, network.contact)
      calls.push({ path: url.pathname, ...(resource && { resource }) })
      if (policy) return readResponse(message('text/plain', 'User-agent: *\nDisallow: /closed/'), policy)
      const fields = { location: ['/static/elsewhere.png'] }
      return readResponse(
        message('text/html', '<p>not stored</p>', fields, statuses[url.pathname]),
        policy,
        resource,
      )
    },
  })
  const signal = AbortSignal.timeout(15000)
  const run = randomUUID()
  const at = (path: string) => fetchPage({ ...job, run, path }, signal, allow)
  const moved = await at('/static/logo.png')
  assert.deepEqual(Fetched.parse(moved), {
    ok: true,
    path: '/static/logo.png',
    status: 302,
    redirects: 0,
    html: '',
    asset: true,
  })
  assert.deepEqual(await at('/static/logo.png'), skipped)
  assert.deepEqual(await at('/closed/a.png'), { ok: false, reason: 'robots' })
  assert.deepEqual(Fetched.parse(await at('/static/site.css')), {
    ok: true,
    path: '/static/site.css',
    status: 404,
    redirects: 0,
    html: '',
    asset: true,
  })
  // Rate limiting stays unmeasured, never a success or a missing file. The host pauses.
  assert.deepEqual(await at('/static/app.js'), {
    ok: false,
    reason: 'throttled',
    retryAfter: 2000,
    status: 429,
  })
  assert.deepEqual(calls, [
    { path: '/robots.txt' },
    { path: '/static/logo.png', resource: 'asset' },
    { path: '/static/site.css', resource: 'asset' },
    { path: '/static/app.js', resource: 'asset' },
  ])
})

await test('each run admits at most 500 distinct asset files', async () => {
  const calls: string[] = []
  const { fetchPage } = publicHttpsGateway(profile, network, {
    isolated,
    resolve: () => Promise.resolve([ip]),
    send(url, _address, policy) {
      calls.push(url.pathname)
      assert.equal(policy, true)
      return readResponse(message('text/plain', 'User-agent: *\nDisallow: /closed/'), policy)
    },
  })
  const signal = AbortSignal.timeout(10000)
  const run = randomUUID()
  const at = (path: string, scope?: { include: string[] }) =>
    fetchPage({ ...job, run, path, ...(scope && { scope }) }, signal, allow)
  const robotsRefusal = { ok: false, reason: 'robots' }
  // Parallel files share the host pool and each uses one of the 500. An invalid
  // or out-of-scope job is denied without using one.
  assert.deepEqual(await Promise.all([at('/closed/0.png'), at('/closed/1.png')]), [
    robotsRefusal,
    robotsRefusal,
  ])
  assert.deepEqual(await at('/closed/2.png', { include: ['/blog'] }), denied)
  assert.deepEqual(await at('/closed/3.png?v=1'), denied)
  // Disallowed files still count, so no request reaches the site after robots.txt.
  for (let index = 2; index < assetRequestLimit; index++)
    assert.deepEqual(await at(`/closed/${index}.png`), robotsRefusal)
  assert.deepEqual(await at('/static/next.png'), skipped)
  assert.deepEqual(await at('/closed/1.png'), skipped)
  assert.deepEqual(calls, ['/robots.txt'])
})

await test('a fallback address after a refused connect never adds a file or repeats a GET', async () => {
  const fallback = '93.184.216.24'
  const calls: string[] = []
  const { fetchPage } = publicHttpsGateway(
    profile,
    { ...network, destinations: [ip, fallback] },
    {
      isolated,
      resolve: () => Promise.resolve([ip, fallback]),
      send(url, address, policy, _signal, _contact, resource) {
        calls.push(`${address} ${url.pathname}`)
        if (policy) return readResponse(message('text/plain', 'User-agent: *\nAllow: /'), policy)
        // Only a refused TCP connect, never an HTTP response, switches the address.
        if (address === ip)
          return Promise.reject(
            Object.assign(new Error('connect'), { syscall: 'connect', code: 'ECONNREFUSED' }),
          )
        return readResponse(
          message('image/png', Buffer.alloc(16), { 'content-length': ['16'] }),
          policy,
          resource,
        )
      },
    },
  )
  const signal = AbortSignal.timeout(15000)
  const run = randomUUID()
  const at = (path: string) => fetchPage({ ...job, run, path }, signal, allow)
  const reply = {
    ok: true,
    path: '/static/logo.png',
    status: 200,
    redirects: 0,
    html: '',
    asset: true,
    assetBytes: 16,
    delivery: { type: 'image', cache: false },
  }
  assert.deepEqual(await at('/static/logo.png'), reply)
  assert.deepEqual(await at('/static/logo.png'), skipped)
  assert.deepEqual(await at('/static/site.css'), { ...reply, path: '/static/site.css' })
  assert.deepEqual(calls, [
    `${ip} /robots.txt`,
    `${ip} /static/logo.png`,
    `${fallback} /static/logo.png`,
    `${fallback} /static/site.css`,
  ])
})
