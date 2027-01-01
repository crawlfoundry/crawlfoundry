import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { RenderResult } from '@crawlfoundry/contracts/render'
import { renderSockets } from '@crawlfoundry/contracts/render'
import { ScriptCache } from '@crawlfoundry/renderer/cache'
import { poolOptions, RenderPool, type PoolBrowser, type PoolOptions } from '@crawlfoundry/renderer/pool'

// A browser stub: the pool only needs connection state, close and the disconnect event.
function stub() {
  let connected = true
  let onDisconnect: (() => void) | undefined
  const browser = {
    closed: 0,
    isConnected: () => connected,
    close: () => {
      browser.closed++
      connected = false
      return Promise.resolve()
    },
    once: (_: string, listener: () => void) => {
      onDisconnect = listener
      return browser
    },
    newContext: () => Promise.reject(new Error('unused')),
    crash: () => {
      connected = false
      onDisconnect?.()
    },
  }
  return browser
}
const options = (patch: Partial<PoolOptions> = {}): PoolOptions => ({
  ...poolOptions({}, 4),
  slots: 2,
  perScope: 2,
  queue: 100,
  scopeQueue: 100,
  queueWaitMs: 5000,
  recycleAfter: 1000,
  ...patch,
})
// Without this the pool reads the memory of the machine that runs the tests.
const calm = () => undefined
const ok: RenderResult = { ok: true, html: '<p>x</p>' }
const later =
  (ms: number, result: RenderResult = ok) =>
  () =>
    sleep(ms).then(() => result)

await test('defaults follow the cores and every setting stays within bounds', () => {
  assert.equal(poolOptions({}, 16, null).slots, 15)
  assert.equal(poolOptions({}, 64, null).slots, 16)
  assert.equal(poolOptions({}, 1, null).slots, 1)
  assert.equal(poolOptions({}, 2, null).slots, 2)
  // A 2 GiB container holds five tabs, whatever the CPU count.
  assert.equal(poolOptions({}, 16, 2 * 1024 ** 3).slots, 5)
  assert.equal(poolOptions({}, 4, 512 * 1024 ** 2).slots, 1)
  assert.equal(poolOptions({ CF_RENDER_TABS: '6' }, 2, null).slots, 6)
  assert.equal(poolOptions({ CF_RENDER_TABS: '0' }, 4, null).slots, 3)
  assert.equal(poolOptions({ CF_RENDER_TABS: 'x' }, 4, null).slots, 3)
  assert.equal(poolOptions({ CF_RENDER_TABS: '4', CF_RENDER_TABS_PER_RUN: '9' }, 4).perScope, 4)
  assert.equal(poolOptions({ CF_RENDER_TABS: '4', CF_RENDER_TABS_PER_RUN: '2' }, 4).perScope, 2)
  assert.deepEqual(renderSockets(undefined), ['/srv/crawl/render/render.sock'])
  assert.deepEqual(renderSockets(' /srv/crawl/render/render.sock,/srv/crawl/render-2/render.sock '), [
    '/srv/crawl/render/render.sock',
    '/srv/crawl/render-2/render.sock',
  ])
  for (const bad of [
    '/var/run/docker.sock',
    'http://renderer:80',
    '/srv/crawl/render/../fetch/fetch.sock',
  ])
    assert.throws(() => renderSockets(bad))
})

await test('runs take turns, so a large run never blocks a small one behind its queue', async () => {
  const pool = new RenderPool(() => Promise.resolve(stub()), options({ slots: 1 }), assert.fail, calm)
  const order: string[] = []
  const signal = AbortSignal.timeout(10_000)
  const job = (name: string) => () => {
    order.push(name)
    return sleep(5).then(() => ok)
  }
  const big = Array.from({ length: 6 }, (_, i) => pool.submit('big', job('big' + i), signal))
  const small = [
    pool.submit('small', job('small0'), signal),
    pool.submit('small', job('small1'), signal),
  ]
  await Promise.all([...big, ...small])
  // The first big page was already running. The small run follows each further big page.
  assert.deepEqual(order.slice(0, 5), ['big0', 'big1', 'small0', 'big2', 'small1'])
  assert.equal(pool.metrics().rendered, 8)
})

await test('a run never holds more tabs than its share and a full queue answers busy', async () => {
  const pool = new RenderPool(
    () => Promise.resolve(stub()),
    options({ slots: 4, perScope: 2, queue: 3, scopeQueue: 2 }),
    assert.fail,
    calm,
  )
  const signal = AbortSignal.timeout(10_000)
  let running = 0,
    peak = 0
  const pair = Promise.withResolvers<void>()
  const third = Promise.withResolvers<void>()
  const job = () => {
    peak = Math.max(peak, ++running)
    if (running === 2) pair.resolve()
    if (running === 3) third.resolve()
    return third.promise.then(() => {
      running--
      return ok
    })
  }
  const first = [pool.submit('a', job, signal), pool.submit('a', job, signal)]
  await pair.promise
  const queued = [pool.submit('a', job, signal), pool.submit('a', job, signal)]
  const refused = await pool.submit('a', job, signal)
  assert.ok('busy' in refused && refused.retryAfter >= 1)
  const other = pool.submit('b', job, signal)
  await Promise.all([...first, ...queued, other])
  assert.equal(peak, 3)
  assert.equal(pool.metrics().rejected, 1)
})

