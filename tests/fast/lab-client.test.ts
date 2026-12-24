import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { getEventListeners, once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { OperationId } from '@crawlfoundry/contracts/access'
import type { LabMeasurement } from '@crawlfoundry/contracts/audit-performance'
import type { Database } from '@crawlfoundry/database'
import { LabPool, poolOptions } from '../../apps/lab/src/pool.ts'
import { serve } from '../../apps/lab/src/service.ts'
import { createLabClient, measureLabRun } from '../../apps/worker/src/lab-client.ts'
import { capturePerformance, labsIdle, storePerformance } from '../../apps/worker/src/lab-metrics.ts'

const origin = 'https://garden.auditfixture'
const secret = 'lab-client-secret-0123456789abcdef0123456789abcd'

const measured = (score = 92): LabMeasurement => ({
  state: 'measured',
  measuredAt: Date.now(),
  score,
  ttfb: 80,
  fcp: 700,
  lcp: 1300,
  cls: 0,
  tbt: 10,
  tti: 1900,
  domContentLoaded: 650,
  load: 1400,
  mainThread: { total: 200, script: 70, layout: 30, style: 20 },
  longTasks: 0,
  domElements: 100,
  requests: 2,
  blocked: 0,
  transfer: {
    total: 512,
    document: 256,
    script: 128,
    stylesheet: 128,
    image: 0,
    font: 0,
    media: 0,
    fetch: 0,
    other: 0,
  },
  document: {
    status: 200,
    transfer: 256,
    html: 512,
    encoding: null,
    cacheControl: null,
    protocol: 'h2',
  },
  lcpElement: null,
  lcpPhases: null,
  diagnostics: { renderBlocking: [], cache: [], images: [] },
})

async function startLabServer(
  run: (path: string) => Promise<{
    browser: string | null
    result: LabMeasurement | { state: 'failed'; reason: 'unavailable' }
  }>,
  queue = 4,
) {
  const seen: string[] = []
  const pool = new LabPool(
    {
      run: async (input) => {
        seen.push(input.path)
        return await run(input.path)
      },
    },
    { ...poolOptions(), queue, queueWaitMs: 5000 },
  )
  const server = await serve({ host: '127.0.0.1', port: 0, secret, pool })
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  return {
    url: 'http://127.0.0.1:' + addr.port,
    seen,
    pool,
    close: async () => {
      server.close()
      server.closeAllConnections()
      await pool.close()
    },
  }
}

await test('zero lab instances disable measurement and store disabled without network calls', async () => {
  const prevUrls = process.env.CF_LAB_URLS
  const prevSecret = process.env.CF_LAB_SECRET
  delete process.env.CF_LAB_URLS
  delete process.env.CF_LAB_SECRET
  try {
    const client = createLabClient()
    assert.deepEqual(client.urls, [])
    assert.equal(await client.ready(AbortSignal.timeout(1000)), false)
    assert.deepEqual(await client.measure({ origin, path: '/' }, AbortSignal.timeout(1000)), {
      browser: null,
      result: { state: 'failed', reason: 'unavailable' },
    })

    const calls: unknown[] = []
    const db: Pick<Database, 'process'> = {
      process: (fn) =>
        fn({
          execute: () => {
            calls.push('execute')
            return Promise.resolve({ rows: [{ value: { stored: true, pages: 10 } }] })
          },
        } as never),
    }
    const effectId = randomUUID()
    const opId = randomUUID() as OperationId
    const capture = capturePerformance(effectId, origin)
    capture.measure('/', '<html><title>Test</title></html>')

    const errors: unknown[] = []
    await storePerformance(db as never, opId, AbortSignal.timeout(3000), (e) => errors.push(e))
    await labsIdle()
    assert.equal(errors.length, 0)
    // Only the initial audit_performance store runs (with lab: false); startLab/storeLab never run.
    assert.equal(calls.length, 1)
  } finally {
    if (prevUrls === undefined) delete process.env.CF_LAB_URLS
    else process.env.CF_LAB_URLS = prevUrls
    if (prevSecret === undefined) delete process.env.CF_LAB_SECRET
    else process.env.CF_LAB_SECRET = prevSecret
  }
})

await test('measurements distribute round-robin across configured lab instances', async (t) => {
  const s1 = await startLabServer(async () => {
    await sleep(10)
    return { browser: 'HeadlessChrome/130.0', result: measured(91) }
  })
  const s2 = await startLabServer(async () => {
    await sleep(10)
    return { browser: 'HeadlessChrome/130.0', result: measured(92) }
  })
  const s3 = await startLabServer(async () => {
    await sleep(10)
    return { browser: 'HeadlessChrome/130.0', result: measured(93) }
  })
  t.after(() => Promise.all([s1.close(), s2.close(), s3.close()]))

  const client = createLabClient({ urls: [s1.url, s2.url, s3.url], secret })
  assert.equal(await client.ready(AbortSignal.timeout(2000)), true)

  const paths = ['/p1', '/p2', '/p3', '/p4', '/p5', '/p6']
  const storedPages: string[] = []
  const run = await measureLabRun(client, origin, paths, AbortSignal.timeout(10_000), {
    onPage: (path) => {
      storedPages.push(path)
      return Promise.resolve()
    },
  })
  assert.equal(run.state, 'measured')
  assert.equal(run.browser, 'HeadlessChrome/130.0')
  assert.equal(run.pages.length, 6)
  assert.equal(storedPages.length, 6)
  assert.equal(s1.seen.length, 2)
  assert.equal(s2.seen.length, 2)
  assert.equal(s3.seen.length, 2)
  assert.deepEqual([...s1.seen, ...s2.seen, ...s3.seen].sort(), [...paths].sort())
  assert.equal(s1.pool.metrics().measured, 2)
  assert.equal(s2.pool.metrics().measured, 2)
  assert.equal(s3.pool.metrics().measured, 2)
})

await test('a failed or unreachable instance is skipped while keeping the run valid', async (t) => {
  const healthy = await startLabServer(() =>
    Promise.resolve({ browser: 'HeadlessChrome/130.0', result: measured(88) }),
  )
  const stopped = await startLabServer(() =>
    Promise.resolve({ browser: 'HeadlessChrome/130.0', result: measured(88) }),
  )
  // Shut down one instance to simulate outage, and add a third returning HTTP 500.
  await stopped.close()
  const failing = createServer((_req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(500)
    res.end()
  })
  failing.listen(0, '127.0.0.1')
  await once(failing, 'listening')
  t.after(async () => {
    failing.close()
    failing.closeAllConnections()
    await healthy.close()
  })
  const addr = failing.address()
  assert.ok(addr && typeof addr !== 'string')
  const failingUrl = 'http://127.0.0.1:' + addr.port

  const client = createLabClient({
    urls: [stopped.url, failingUrl, healthy.url],
    secret,
    cooldownMs: 5000,
  })
  const run = await measureLabRun(client, origin, ['/a', '/b', '/c', '/d'], AbortSignal.timeout(10_000))
  assert.equal(run.state, 'measured')
  assert.deepEqual(healthy.seen.sort(), ['/a', '/b', '/c', '/d'])

  // When all instances fail, pages become 'unavailable' and the run finishes cleanly as 'failed'.
  const deadClient = createLabClient({ urls: [stopped.url, failingUrl], secret })
  const deadRun = await measureLabRun(deadClient, origin, ['/x', '/y'], AbortSignal.timeout(5000))
  assert.equal(deadRun.state, 'failed')
  assert.equal(deadRun.browser, null)
  assert.deepEqual(deadRun.pages, [
    ['/x', { state: 'failed', reason: 'unavailable' }],
    ['/y', { state: 'failed', reason: 'unavailable' }],
  ])
})

await test('HTTP 429 fails over to another instance or waits for Retry-After before succeeding', async (t) => {
  const healthy = await startLabServer(() =>
    Promise.resolve({ browser: 'HeadlessChrome/130.0', result: measured(95) }),
  )
  let busyAttempts = 0
  const busyServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.url === '/health') {
      res.writeHead(204)
      res.end()
      return
    }
    busyAttempts++
    res.writeHead(429, { 'Retry-After': '1' })
    res.end()
  })
  busyServer.listen(0, '127.0.0.1')
  await once(busyServer, 'listening')
  const busyAddr = busyServer.address()
  assert.ok(busyAddr && typeof busyAddr !== 'string')
  const busyUrl = 'http://127.0.0.1:' + busyAddr.port
  t.after(async () => {
    busyServer.close()
    busyServer.closeAllConnections()
    await healthy.close()
  })

  // 1) Instance 1 answers 429 -> client immediately fails over to healthy instance 2.
  const failover = createLabClient({ urls: [busyUrl, healthy.url], secret })
  const started = performance.now()
  const fast = await failover.measure({ origin, path: '/one' }, AbortSignal.timeout(5000))
  assert.equal(fast.result.state, 'measured')
  assert.ok(performance.now() - started < 800)
  assert.equal(busyAttempts, 1)

  // 2) Single instance returns 429 with Retry-After: 1 on first call, then 200 on retry.
  let count = 0
  const recovering = createServer((_req: IncomingMessage, res: ServerResponse) => {
    count++
    if (count === 1) {
      res.writeHead(429, { 'Retry-After': '1' })
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ browser: 'HeadlessChrome/130.0', result: measured(97) }))
  })
  recovering.listen(0, '127.0.0.1')
  await once(recovering, 'listening')
  const recAddr = recovering.address()
  assert.ok(recAddr && typeof recAddr !== 'string')
  const recUrl = 'http://127.0.0.1:' + recAddr.port
  t.after(() => {
    recovering.close()
    recovering.closeAllConnections()
  })

  const retryClient = createLabClient({ urls: [recUrl], secret, busyMs: 5000 })
  const combined = t.mock.method(AbortSignal, 'any')
  const retried = await retryClient.measure({ origin, path: '/two' }, AbortSignal.timeout(5000))
  assert.equal(retried.result.state, 'measured')
  assert.equal(count, 2)
  const patience = combined.mock.calls[0]?.result
  assert.ok(patience instanceof AbortSignal)
  assert.equal(getEventListeners(patience, 'abort').length, 0)
  combined.mock.restore()

  // 3) Persistent 429 exceeding client patience ends as timeout without throwing.
  const impatient = createLabClient({ urls: [busyUrl], secret, busyMs: 250 })
  const timedOut = await impatient.measure({ origin, path: '/three' }, AbortSignal.timeout(5000))
  assert.deepEqual(timedOut, { browser: null, result: { state: 'failed', reason: 'timeout' } })
})
