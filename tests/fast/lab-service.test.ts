import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request, type IncomingMessage } from 'node:http'
import { text } from 'node:stream/consumers'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { LabMeasurement } from '@crawlfoundry/contracts/audit-performance'
import {
  LabMeasureInput,
  LabMeasureOutput,
  LabMetrics,
  labTimeoutBounds,
  labUrls,
} from '@crawlfoundry/contracts/lab'
import {
  browserLaunchArgs,
  cacheLifetime,
  cleanLabProfiles,
  diagnose,
  labAgent,
  LabBrowserRunner,
  sanitizeBrowserEnv,
} from '../../apps/lab/src/measure.ts'
import { LabPool, poolOptions } from '../../apps/lab/src/pool.ts'
import { labScore } from '../../apps/lab/src/score.ts'
import { serve } from '../../apps/lab/src/service.ts'
import { fixedResolver, parseOwnIps, selectPublicAddress } from '../../apps/lab/src/targets.ts'

const origin = 'https://garden.auditfixture'
const secret = 'lab-test-secret-0123456789abcdef0123456789abcdef'

const measured = (measuredAt = Date.now()): LabMeasurement => ({
  state: 'measured',
  measuredAt,
  score: 94,
  ttfb: 90,
  fcp: 800,
  lcp: 1400,
  cls: 0.01,
  tbt: 20,
  tti: 2100,
  domContentLoaded: 750,
  load: 1500,
  mainThread: { total: 220, script: 80, layout: 40, style: 20 },
  longTasks: 0,
  domElements: 110,
  requests: 3,
  blocked: 0,
  transfer: {
    total: 1024,
    document: 512,
    script: 256,
    stylesheet: 128,
    image: 128,
    font: 0,
    media: 0,
    fetch: 0,
    other: 0,
  },
  document: {
    status: 200,
    transfer: 512,
    html: 1024,
    encoding: 'gzip',
    cacheControl: null,
    protocol: 'h2',
  },
  lcpElement: null,
  lcpPhases: null,
  diagnostics: { renderBlocking: [], cache: [], images: [] },
})

async function sendHttp(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string | number> = {},
  body?: string,
) {
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        agent: false,
        headers: {
          ...headers,
          ...(body !== undefined && { 'content-length': Buffer.byteLength(body) }),
        },
      },
      resolve,
    )
    req.once('error', reject)
    req.end(body)
  })
  return { status: res.statusCode ?? 0, headers: res.headers, body: await text(res) }
}

await test('lab cleanup only removes stale browser profiles', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lab-cleanup-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const old = await mkdtemp(join(root, 'cf-lab-'))
  await writeFile(join(old, 'Preferences'), '{}')
  const now = Math.floor(Date.now() / 1000) * 1000
  const cutoff = new Date(now - labTimeoutBounds.max)
  const stale = new Date(cutoff.getTime() - 1000)
  await utimes(old, stale, stale)
  for (const name of ['cf-lab-Ab1234', 'cf-lab-backup-long', 'other-Ab1234']) {
    const path = join(root, name)
    await mkdir(path)
    const time = name === 'cf-lab-Ab1234' ? cutoff : stale
    await utimes(path, time, time)
  }
  await writeFile(join(root, 'cf-lab-Ab1235'), '')
  await cleanLabProfiles(root, now)
  assert.deepEqual((await readdir(root)).sort(), [
    'cf-lab-Ab1234',
    'cf-lab-Ab1235',
    'cf-lab-backup-long',
    'other-Ab1234',
  ])
})