await test('a page that waits too long or whose caller left leaves the queue', async () => {
  const pool = new RenderPool(
    () => Promise.resolve(stub()),
    options({ slots: 1, queueWaitMs: 30 }),
    assert.fail,
    calm,
  )
  const signal = AbortSignal.timeout(10_000)
  const release = Promise.withResolvers<RenderResult>()
  const running = pool.submit('a', () => release.promise, signal)
  const waited = await pool.submit('b', later(1), signal)
  assert.ok('busy' in waited)
  const leaving = new AbortController()
  const left = pool.submit('c', later(1), leaving.signal)
  leaving.abort()
  assert.deepEqual(await left, { ok: false, reason: 'timeout' })
  release.resolve(ok)
  assert.deepEqual(await running, ok)
  assert.equal(pool.metrics().queued, 0)
})

await test('a browser is replaced after its page limit and after a crash, the old one closes when idle', async () => {
  const browsers: ReturnType<typeof stub>[] = []
  const pool = new RenderPool(
    () => {
      const browser = stub()
      browsers.push(browser)
      return Promise.resolve(browser)
    },
    options({ slots: 2, recycleAfter: 3 }),
    assert.fail,
    calm,
  )
  const signal = AbortSignal.timeout(10_000)
  const seen: PoolBrowser[] = []
  const job = (browser: PoolBrowser) => {
    seen.push(browser)
    return sleep(5).then(() => ok)
  }
  for (let i = 0; i < 3; i++) await pool.submit('a', job, signal)
  // A recycled browser is replaced at once, never leaving the service unhealthy.
  assert.equal(pool.healthy, true)
  for (let i = 0; i < 4; i++) await pool.submit('a', job, signal)
  assert.equal(browsers.length, 3)
  assert.deepEqual(
    browsers.map((b) => b.closed),
    [1, 1, 0],
  )
  assert.equal(new Set(seen.slice(0, 3)).size, 1)
  assert.notEqual(seen[2], seen[3])
  browsers[2]?.crash()
  // The replacement starts at once, so health checks and new pages never see a gap.
  assert.equal(pool.healthy, true)
  const result = await pool.submit('a', job, signal)
  assert.deepEqual(result, ok)
  assert.equal(browsers.length, 4)
  assert.equal(pool.metrics().restarts, 3)
  // A page that throws is an unavailable render and the pool keeps serving.
  const thrown = await pool.submit('a', () => Promise.reject(new Error('target crashed')), signal)
  assert.deepEqual(thrown, { ok: false, reason: 'unavailable' })
  assert.deepEqual(await pool.submit('a', job, signal), ok)
})

await test('three failed launches stop the process for a container restart', async () => {
  let stalled = 0
  const pool = new RenderPool(
    () => Promise.reject(new Error('no sandbox')),
    options(),
    () => stalled++,
    calm,
  )
  const signal = AbortSignal.timeout(10_000)
  for (let i = 0; i < 3; i++)
    assert.deepEqual(await pool.submit('a', later(1), signal), { ok: false, reason: 'unavailable' })
  assert.equal(stalled, 1)
})

await test('memory pressure pauses new pages and replaces the browser', async () => {
  let used = 50
  const browsers: ReturnType<typeof stub>[] = []
  const pool = new RenderPool(
    () => {
      const browser = stub()
      browsers.push(browser)
      return Promise.resolve(browser)
    },
    options({ slots: 2 }),
    assert.fail,
    () => ({ used, limit: 100 }),
  )
  const signal = AbortSignal.timeout(10_000)
  const running = Promise.withResolvers<void>()
  const release = Promise.withResolvers<RenderResult>()
  let started = 0
  const job = () => {
    started++
    running.resolve()
    return release.promise
  }
  const first = pool.submit('a', job, signal)
  await running.promise
  used = 95
  const second = pool.submit('a', job, signal)
  assert.equal(pool.metrics().queued, 1)
  // Above the pause share only the running page continues.
  assert.equal(started, 1)
  release.resolve(ok)
  await first
  used = 50
  await second
  assert.equal(started, 2)
  // The first page finished above the recycle share and retired its browser.
  assert.equal(browsers.length, 2)
  assert.equal(browsers[0]?.closed, 1)
})

await test('the script cache evicts by bytes and never resolves a hash in another scope', () => {
  const cache = new ScriptCache(10)
  cache.set('run-a', 'h1', 'aaaa')
  cache.set('run-a', 'h2', 'bbbb')
  assert.equal(cache.get('run-b', 'h1'), undefined)
  assert.equal(cache.get('run-a', 'h1'), 'aaaa')
  cache.set('run-a', 'h3', 'cccc')
  // h2 was used least recently and is evicted first.
  assert.equal(cache.get('run-a', 'h2'), undefined)
  assert.equal(cache.get('run-a', 'h1'), 'aaaa')
  assert.ok(cache.bytes <= 10)
  cache.set('run-a', 'big', 'x'.repeat(11))
  assert.equal(cache.get('run-a', 'big'), undefined)
  assert.deepEqual([cache.hits, cache.misses], [2, 3])
})
