import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { once } from 'node:events'
import { test } from 'node:test'
import type { LabMeasurement } from '@crawlfoundry/contracts/audit-performance'
import type { LabMeasureInput } from '@crawlfoundry/contracts/lab'
import { auditPerformance as core } from '@crawlfoundry/core'
import { LabBrowserRunner } from '../../apps/lab/src/measure.ts'
import * as lab from '../../apps/lab/src/score.ts'
import { LabPool, poolOptions } from '../../apps/lab/src/pool.ts'
import { serve } from '../../apps/lab/src/service.ts'
import { createLabClient, measureLabRun } from '../../apps/worker/src/lab-client.ts'

// Attacks on the lab boundary: a caller with the secret but hostile input, DNS
// answers that point inside, and worker input outside the public contract.
const secret = 'lab-boundary-secret-0123456789abcdef0123456789ab'
const measured: LabMeasurement = {
  state: 'measured',
  measuredAt: Date.now(),
  score: 90,
  ttfb: 80,
  fcp: 700,
  lcp: 1200,
  cls: 0,
  tbt: 0,
  tti: 1500,
  domContentLoaded: 600,
  load: 1300,
  mainThread: { total: 100, script: 50, layout: 20, style: 10 },
  longTasks: 0,
  domElements: 50,
  requests: 1,
  blocked: 0,
  transfer: {
    total: 100,
    document: 100,
    script: 0,
    stylesheet: 0,
    image: 0,
    font: 0,
    media: 0,
    fetch: 0,
    other: 0,
  },
  document: {
    status: 200,
    transfer: 100,
    html: 200,
    encoding: null,
    cacheControl: null,
    protocol: 'h2',
  },
  lcpElement: null,
  lcpPhases: null,
  diagnostics: { renderBlocking: [], cache: [], images: [] },
}

function raw(port: number, request: string) {
  return new Promise<number>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1')
    let text = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => (text += chunk))
    socket.once('error', reject)
    socket.once('close', () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0)))
    socket.end(request)
  })
}

await test('the lab service refuses hostile input from a caller with the secret before measuring', async (t) => {
  const seen: LabMeasureInput[] = []
  const pool = new LabPool({
    run: (input) => {
      seen.push(input)
      return Promise.resolve({ browser: 'Chrome/1', result: measured })
    },
  })
  const server = await serve({ host: '127.0.0.1', port: 0, secret, pool })
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const post = (body: string, headers = '') =>
    raw(
      address.port,
      'POST /measure HTTP/1.1\r\nHost: lab\r\nAuthorization: Bearer ' +
        secret +
        '\r\nContent-Type: application/json\r\n' +
        headers +
        'Content-Length: ' +
        Buffer.byteLength(body) +
        '\r\n\r\n' +
        body,
    )
  const origins = [
    'https://127.0.0.1',
    'https://[::1]',
    'https://localhost',
    'https://metadata.google.internal',
    'https://169.254.169.254',
    'https://2130706433',
    'https://router.lan',
    'https://garden.auditfixture:8443',
    'https://user@garden.auditfixture',
    'http://garden.auditfixture',
    'file:///etc/passwd',
    'data:text/html,x',
    'chrome://version',
    'javascript:alert(1)',
  ]
  for (const origin of origins)
    assert.equal(await post(JSON.stringify({ origin, path: '/' })), 400, origin)
  for (const path of ['@evil.example.org/', '//evil.example.org/', 'relative', '/a#b', '/a\\b'])
    assert.equal(await post(JSON.stringify({ origin: 'https://garden.auditfixture', path })), 400, path)
  const valid = JSON.stringify({ origin: 'https://garden.auditfixture', path: '/' })
  assert.equal(
    await post(JSON.stringify({ origin: 'https://garden.auditfixture', path: '/', workspaceId: 'w' })),
    400,
  )
  assert.equal(await post(valid, 'Authorization: Bearer ' + secret + '\r\n'), 401)
  assert.equal(
    await raw(
      address.port,
      'POST /measure HTTP/1.1\r\nHost: lab\r\nAuthorization: Bearer ' +
        secret +
        '\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n' +
        Buffer.byteLength(valid).toString(16) +
        '\r\n' +
        valid +
        '\r\n0\r\n\r\n',
    ),
    400,
  )
  assert.equal(await post(JSON.stringify({ ...JSON.parse(valid), pad: 'x'.repeat(17_000) })), 400)
  assert.equal(seen.length, 0)
  assert.equal(await post(valid), 200)
  assert.equal(seen.length, 1)
})

