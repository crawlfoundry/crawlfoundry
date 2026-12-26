// The free check whether saved links still stand (link_checks.sql, docs/backlinks.md): only links of
// a saved list, one page of a host at a time, retries, limits and rights until the last request.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { FetchJob, Fetched, FetchPage } from '@crawlfoundry/contracts/fetch'
import { linkCheckService, readLinkCheck } from '@crawlfoundry/core/link-checks'
import { linkChecks, work } from '@crawlfoundry/database'
import { setup, type TestSystem } from '../setup.ts'
import { date, save } from './market-lists-fixture.ts'

const target = 'https://garten.example/rosen'
const link = (from: string, value: number, extra: object = {}) => ({
  ...{ from, to: target, anchor: 'Rosen', follow: true, first: null, lost: null },
  authority: { name: 'Page rank', value, max: 1000 },
  ...extra,
})
const saveLinks = (t: TestSystem, site: WorkspaceId, links: object[], ago = 1) =>
  save(t, site, 'marketLinks', ago, { delivery: 'purchase', total: links.length, links })
const answer = (html: string, status = 200): Fetched => ({
  ...{ ok: true, path: '/', status, redirects: 0 },
  html: status === 200 ? html : '',
})
const anchor = `<a href="${target}">Rosen</a>`
const never = new AbortController().signal

