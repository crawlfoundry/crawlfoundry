import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { AuditStats, AuditStatsQuery, repeatedRunLimit } from '@crawlfoundry/contracts/audit-stats'
import {
  CrawlLive,
  CrawlPulse,
  crawlPulseEvery,
  crawlSeriesPoints,
  type CrawlSeriesPoint,
} from '@crawlfoundry/contracts/audit-crawl-log'
import {
  AuditPerformance,
  AuditPerformanceQuery,
  PerformanceSummary,
} from '@crawlfoundry/contracts/audit-performance'
import type { Fetched, FetchPage } from '@crawlfoundry/contracts/fetch'
import { collect, type JournalEntry } from '@crawlfoundry/core/worker'
import { addPoint } from '../../packages/core/src/crawl.ts'
import { capturePerformance } from '../../apps/worker/src/lab-metrics.ts'
import { article } from './crawl-pages.ts'

const origin = 'https://garten.auditfixture'
const run = '00000000-0000-4000-8000-000000000001'
// The crawl waits on simulated time. Its requests settle between two steps.
async function pass(t: TestContext, ms: number) {
  for (let at = 0; at < ms; at += 100) {
    t.mock.timers.tick(100)
    await new Promise((resolve) => setImmediate(resolve))
  }
}
// Article n links the next three articles. /artikel/2 answers 404, /artikel/3
// after a redirect. Every page carries one script and one stylesheet.
function page(path: string, size: number): Fetched {
  const current = article(path, size)
  if (!current || current.n === 2) return { ok: true, path, status: 404, html: '', redirects: 0 }
  const { n, links } = current
  return {
    ok: true,
    path,
    status: 200,
    redirects: n === 3 ? 1 : 0,
    html:
      '<html lang="de"><head><title>Gartenseite ' +
      n +
      '</title><script src="/app.js"></script><link rel="stylesheet" href="/site.css"></head>' +
      '<body><h1>Seite ' +
      n +
      '</h1><main>' +
      links +
      '</main></body></html>',
  }
}

await test('the live series keeps at most 200 points from the start to the newest answer', () => {
  const series: CrawlSeriesPoint[] = []
  let spacing = 1000
  const start = 1_800_000_000_000
  for (let i = 0; i < 5000; i++)
    spacing = addPoint(series, { at: start + i * 700, planned: i + 1, ok: i, failed: 0 }, spacing)
  assert.ok(
    series.length <= crawlSeriesPoints && series.length > crawlSeriesPoints / 4,
    String(series.length),
  )
  assert.equal(series[0]?.at, start)
  assert.equal(series.at(-1)?.at, start + 4999 * 700)
  assert.ok(series.every((point, i) => i === 0 || point.at > series[i - 1]!.at))
  // Close answers move the newest point instead of adding one.
  const close: CrawlSeriesPoint[] = []
  for (let i = 0; i < 10; i++)
    addPoint(close, { at: start + i * 10, planned: 1, ok: i, failed: 0 }, 1000)
  assert.equal(close.length, 2)
  assert.equal(close[1]?.ok, 9)
})

await test('a running crawl reports requests in flight, parallelism, outcomes and its series', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() })
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const fetch: FetchPage = async ({ path }) => {
    if (path === '/artikel/12') await held
    return page(path, 40)
  }
  const states: CrawlPulse[] = []
  const pending = collect(origin, run, 40, fetch, new AbortController().signal, {
    parallel: 3,
    pulse: (state) => {
      states.push(state)
      return Promise.resolve()
    },
  })
  while (!states.length) await pass(t, 100)
  const state = CrawlPulse.parse(states.at(-1))
  release()
  const result = await pending
  assert.ok(result.ok)
  // The hanging request is in flight with its start time.
  const hanging = state.active.find((request) => request.path === '/artikel/12')
  assert.ok(hanging, JSON.stringify(state.active))
  assert.ok(hanging.startedAt <= state.at)
  assert.ok(state.active.length <= 3)
  assert.deepEqual(state.concurrency, { current: 3, maximum: 3, limited: null })
  // Pages up to /artikel/11 are answered: one 404 and one redirect among them.
  assert.equal(state.outcomes.errors, 1)
  assert.equal(state.outcomes.redirected, 1)
  assert.equal(state.outcomes.failed, 0)
  assert.equal(state.outcomes.ok + state.outcomes.redirected + state.outcomes.errors, 12)
  const last = state.series.at(-1)
  assert.ok(last)
  assert.equal(last.ok, state.outcomes.ok + state.outcomes.redirected)
  assert.equal(last.failed, 1)
  assert.ok(last.planned >= 12)
  // No state is written after the crawl returned.
  const written = states.length
  await pass(t, 3200)
  assert.equal(states.length, written)
})

