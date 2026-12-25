// A website with 50,000 pages against a simulated Google. The clock is given, so weeks pass in
// seconds. Everything else is the way of the product: list, search data, requests, storage, view.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { indexMonitors } from '@crawlfoundry/core'
import { ProviderResponse, searchConsole, type Transport } from '@crawlfoundry/core/providers'
import { indexMonitor, listScopes } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { connectSearch, watchPages } from './index-fixture.ts'

const minute = 60_000
const quarter = 15 * minute
const day = 24 * 60 * minute
const total = 50_000
const clicked = 2000

await test('50,000 pages are checked within the limits of Google', async (suite) => {
  await using t = await setup()
  await using worker = await t.worker().then((db) => ({
    db,
    [Symbol.asyncDispose]: () => db.close(),
  }))
  const { a } = t.fixture
  const [scope] = await t.app.read(t.fixture.owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const owner = { ...t.fixture.owner, expectedAccess: scope.stamp }
  const { rows } = await t.admin.query<{ domain: string }>(
    'SELECT domain FROM app.workspace WHERE id=$1',
    [a],
  )
  const domain = rows[0]!.domain
  const origin = 'https://' + domain
  const target = 'sc-domain:' + domain
  const source = await connectSearch(t, a, owner.subject)
  const paths = Array.from(
    { length: total },
    (_, i) => `/kategorie-${String(i % 90)}/seite-${String(i)}/`,
  )
  const started = performance.now()
  const seconds = () => Math.round((performance.now() - started) / 100) / 10

  // Ends in the past even after the longest allowed round, so the view has its full trend.
  let now = Date.now() - 37 * day
  const start = now
  const asked: number[] = []
  const answers = new Map<string, number>()
  let failed = 0
  const google: Transport = (item) => {
    if (item.url.endsWith('/sites'))
      return Promise.resolve(
        JSON.stringify({ siteEntry: [{ siteUrl: target, permissionLevel: 'siteOwner' }] }),
      )
    const body = JSON.parse(item.body ?? '{}') as { inspectionUrl?: string; startRow?: number }
    if (!body.inspectionUrl) {
      const first = body.startRow ?? 0
      return Promise.resolve(
        JSON.stringify({
          rows: paths.slice(first, Math.min(first + 5000, clicked)).map((path, i) => ({
            keys: [origin + path],
            clicks: clicked - first - i,
            impressions: 5000,
          })),
        }),
      )
    }
    asked.push(now)
    const path = body.inspectionUrl.slice(origin.length)
    // One request in 500 fails without an answer.
    if (asked.length % 500 === 0) {
      failed++
      return Promise.reject(new ProviderResponse(404))
    }
    answers.set(path, (answers.get(path) ?? 0) + 1)
    const number = Number(/seite-(\d+)/.exec(path)?.[1])
    const coverage = number % 5 ? 'Submitted and indexed' : 'Crawled - currently not indexed'
    return Promise.resolve(
      JSON.stringify({
        inspectionResult: {
          indexStatusResult: {
            ...{ verdict: number % 5 ? 'PASS' : 'NEUTRAL', coverageState: coverage },
            ...{ lastCrawlTime: '2026-12-01T08:00:00Z', googleCanonical: body.inspectionUrl },
          },
        },
      }),
    )
  }
  const watch = indexMonitors(
    t.app,
    {
      background: () => Promise.resolve(searchConsole('synthetic-access', google)),
      access: () => Promise.reject(new Error('Nobody checks a page here')),
    },
    { now: () => now },
  )
  const signal = new AbortController().signal
  const monitor = await watchPages(t, a, source, [], start)
  await t.admin.query('UPDATE data.index_monitor SET searched_at=NULL,list_due_at=0,search_due_at=0')

  await suite.test('the whole list arrives in one step', async () => {
    const ticket = await indexMonitor.takeList(worker.db, now)
    assert.ok(ticket)
    const pages = new Map(paths.map((path) => [path, start - 30 * day] as const))
    const from = performance.now()
    assert.ok(await indexMonitor.finishList(worker.db, ticket, { pages, complete: true }, now))
    console.log('list', Math.round(performance.now() - from), 'ms')
    const { rows: stored } = await t.admin.query<{ n: number }>(
      'SELECT count(*)::integer AS n FROM data.index_page WHERE monitor=$1',
      [monitor],
    )
    assert.equal(stored[0]?.n, total)
  })

  let seen = 0
  await suite.test('every page is answered once, important ones every week', async () => {
    const until = start + 45 * day
    for (; now < until && seen < total; now += quarter) {
      // One step per quarter of an hour: a batch, or once a day the search data.
      await watch.work(signal)
      seen = answers.size
    }
    const days = (now - start) / day
    console.log('round', Math.round(days * 10) / 10, 'days,', asked.length, 'requests,', seconds(), 's')
    assert.equal(answers.size, total)
    // 50,000 pages and 2,000 pages every week, with 1,975 requests a day.
    assert.ok(days < 37, String(days))
    assert.ok(failed > 50)
    const weekly = paths.slice(0, clicked).filter((path) => (answers.get(path) ?? 0) >= 4)
    assert.ok(weekly.length > clicked * 0.95, String(weekly.length))
  })

  await suite.test('no day and no minute goes beyond the limit', () => {
    let first = 0
    let most = 0
    let burst = 0
    let minuteStart = 0
    asked.forEach((at, i) => {
      while (asked[first]! <= at - day) first++
      while (asked[minuteStart]! <= at - minute) minuteStart++
      most = Math.max(most, i - first + 1)
      burst = Math.max(burst, i - minuteStart + 1)
    })
    assert.ok(most <= 2000, String(most))
    assert.ok(burst <= 600, String(burst))
    assert.ok(most > 1900, String(most))
  })

  await suite.test('the view stays fast', async () => {
    const measure = async (name: string, run: () => Promise<unknown>) => {
      const from = performance.now()
      await run()
      const took = Math.round(performance.now() - from)
      console.log(name, took, 'ms')
      assert.ok(took < 3000, name + ' ' + String(took))
    }
    const page = { source, sort: 'clicks', descending: true, page: 1, size: 25 } as const
    await measure('state', async () => {
      const state = await watch.state(owner, a, { source })
      assert.partialDeepStrictEqual(state.watch, { pages: total, checked: total, skipped: 0 })
      assert.partialDeepStrictEqual(state.watch?.round, { first: false })
      assert.ok(state.watch && state.watch.days.length > 14)
      const crawled = state.watch?.statuses.find((row) => row.status === 'crawled')
      assert.equal(crawled?.count, total / 5)
    })
    await measure('first page', () => watch.pages(owner, a, { ...page, filter: {} }))
    await measure('last page', () => watch.pages(owner, a, { ...page, filter: {}, page: 2000 }))
    await measure('filter', async () => {
      const found = await watch.pages(owner, a, {
        ...page,
        filter: { status: 'crawled', text: 'kategorie-10/' },
      })
      assert.ok(found.total > 0)
    })
    await measure('export of 5,000 rows', async () => {
      let after = 0
      for (let i = 0; i < 5; i++) {
        const part = await watch.rows(owner, a, { source, filter: {}, after })
        assert.equal(part.rows.length, 1000)
        after = part.next ?? 0
      }
    })
    // Finds nothing, so it has to look at every page.
    await measure('export of changes', async () => {
      const part = await watch.rows(owner, a, { source, filter: { move: 'dropped' }, after: 0 })
      assert.deepEqual([part.rows.length, part.next], [0, null])
    })
  })

  await suite.test('the table stays small', async () => {
    const { rows: size } = await t.admin.query<{ bytes: string }>(
      `SELECT sum(pg_total_relation_size(c)) AS bytes FROM unnest(ARRAY['data.index_page','data.index_change',
         'data.index_day','data.index_quota']::regclass[]) c`,
    )
    const bytes = Number(size[0]?.bytes)
    console.log('storage', Math.round(bytes / 1e6), 'MB', Math.round(bytes / total), 'bytes per page')
    assert.ok(bytes < 60e6, String(bytes))
    console.log('all', seconds(), 's')
  })
})