await test('links are read politely and judged once', async (suite) => {
  await using t = await setup()
  const { a, b, owner, reader, other } = t.fixture
  const checks = linkCheckService(t.app)
  const worker = await t.worker()
  await using end = new AsyncDisposableStack()
  end.defer(() => worker.close())

  await suite.test('without a crawler or a list nothing starts', async () => {
    await assert.rejects(checks.start(owner, a, {}), { code: 'not_found' })
    await saveLinks(t, a, [
      link('https://eins.auditfixture/a', 900),
      link('https://eins.auditfixture/b', 800),
      link('https://zwei.auditfixture/weg', 700),
      link('https://drei.auditfixture/thema.php', 600),
      link('https://vier.auditfixture/', 500),
    ])
    // Nobody ever set up a crawler. Later it is only away for a moment.
    await assert.rejects(checks.start(owner, a, {}), { code: 'not_configured' })
    await work.markSiteCrawl(worker, true)
    await work.markSiteCrawl(worker, false)
    await assert.rejects(checks.start(owner, a, {}), { code: 'unavailable' })
    await work.markSiteCrawl(worker, true)
    await assert.rejects(checks.start(reader, a, {}), { code: 'forbidden' })
    await assert.rejects(checks.start(other, a, {}), { code: 'not_found' })
    const foreign = { from: 'https://eins.auditfixture/c', to: target }
    await assert.rejects(checks.start(owner, a, { selection: { kind: 'links', links: [foreign] } }), {
      code: 'not_found',
    })
  })

  let at = Date.now() + 1000
  const jobs: FetchJob[] = []
  const pages: Record<string, () => Fetched> = {
    'https://eins.auditfixture/a': () => answer(anchor),
    'https://eins.auditfixture/b': () => answer(`<a href="${target}" rel="nofollow">Rosen</a>`),
    'https://zwei.auditfixture/weg': () => answer('', 404),
    'https://drei.auditfixture/thema.php': () => answer('<a href="/">Start</a>'),
    'https://vier.auditfixture/': () => ({ ok: false, reason: 'robots' }),
  }
  const fetch: FetchPage = async (job, _signal, authorize) => {
    assert.equal(await authorize?.(), true)
    jobs.push(job)
    return pages[job.origin + job.path]!()
  }
  const step = () => readLinkCheck(worker, fetch, never, at)

  await suite.test('every state has its reason and a host rests between two pages', async () => {
    const { check } = await checks.start(owner, a, {})
    assert.deepEqual([check.state, check.day, check.counts.open], ['running', date(1), 5])
    await assert.rejects(checks.start(owner, a, {}), { code: 'conflict' })
    // The second page of the first host waits five seconds.
    for (const more of [true, true, true, true, false]) assert.equal(await step(), more)
    assert.deepEqual(
      jobs.map((job) => job.origin + job.path),
      [
        'https://eins.auditfixture/a',
        'https://zwei.auditfixture/weg',
        'https://drei.auditfixture/thema.php',
        'https://vier.auditfixture/',
      ],
    )
    at += 5001
    assert.equal(await step(), true)
    const done = await checks.get(owner, a, { id: check.id })
    assert.deepEqual(done.check.counts, {
      ...{ total: 5, open: 0, present: 1, changed: 1, gone: 1, unreachable: 2 },
    })
    assert.equal(done.check.state, 'complete')
    assert.deepEqual(
      done.rows.map((row) => [row.state, row.reason, row.status, row.changes.join()]),
      [
        ['present', null, 200, ''],
        ['changed', null, 200, 'follow'],
        ['gone', null, 404, ''],
        // The saved address lost its query, so the missing link proves nothing.
        ['unreachable', 'incomplete', 200, ''],
        ['unreachable', 'robots', null, ''],
      ],
    )
    assert.deepEqual(done.rows[1]!.now, { to: target, anchor: 'Rosen', follow: false })
    const gone = await checks.get(owner, a, { id: check.id, state: 'gone' })
    assert.deepEqual([gone.total, gone.nextCursor], [1, null])
    await assert.rejects(checks.get(owner, b, { id: check.id }), { code: 'not_found' })
    assert.equal((await checks.list(reader, a)).checks.length, 1)
  })
  await suite.test('a page that fails for a moment comes back three times', async () => {
    pages['https://eins.auditfixture/a'] = () => ({ ok: false, reason: 'busy' })
    const only = [{ from: 'https://eins.auditfixture/a', to: target }]
    const { check } = await checks.start(owner, a, { selection: { kind: 'links', links: only } })
    at = Date.now() + 20_000
    for (let attempt = 1; attempt <= 3; attempt++) {
      assert.equal(await step(), true)
      assert.equal(await step(), false)
      at += 600_001
    }
    const { rows } = await checks.get(owner, a, { id: check.id })
    assert.deepEqual([rows[0]!.state, rows[0]!.reason], ['unreachable', 'busy'])
  })
  await suite.test(
    'a person stops a check, and lost rights end it before the next request',
    async () => {
      const first = await checks.start(owner, a, {})
      const { check } = await checks.stop(owner, a, first.check.id)
      assert.deepEqual([check.state, check.counts.unreachable], ['stopped', 5])
      await assert.rejects(checks.stop(owner, a, check.id), { code: 'not_found' })
      await checks.start(owner, a, {})
      at = Date.now() + 700_000
      const ticket = await linkChecks.take(worker, at)
      assert.ok(ticket)
      assert.equal(await linkChecks.active(worker, ticket), true)
      await t.admin.query(
        `UPDATE app.organization SET modules_version=modules_version+1,disabled_modules='{backlinks}'
       WHERE id=(SELECT organization_id FROM app.workspace WHERE id=$1)`,
        [a],
      )
      assert.equal(await linkChecks.active(worker, ticket), false)
      assert.equal(await linkChecks.take(worker, at), null)
      const state = await t.admin.query<{ state: string }>(
        'SELECT state FROM data.link_check WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 1',
        [a],
      )
      assert.equal(state.rows[0]?.state, 'stopped')
    },
  )
})

await test('a website checks at most 1,000 links a day', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  const checks = linkCheckService(t.app)
  const worker = await t.worker()
  await using end = new AsyncDisposableStack()
  end.defer(() => worker.close())
  await work.markSiteCrawl(worker, true)
  await saveLinks(
    t,
    a,
    Array.from({ length: 500 }, (_, i) => link(`https://blog${i}.auditfixture/`, 100)),
  )
  const all = { selection: { kind: 'strongest' as const, count: 500 } }
  for (let run = 0; run < 2; run++)
    await checks.stop(owner, a, (await checks.start(owner, a, all)).check.id)
  await assert.rejects(checks.start(owner, a, { selection: { kind: 'strongest', count: 1 } }), {
    code: 'limit_reached',
  })
})