await test('the runner refuses internal and mixed DNS answers before Chromium starts', async () => {
  for (const answers of [
    ['169.254.169.254'],
    ['127.0.0.1'],
    ['10.0.0.8', '93.184.216.34'],
    ['93.184.216.34', '::ffff:127.0.0.1'],
    ['100.64.0.1'],
    ['198.51.100.7'],
    ['2606:2800:220:1::248'],
    [],
  ]) {
    // A missing executable would answer unavailable, so blocked proves no launch.
    const runner = new LabBrowserRunner({
      executable: 'C:/missing/chrome.exe',
      resolve: () => Promise.resolve(answers),
    })
    const output = await runner.run(
      { origin: 'https://garden.auditfixture', path: '/' },
      AbortSignal.timeout(5000),
    )
    assert.deepEqual(
      output,
      { browser: null, result: { state: 'failed', reason: 'blocked' } },
      String(answers),
    )
  }
  const own = new LabBrowserRunner({
    executable: 'C:/missing/chrome.exe',
    resolve: () => Promise.resolve(['93.184.216.34']),
    own: ['93.184.216.34'],
  })
  assert.deepEqual(
    await own.run({ origin: 'https://garden.auditfixture', path: '/' }, AbortSignal.timeout(5000)),
    { browser: null, result: { state: 'failed', reason: 'blocked' } },
  )
})

await test('worker input outside the contract ends as blocked without a request and never throws', async (t) => {
  let requests = 0
  const bodies: unknown[] = []
  const server = createServer((req, res) => {
    requests++
    let text = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => (text += chunk))
    req.on('end', () => {
      bodies.push(JSON.parse(text))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ browser: 'Chrome/1', result: measured }))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const client = createLabClient({ urls: ['http://127.0.0.1:' + address.port], secret })

  const local = await measureLabRun(client, 'https://intranet.test', ['/'], AbortSignal.timeout(5000))
  assert.equal(local.state, 'failed')
  assert.deepEqual(local.pages, [['/', { state: 'failed', reason: 'blocked' }]])
  const unsafePath = await measureLabRun(
    client,
    'https://garden.auditfixture',
    ['/a/../b?token=x'.repeat(80)],
    AbortSignal.timeout(5000),
  )
  assert.equal(unsafePath.state, 'failed')
  assert.equal(requests, 0)

  // An unusable contact is dropped instead of refusing every page.
  const run = await measureLabRun(
    client,
    'https://garden.auditfixture',
    ['/'],
    AbortSignal.timeout(5000),
    {
      contact: 'not an email',
    },
  )
  assert.equal(run.state, 'measured')
  assert.deepEqual(bodies, [{ origin: 'https://garden.auditfixture', path: '/' }])
})

await test('three browser start failures in a row stop the instance instead of draining pages', async () => {
  let stalled = 0
  const pool = new LabPool(
    {
      run: () => Promise.resolve({ browser: null, result: { state: 'failed', reason: 'unavailable' } }),
    },
    poolOptions({}),
    () => stalled++,
    () => undefined,
  )
  const input = { origin: 'https://garden.auditfixture', path: '/' }
  for (let i = 0; i < 2; i++) await pool.submit(input, AbortSignal.timeout(5000))
  assert.equal(pool.healthy, true)
  await pool.submit(input, AbortSignal.timeout(5000))
  assert.equal(stalled, 1)
  assert.equal(pool.healthy, false)
})

// apps/lab keeps its own copy of the scoring, since core would bundle the database.
// Both copies must score the same so lab and stored summaries never drift.
await test('the lab scoring copy matches the core scoring', () => {
  const tasks: [number, number][] = [
    [900, 120],
    [2000, 300],
    [8000, 60],
  ]
  const requests: [number, number][] = [
    [0, 400],
    [500, 2600],
    [3000, Infinity],
  ]
  for (const values of [
    { fcp: 900, lcp: 1300, tbt: 0, cls: 0 },
    { fcp: 3600, lcp: 4900, tbt: 700, cls: 0.12 },
    { fcp: null, lcp: null, tbt: 2500, cls: 0.5 },
  ])
    assert.equal(lab.labScore(values), core.labScore(values))
  const shifts: [number, number][] = [
    [100, 0.05],
    [600, 0.1],
    [7000, 0.2],
  ]
  assert.equal(lab.cumulativeShift(shifts), core.cumulativeShift(shifts))
  assert.equal(lab.blockingTime(tasks, 800, 9000), core.blockingTime(tasks, 800, 9000))
  for (const observed of [4000, 9000, 20_000])
    assert.equal(
      lab.interactiveAt(800, tasks, requests, observed),
      core.interactiveAt(800, tasks, requests, observed),
    )
})