await test('a rate limit answer marks the crawl as limited until it recovers', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const paused = Promise.withResolvers<void>()
  let limited = true
  const fetch: FetchPage = ({ path }) => {
    if (path === '/artikel/4' && limited) {
      limited = false
      paused.resolve()
      return Promise.resolve({ ok: false, reason: 'throttled', retryAfter: 300 })
    }
    return Promise.resolve(page(path, 30))
  }
  const states: CrawlPulse[] = []
  const pending = collect(origin, run, 30, fetch, new AbortController().signal, {
    parallel: 4,
    pulse: (state) => {
      states.push(state)
      return Promise.resolve()
    },
  })
  // The live state is due while the crawl waits for the time that the site asked for.
  await paused.promise
  await new Promise((resolve) => setImmediate(resolve))
  t.mock.timers.tick(crawlPulseEvery)
  const result = await pending
  assert.ok(result.ok)
  assert.ok(states.length >= 1)
  assert.deepEqual(states[0]?.concurrency, { current: 2, maximum: 4, limited: 'rate_limit' })
})

await test('a continued crawl restores the resource counts of journaled pages', async () => {
  const entries: unknown[] = []
  const first = capturePerformance(run, origin)
  const fresh = await collect(
    origin,
    run,
    30,
    ({ path }) => Promise.resolve(page(path, 30)),
    new AbortController().signal,
    {
      ...first,
      journal: {
        replay: [],
        record: (seq: number, entry: JournalEntry) => {
          entries[seq] = JSON.parse(JSON.stringify(entry))
          return Promise.resolve(true)
        },
      },
    },
  )
  assert.ok(fresh.ok)
  const journaled = entries.filter(
    (entry): entry is { path: string; observation: { resources?: number[] } } =>
      !!entry && typeof entry === 'object' && 'path' in entry,
  )
  const measured = journaled.filter((entry) => entry.observation.resources)
  assert.equal(measured.length, fresh.details.pages.filter((p) => p.status === 200).length)
  // scripts, inline scripts, stylesheets, ..., blocking scripts, blocking styles, preloads
  assert.deepEqual(measured[0]?.observation.resources, [1, 0, 1, 0, 0, 0, 0, 0, 1, 1, 0])

  // The second attempt replays every entry and fetches nothing again.
  const restored = new Map<string, unknown>()
  const replayed = await collect(
    origin,
    run,
    30,
    () => Promise.reject(new Error('A journaled path was fetched again')),
    new AbortController().signal,
    {
      measure: () => assert.fail('A replayed page was measured again'),
      restore: (path, resources) => restored.set(path, resources),
      journal: { replay: entries, record: () => Promise.resolve(true) },
    },
  )
  assert.ok(replayed.ok)
  assert.equal(restored.size, measured.length)
  assert.deepEqual(restored.get('/'), [1, 0, 1, 0, 0, 0, 0, 0, 1, 1, 0])
})

await test('live, template link and performance contracts accept the new fields', () => {
  const live = {
    pageLimit: 500,
    checked: 12,
    planned: 40,
    queued: 28,
    errors: 1,
    failed: 0,
    startedAt: 1_800_000_000_000,
    lastAt: 1_800_000_009_000,
    perSecond: 1.3,
    recent: [],
    active: [{ path: '/artikel/12', startedAt: 1_800_000_008_000, ms: 1200 }],
    concurrency: { current: 2, maximum: 4, limited: 'rate_limit' },
    outcomes: { ok: 10, redirected: 1, errors: 1, failed: 0 },
    series: [{ at: 1_800_000_000_000, planned: 4, ok: 1, failed: 0 }],
    updatedAt: 1_800_000_009_200,
  }
  assert.ok(CrawlLive.safeParse(live).success)
  // Seven parallel requests exceed the gateway pool.
  assert.equal(CrawlLive.safeParse({ ...live, active: Array(7).fill(live.active[0]) }).success, false)
  assert.ok(AuditStatsQuery.safeParse({ part: 'repeated', auditId: run }).success)
  const link = { path: '/cancel', pages: 471, states: ['noindex'], urlId: run }
  assert.ok(
    AuditStats.safeParse({ part: 'repeated', workspaceId: run, auditId: run, links: [link] }).success,
  )
  assert.equal(
    AuditStats.safeParse({
      part: 'repeated',
      workspaceId: run,
      auditId: run,
      links: Array(repeatedRunLimit + 1).fill(link),
    }).success,
    false,
  )
  assert.ok(PerformanceSummary.shape.lab.shape.transfer.safeParse(null).success)
  const parts = ['page', 'pages', 'sample', 'summary']
  assert.deepEqual(AuditPerformance.options.map((option) => option.shape.part.value).sort(), parts)
  assert.deepEqual(AuditPerformanceQuery.options.map((option) => option.shape.part.value).sort(), parts)
  const sample = { part: 'sample', workspaceId: run, auditId: run, measured: [] }
  assert.ok(AuditPerformance.safeParse(sample).success)
  const failed = { urlId: run, detail: { state: 'failed', reason: 'timeout' } }
  assert.equal(AuditPerformance.safeParse({ ...sample, measured: [failed] }).success, false)
})
