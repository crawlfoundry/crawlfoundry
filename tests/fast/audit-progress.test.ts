import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { CrawlData } from '@crawlfoundry/contracts/evidence'
import type { FetchPage } from '@crawlfoundry/contracts/fetch'
import { collect } from '@crawlfoundry/core/worker'

// Thirty pages that share a title, so relations depend on every measured page.
function site(size = 30) {
  const requests: string[] = []
  const links = Array.from(
    { length: size - 1 },
    (_, i) => '<a href="/p' + (i + 1) + '">P' + i + '</a>',
  ).join('')
  const fetch: FetchPage = ({ path }) => {
    requests.push(path)
    // The answer names its response time. A measured one varies under load and
    // would make two otherwise identical runs differ.
    return Promise.resolve({
      ok: true,
      path,
      status: 200,
      redirects: 0,
      elapsed: 12,
      html:
        '<html lang="en"><title>Garden</title><meta name="description" content="Same">' +
        '<h1>' +
        path +
        '</h1>' +
        (path === '/' ? links : '<a href="/">Home</a>'),
    })
  }
  return { fetch, requests }
}

// The request log records times. Compare everything else, redirects and tries included.
function stable<T>(result: T) {
  if (!result || typeof result !== 'object' || !('crawl' in result)) return result
  const crawl = result.crawl as { log: (number[] | null)[] }
  return { ...result, crawl: { ...crawl, log: crawl.log.map((entry) => entry?.slice(2) ?? null) } }
}
await test('interim reports are bounded, verified copies and never change the final report', async () => {
  const run = randomUUID()
  const plain = site()
  const expected = await collect(
    'https://garten.example',
    run,
    25,
    plain.fetch,
    new AbortController().signal,
    {},
  )
  const saved: CrawlData[] = []
  const tracked = site()
  const result = await collect(
    'https://garten.example',
    run,
    25,
    tracked.fetch,
    new AbortController().signal,
    {
      progress: (details) => {
        saved.push(details)
        return Promise.resolve(saved.length % 2 === 0)
      },
    },
  )
  assert.ok(expected.ok && result.ok)
  assert.deepEqual(stable(result), stable(expected))
  assert.deepEqual(tracked.requests, plain.requests)
  assert.deepEqual(
    saved.map((details) => details.pages.length),
    [1, 5, 10, 15, 20, 25],
  )
  for (const details of saved) {
    assert.deepEqual(CrawlData.parse(details), details)
    assert.deepEqual(
      details.pages.map((page) => page.path),
      result.details.pages.slice(0, details.pages.length).map((page) => page.path),
    )
    assert.ok(details.links.every((link) => link.to < details.pages.length))
    assert.doesNotMatch(JSON.stringify(details), /[a-f0-9]{64}/)
    // Duplicates count only pages measured at the time of the report.
    const peers = details.pages[0]?.facts?.relations?.title ?? 0
    assert.equal(peers, details.pages.length - 1)
  }
  assert.equal(result.details.pages[0]?.facts?.relations?.title, 24)
  assert.equal(saved[0]?.pages[0]?.facts?.relations, undefined)
})

await test('a stop during an interim save sends no further request', async () => {
  const tracked = site()
  const controller = new AbortController()
  await assert.rejects(
    collect('https://garten.example', randomUUID(), 25, tracked.fetch, controller.signal, {
      progress: (details) => {
        if (details.pages.length === 5) controller.abort()
        return Promise.resolve(true)
      },
    }),
  )
  assert.equal(tracked.requests.length, 5)
})

await test('small runs save after the first page and at the limit only', async () => {
  const saved: number[] = []
  const tracked = site()
  const result = await collect(
    'https://garten.example',
    randomUUID(),
    3,
    tracked.fetch,
    new AbortController().signal,
    {
      progress: (details) => {
        saved.push(details.pages.length)
        return Promise.resolve(true)
      },
    },
  )
  assert.ok(result.ok)
  assert.equal(result.coverage, 'partial')
  assert.deepEqual(saved, [1, 3])
  assert.equal(tracked.requests.length, 3)
})

await test('a run without further targets saves its due final state once and keeps the report', async () => {
  for (const [size, due] of [
    [1, [1]],
    [5, [1, 5]],
    [7, [1, 5]],
  ] as const) {
    const run = randomUUID()
    const plain = site(size)
    const expected = await collect(
      'https://garten.example',
      run,
      25,
      plain.fetch,
      new AbortController().signal,
      {},
    )
    const saved: CrawlData[] = []
    const tracked = site(size)
    const result = await collect(
      'https://garten.example',
      run,
      25,
      tracked.fetch,
      new AbortController().signal,
      {
        progress: (details) => {
          saved.push(details)
          return Promise.resolve(false)
        },
      },
    )
    assert.ok(expected.ok && result.ok)
    assert.equal(result.coverage, 'complete')
    assert.deepEqual(
      saved.map((details) => details.pages.length),
      due,
    )
    assert.deepEqual(tracked.requests, plain.requests)
    assert.equal(tracked.requests.length, size)
    const last = saved.at(-1)
    if (last?.pages.length === size) {
      assert.deepEqual(last, result.details)
      // The saved state is a copy. Changing it never alters the final report.
      last.pages.length = 0
      last.links.length = 0
    }
    assert.deepEqual(stable(result), stable(expected))
  }
})

await test('a stop during the final interim save rejects without a final report', async () => {
  const tracked = site(1)
  const controller = new AbortController()
  let saved = 0
  await assert.rejects(
    collect('https://garten.example', randomUUID(), 25, tracked.fetch, controller.signal, {
      progress: () => {
        saved++
        controller.abort()
        return Promise.resolve(true)
      },
    }),
  )
  assert.equal(saved, 1)
  assert.deepEqual(tracked.requests, ['/'])
})