await test('lab contracts validate public targets and CF_LAB_URLS strictly', () => {
  assert.ok(LabMeasureInput.safeParse({ origin, path: '/' }).success)
  assert.ok(LabMeasureInput.safeParse({ origin, path: '/blog?page=2', timeout: 20_000 }).success)
  for (const bad of [
    { origin: 'https://127.0.0.1', path: '/' },
    { origin: 'http://garden.auditfixture', path: '/' },
    { origin: 'https://garden.auditfixture:8443', path: '/' },
    { origin: 'https://garden.example', path: '/' },
    { origin: 'https://service.internal', path: '/' },
    { origin, path: '/admin' },
    { origin, path: '/?token=secret' },
    { origin, path: '/', operationId: '00000000-0000-4000-8000-000000000001' },
  ])
    assert.equal(LabMeasureInput.safeParse(bad).success, false)

  assert.deepEqual(labUrls(undefined), [])
  assert.deepEqual(labUrls(''), [])
  assert.deepEqual(labUrls(' ,  '), [])
  assert.deepEqual(labUrls(' http://lab-1:8090 , http://lab-2:8090/, http://lab-1:8090 '), [
    'http://lab-1:8090',
    'http://lab-2:8090',
  ])
  for (const invalid of [
    'ftp://lab:8090',
    'http://user:pass@lab:8090',
    'http://lab:8090/measure',
    'http://lab:8090?a=1',
    '/srv/crawl/lab/lab.sock',
  ])
    assert.throws(() => labUrls(invalid))
})

await test('lab service requires Bearer secret, measures serially, queues and returns 429 with Retry-After', async (t) => {
  let active = 0
  let peak = 0
  let releaseFirst = () => {}
  const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve))
  let calls = 0

  const pool = new LabPool(
    {
      run: async () => {
        peak = Math.max(peak, ++active)
        if (++calls === 1) await firstHeld
        else await sleep(15)
        active--
        return { browser: 'HeadlessChrome/130.0', result: measured() }
      },
    },
    { ...poolOptions(), queue: 1, queueWaitMs: 5000 },
  )
  const server = await serve({ host: '127.0.0.1', port: 0, secret, pool })
  t.after(async () => {
    releaseFirst()
    server.close()
    server.closeAllConnections()
    await pool.close()
  })
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const port = addr.port

  assert.equal((await sendHttp(port, 'GET', '/health')).status, 204)
  assert.equal((await sendHttp(port, 'GET', '/metrics')).status, 401)
  assert.equal(
    (
      await sendHttp(
        port,
        'POST',
        '/measure',
        {
          'content-type': 'application/json',
          authorization: 'Bearer wrong-secret-value-0123456789abcdef',
        },
        JSON.stringify({ origin, path: '/' }),
      )
    ).status,
    401,
  )
  assert.equal(
    (
      await sendHttp(
        port,
        'POST',
        '/measure',
        { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
        JSON.stringify({ origin: 'https://127.0.0.1', path: '/' }),
      )
    ).status,
    400,
  )

  const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + secret }
  const p1 = sendHttp(port, 'POST', '/measure', headers, JSON.stringify({ origin, path: '/1' }))
  await sleep(20)
  const p2 = sendHttp(port, 'POST', '/measure', headers, JSON.stringify({ origin, path: '/2' }))
  await sleep(20)
  // One active + one queued fills queue:1 -> third request gets HTTP 429 with Retry-After.
  const p3 = await sendHttp(port, 'POST', '/measure', headers, JSON.stringify({ origin, path: '/3' }))
  assert.equal(p3.status, 429)
  assert.ok(Number(p3.headers['retry-after']) >= 1)

  const midMetrics = LabMetrics.parse(
    JSON.parse((await sendHttp(port, 'GET', '/metrics', { authorization: 'Bearer ' + secret })).body),
  )
  assert.equal(midMetrics.slots, 1)
  assert.equal(midMetrics.active, 1)
  assert.equal(midMetrics.queued, 1)
  assert.equal(midMetrics.rejected, 1)

  releaseFirst()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(r1.status, 200)
  assert.equal(r2.status, 200)
  assert.equal(LabMeasureOutput.parse(JSON.parse(r1.body)).result.state, 'measured')
  assert.equal(peak, 1)

  const endMetrics = LabMetrics.parse(
    JSON.parse((await sendHttp(port, 'GET', '/metrics', { authorization: 'Bearer ' + secret })).body),
  )
  assert.equal(endMetrics.measured, 2)
  assert.equal(endMetrics.active, 0)
  assert.equal(endMetrics.queued, 0)
})

