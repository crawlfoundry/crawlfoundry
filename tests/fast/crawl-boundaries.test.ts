import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { collect, type JournalEntry } from '@crawlfoundry/core/worker'

const origin = 'https://garden.auditfixture'
const page = (path: string, links: string[] = []) => ({
  ok: true as const,
  path,
  status: 200,
  redirects: 0,
  html: links.map((url) => '<a href="' + url + '">next</a>').join(''),
})

await test('an expired run replays its prefix without requesting any further path', async () => {
  const run = randomUUID()
  const entries: JournalEntry[] = []
  const first = await collect(
    origin,
    run,
    5,
    ({ path }) => Promise.resolve(page(path, ['/a', '/b'])),
    AbortSignal.timeout(5000),
    {
      journal: {
        replay: [],
        record: (index, entry) => {
          entries[index] = structuredClone(entry)
          return Promise.resolve(true)
        },
      },
    },
  )
  assert.ok(first.ok)
  const resumed = await collect(
    origin,
    run,
    5,
    () => assert.fail('requested after deadline'),
    AbortSignal.timeout(5000),
    {
      parallel: 3,
      stopAt: 0,
      journal: { replay: entries.slice(0, 2), record: () => assert.fail('rewrote the prefix') },
    },
  )
  assert.ok(resumed.ok)
  assert.deepEqual(resumed.keys, ['/', '/a'])
  assert.deepEqual(resumed.crawl.log, first.crawl.log.slice(0, 2))
  assert.equal(resumed.coverage, 'partial')
  assert.equal(resumed.crawl.stop, 'time')
})

await test('parallel requests reserve page slots even when a redirect frees one', async () => {
  const requested: string[] = []
  const fetch: FetchPage = ({ path }) => {
    requested.push(path)
    if (path === '/alias') return Promise.resolve({ ...page('/'), redirects: 1 })
    return Promise.resolve(page(path, ['/alias', '/a', '/b', '/c', '/d']))
  }
  const result = await collect(origin, randomUUID(), 3, fetch, AbortSignal.timeout(5000), {
    parallel: 6,
  })
  assert.ok(result.ok)
  assert.deepEqual(requested, ['/', '/alias', '/a', '/b'])
  assert.deepEqual(result.keys, ['/', '/a', '/b'])
  assert.equal(result.crawl.stop, 'limit')
})

await test('losing permission cancels the outstanding requests and publishes no report', async () => {
  const cancelled: string[] = []
  const fetch: FetchPage = ({ path }, signal) => {
    if (path === '/') return Promise.resolve(page(path, ['/denied', '/a', '/b']))
    if (path === '/denied') return Promise.resolve({ ok: false, reason: 'denied' })
    return new Promise((resolve) => {
      signal.addEventListener('abort', () => {
        cancelled.push(path)
        resolve({ ok: false, reason: 'interrupted' })
      })
    })
  }
  const result = await collect(origin, randomUUID(), 4, fetch, AbortSignal.timeout(5000), {
    parallel: 3,
  })
  assert.deepEqual(result, { ok: false, reason: 'denied' })
  assert.deepEqual(cancelled, ['/a', '/b'])
})

await test('an out-of-scope redirect is denied before measuring its destination', async () => {
  const measured: string[] = []
  const fetch: FetchPage = ({ path }) =>
    Promise.resolve(path === '/' ? page('/', ['/alias']) : { ...page('/excluded'), redirects: 1 })
  const result = await collect(origin, randomUUID(), 5, fetch, AbortSignal.timeout(5000), {
    scope: { exclude: ['/excluded'] },
    measure: (path) => measured.push(path),
  })
  assert.deepEqual(result, { ok: false, reason: 'denied' })
  assert.deepEqual(measured, ['/'])
})

await test('crawl delay preserves the pause budget for a persistent 429 on one path', async () => {
  let paced = false
  const fetch: FetchPage = ({ path }) => {
    if (path === '/slow' && !paced) {
      paced = true
      return Promise.resolve({ ok: false, reason: 'throttled', retryAfter: 1, paced: true })
    }
    if (path === '/limited')
      return Promise.resolve({ ok: false, reason: 'throttled', retryAfter: 1, status: 429 })
    return Promise.resolve(page(path, ['/slow', '/limited', '/keep']))
  }
  const result = await collect(origin, randomUUID(), 5, fetch, AbortSignal.timeout(5000), {
    pauseBudget: 3,
    fallback: () => assert.fail('unexpected sitemap fallback'),
  })
  assert.ok(result.ok)
  assert.deepEqual(
    result.details.pages.map(({ status }) => status),
    [200, 200, 429, 200],
  )
  assert.deepEqual(
    result.crawl.log.map((entry) => entry?.[3]),
    [1, 2, 3, 1],
  )
  assert.equal(result.crawl.paused, 2)
  assert.equal(result.crawl.throttled, 3)
})

await test('repeated DNS failures retire only the affected subdomain', async () => {
  const blog = 'https://blog.garden.auditfixture'
  const requested: string[] = []
  const fetch: FetchPage = ({ origin: site, path }) => {
    requested.push(site + path)
    if (site === blog) return Promise.resolve({ ok: false, reason: 'dns' })
    const links = ['/a', '/b', '/c', '/d'].map((path) => blog + path)
    return Promise.resolve(page(path, [...links, '/keep']))
  }
  const result = await collect(origin, randomUUID(), 10, fetch, AbortSignal.timeout(5000), {
    hosts: (host) => host === 'blog.garden.auditfixture',
    retries: [],
  })
  assert.ok(result.ok)
  assert.deepEqual(requested, [origin + '/', blog + '/a', blog + '/b', blog + '/c', origin + '/keep'])
  assert.deepEqual(result.keys, ['/', '/keep'])
  assert.equal(result.crawl.failed, 3)
  assert.deepEqual(result.crawl.failedPages, [])
  assert.equal(result.crawl.stop, 'skipped')
  assert.equal(result.coverage, 'partial')
})