await test('lab pool enforces queue timeout, memory pause and hang watchdog', async (t) => {
  let used = 50
  let stalled = 0
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const pool = new LabPool(
    {
      run: async () => {
        await held
        return { browser: null, result: { state: 'failed', reason: 'unavailable' } }
      },
    },
    { ...poolOptions(), queue: 2, queueWaitMs: 30, watchdogGraceMs: 25 },
    () => stalled++,
    () => ({ used, limit: 100 }),
  )
  t.after(async () => {
    release()
    await pool.close()
  })

  const first = pool.submit({ origin, path: '/a' }, AbortSignal.timeout(5000))
  await sleep(5)
  // Second job waits longer than queueWaitMs (30ms) and is rejected with retryAfter.
  const timedOut = await pool.submit({ origin, path: '/b' }, AbortSignal.timeout(5000))
  assert.ok('busy' in timedOut && timedOut.retryAfter >= 1)
  release()
  await first

  // Memory above pauseMemory (0.9) immediately refuses new work when idle.
  used = 95
  const paused = await pool.submit({ origin, path: '/c' }, AbortSignal.timeout(5000))
  assert.ok('busy' in paused)
  used = 50

  // A measurement hanging past timeout + watchdogGraceMs triggers stalled().
  const hanging = Promise.withResolvers<LabMeasureOutput>()
  t.after(() => hanging.resolve({ browser: null, result: { state: 'failed', reason: 'interrupted' } }))
  const hung = new LabPool(
    { run: () => hanging.promise },
    { ...poolOptions(), defaultTimeoutMs: 20, watchdogGraceMs: 10 },
    () => stalled++,
  )
  t.after(() => hung.close())
  hung
    .submit({ origin, path: '/hang', timeout: 10_000 }, AbortSignal.timeout(5000))
    .catch(() => undefined)
  await sleep(20)
  assert.equal(stalled, 0)
  // Verify with short defaultTimeoutMs and omitted timeout.
  const fastStall = new LabPool(
    { run: () => hanging.promise },
    { ...poolOptions(), defaultTimeoutMs: 20, watchdogGraceMs: 10 },
    () => stalled++,
  )
  t.after(() => fastStall.close())
  fastStall.submit({ origin, path: '/hang2' }, AbortSignal.timeout(5000)).catch(() => undefined)
  await sleep(60)
  assert.equal(stalled, 1)
})

await test('lab requests identify the device and a user request or the supplied contact', () => {
  const mobile = labAgent('131', false)
  assert.match(
    mobile,
    /Android.*Chrome\/131 Mobile Safari.*CrawlFoundry\/0\.1 \(user-requested site audit\)$/,
  )
  assert.match(labAgent('131', true), /X11.*Chrome\/131 Safari.*\(user-requested site audit\)$/)
  assert.equal(
    labAgent('131', false, 'crawler@site.example'),
    mobile.replace('user-requested site audit', '+mailto:crawler@site.example'),
  )
})

await test('lab security checks reject private, mixed, own and non-IPv4 DNS answers and enforce IP pinning', async () => {
  assert.equal(selectPublicAddress([], ['93.184.216.34']), '93.184.216.34')
  assert.equal(selectPublicAddress([], ['2606:2800:220:1::248', '93.184.216.34']), '93.184.216.34')
  assert.throws(() => selectPublicAddress(['93.184.216.34'], ['93.184.216.34']))
  assert.throws(() => parseOwnIps('not-an-ip'))
  assert.throws(() => fixedResolver('127.0.0.1'))
  assert.throws(() => fixedResolver('10.0.0.5'))
  for (const bad of [
    [],
    ['127.0.0.1'],
    ['10.0.0.1'],
    ['172.16.0.1'],
    ['192.168.1.1'],
    ['169.254.169.254'],
    ['100.64.0.1'],
    ['::ffff:127.0.0.1'],
    ['2606:2800:220:1::248'],
    ['93.184.216.34', '127.0.0.1'],
  ])
    assert.throws(() => selectPublicAddress([], bad), JSON.stringify(bad))

  const args = browserLaunchArgs('/tmp/cf-lab-test', 'garden.auditfixture', '93.184.216.34')
  assert.ok(
    args.includes('--host-resolver-rules=MAP garden.auditfixture 93.184.216.34, MAP * ~NOTFOUND'),
  )
  assert.ok(args.includes('--no-proxy-server'))
  assert.ok(args.includes('--webrtc-ip-handling-policy=disable_non_proxied_udp'))

  const cleanEnv = sanitizeBrowserEnv({
    PATH: '/usr/bin',
    HTTP_PROXY: 'http://127.0.0.1:8888',
    https_proxy: 'http://127.0.0.1:8888',
    NODE_TLS_REJECT_UNAUTHORIZED: '0',
    CF_LAB_SECRET: secret,
  })
  assert.equal(cleanEnv.PATH, '/usr/bin')
  assert.equal(cleanEnv.HTTP_PROXY, undefined)
  assert.equal(cleanEnv.https_proxy, undefined)
  assert.equal(cleanEnv.NODE_TLS_REJECT_UNAUTHORIZED, undefined)
  assert.equal(cleanEnv.CF_LAB_SECRET, undefined)

  // Private DNS resolution fails closed as 'blocked' without spawning any browser executable.
  const runner = new LabBrowserRunner({
    executable: '/nonexistent/chromium-must-not-spawn',
    resolve: () => Promise.resolve(['93.184.216.34', '127.0.0.1']),
  })
  const blocked = await runner.run({ origin, path: '/' }, AbortSignal.timeout(3000))
  assert.deepEqual(blocked, { browser: null, result: { state: 'failed', reason: 'blocked' } })

  // Diagnostic path scrubbing and scoring work identically outside core/database.
  assert.equal(cacheLifetime({ 'Cache-Control': 'public, max-age=3600' }), 3600)
  assert.equal(cacheLifetime({ 'cache-control': 'no-store' }), 0)
  assert.equal(labScore({ fcp: 1000, lcp: 1200, tbt: 0, cls: 0 }), 100)
  const diag = diagnose(
    origin,
    [
      {
        url: origin + '/assets/secret-token-path.js',
        type: 'script',
        start: 0,
        end: 100,
        bytes: 12_000,
        status: 200,
        headers: { 'cache-control': 'max-age=60' },
      },
      {
        url: 'https://foreign.auditfixture/app.js',
        type: 'script',
        start: 0,
        end: 100,
        bytes: 12_000,
        status: 200,
      },
    ],
    {
      lab: { lcp: null, shifts: [], long: [], fcp: 100 },
      now: 200,
      dpr: 1,
      dom: 10,
      nav: null,
      resources: [[origin + '/assets/app.js?token=1', 'script', 0, 10, 50, 100, 'blocking', 100]],
      images: [],
    },
  )
  assert.equal(diag.renderBlocking[0]?.path, '/assets/app.js')
  assert.equal(diag.cache.length, 1)
  assert.equal(diag.cache[0]?.path, null)
})

await test('lab compose overlay isolates the service with replicas and without state, cache or bridge access', async () => {
  const base = await readFile('deploy/templates/compose.yaml', 'utf8')
  assert.doesNotMatch(base, /CF_LAB_/)
  const overlay = await readFile('deploy/templates/lab.yaml', 'utf8')
  for (const required of [
    'pull_policy: never',
    'ipc: private',
    'init: true',
    "user: '1000:1000'",
    'read_only: true',
    'no-new-privileges:true',
    'seccomp=./renderer.seccomp',
    'cap_drop: [ALL]',
    'replicas: ${CF_LAB_REPLICAS:-0}',
    'CF_LAB_SECRET',
    'CF_LAB_URLS',
    'lab-control',
    'crawl-egress',
    'enable_ipv6: false',
    '/health',
  ])
    assert.ok(overlay.includes(required), required)
  assert.equal(overlay.includes('XDG_CACHE_HOME: /tmp/cache'), true)
  // Compose rejects the project when pids_limit is combined with deploy.resources.limits.
  assert.doesNotMatch(overlay, /^ *resources:/m)
  const [labSection = ''] = overlay.split(/\n {2}worker:\s*\n/)
  const nonComment = labSection
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n')
  assert.doesNotMatch(
    nonComment,
    /\/srv\/crawl\/bridge|fetch\.sock|docker\.sock|privileged:|cap_add:|networks:\s*\[[^\]]*\b(?:state|cache|frontend)\b/,
  )
})
