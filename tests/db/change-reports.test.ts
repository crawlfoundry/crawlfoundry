import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { changeReports, Fault, indexPingService } from '@crawlfoundry/core'
import { google, indexMonitor, StorageError, type Principal } from '@crawlfoundry/database'
import { keyFile } from '@crawlfoundry/contracts/index-ping'
import { agentServer, without } from '../agent.ts'
import { indexNowWorld } from '../index-now.ts'
import { goLive } from '../live-changes.ts'
import { setup } from '../setup.ts'
import { site } from './action-agent-fixture.ts'
import { answer, connectSearch, watchPages } from './index-fixture.ts'
import { signIn } from './route-access-fixture.ts'

const day = 86_400_000
const code = (expected: string) => (error: unknown) =>
  (error instanceof Fault || error instanceof StorageError) && error.code === expected

await test('a change is followed from its report to the index and the clicks', async (suite) => {
  await using t = await setup()
  const { a, b, owner, customerA } = t.fixture
  const people = await signIn(t)
  const world = indexNowWorld()
  const ping = indexPingService(t.app, { send: world.send })
  const live = { admin: t.admin, db: t.app }
  const read = async (person: Principal = owner, w: WorkspaceId = a) => changeReports(t.app, person, w)
  const found = async (id: string) => {
    const change = (await read()).changes.find((row) => row.id === id)
    assert.ok(change, id)
    return change
  }

  assert.partialDeepStrictEqual(await read(), {
    ...{ mayReport: true, proven: false, google: null, changes: [] },
    summary: { changes: 0, open: 0, arrived: 0, arrivalDays: null, clicks: null },
  })
  const beds = await goLive(live, owner, a, {
    ...{ goal: 'Hochbeete neu gegliedert', pages: ['/hochbeete', '/hochbeete/laerche'], ago: 1 },
  })
  const roses = await goLive(live, owner, a, {
    ...{ goal: 'Rosenratgeber erweitert', pages: ['/rosen'], ago: 10 },
    clicks: { before: 1008, after: 320, days: 7 },
  })
  const titles = await goLive(live, owner, a, {
    ...{ goal: 'Seitentitel gekürzt', pages: ['/balkon', '/teich'], ago: 32 },
    clicks: { before: 2800, after: 3360, days: 28 },
  })
  await goLive(live, owner, a, { goal: 'Längst vorbei', pages: ['/alt'], ago: 43 })

  await suite.test('six weeks count, older reports are no longer needed', async () => {
    const { changes, summary } = await read()
    assert.deepEqual(
      changes.map((row) => [row.id, row.report, row.google, row.counts.pages, row.counts.open]),
      [
        [beds.packageId, 'open', 'unchecked', 2, 2],
        [roses.packageId, 'open', 'unchecked', 1, 1],
        [titles.packageId, 'late', 'unchecked', 2, 0],
      ],
    )
    assert.deepEqual(
      changes.map(({ impact }) => impact),
      [
        { state: 'measuring', days: 0, before: null, after: null, change: null },
        { state: 'measuring', days: 7, before: 36, after: 45.7, change: 0.27 },
        { state: 'done', days: 28, before: 100, after: 120, change: 0.2 },
      ],
    )
    assert.partialDeepStrictEqual(summary, {
      ...{ changes: 3, pages: 5, open: 3, openChanges: 2, unchecked: 3, measured: 1 },
      clicks: { before: 2800, after: 3360 },
    })
  })

  await suite.test('a report counts from the change on, a failed one stays open', async () => {
    const { key } = await ping.check(owner, a)
    world.files.set(keyFile('garten.example', key ?? ''), key ?? '')
    await ping.check(owner, a)
    assert.equal((await read()).proven, true)
    await ping.submit(owner, a, ['/hochbeete', '/rosen'])
    const half = await found(beds.packageId)
    assert.deepEqual([half.report, half.reportedAt, half.counts.open], ['open', null, 1])
    const sent = await found(roses.packageId)
    assert.deepEqual([sent.report, sent.counts.open], ['reported', 0])
    assert.ok((sent.reportedAt ?? 0) >= roses.liveAt)
    await t.admin.query(
      "UPDATE data.index_ping_batch SET state='failed',reason='unavailable',sent_at=sent_at-660000",
    )
    assert.equal((await found(roses.packageId)).report, 'failed')
    await ping.submit(owner, a, ['/hochbeete', '/hochbeete/laerche', '/rosen'])
    assert.equal((await read()).summary.open, 0)
    // Reported before the change went live.
    await t.admin.query('UPDATE data.index_ping_batch SET sent_at=sent_at-$1::bigint', [2 * day])
    assert.equal((await found(beds.packageId)).report, 'open')
    assert.equal((await found(roses.packageId)).report, 'reported')
  })

  await suite.test('what Google says comes from the watch and from single checks', async () => {
    const source = await connectSearch(t, a, owner.subject)
    const monitor = await watchPages(t, a, source, ['/rosen', '/balkon'])
    assert.partialDeepStrictEqual((await read()).google, {
      ...{ source, origin: 'https://garten.example', limit: 2000 },
    })
    await answer(t, monitor, { '/rosen': 1, '/balkon': 1 })
    const crawled = (path: string, at: number) =>
      t.admin.query('UPDATE data.index_page SET crawled_at=$2 WHERE path=$1', [path, at])
    // In the index, though still with the text from before the change.
    await crawled('/rosen', roses.liveAt - day)
    assert.equal((await found(roses.packageId)).google, 'waiting')
    await crawled('/rosen', roses.liveAt + 2 * day)
    const arrived = await found(roses.packageId)
    assert.deepEqual([arrived.google, arrived.counts.fetched], ['indexed', 1])
    assert.equal(arrived.arrivedAt, roses.liveAt + 2 * day)
    // A single check of an address outside the watch is still there afterwards.
    const observation = {
      ...{ verdict: 'NEUTRAL', robots: null, indexing: null, fetch: null },
      ...{ crawledAt: null, googleCanonical: null, userCanonical: null },
    }
    const check = (given?: string) =>
      site(t, owner, a, 'start', async (tx, s) => {
        const { stamp } = await google.inspectionAuthority(tx, s, source)
        return indexMonitor.save(tx, s, source, given ?? stamp ?? '', [
          { path: '/teich', state: 3, crawledAt: null, canonical: null, observation },
        ])
      })
    assert.equal(await check('x'.repeat(64)), false)
    assert.equal(await check(), true)
    const mixed = await found(titles.packageId)
    assert.deepEqual([mixed.google, mixed.counts.notIndexed], ['not_indexed', 1])
    assert.equal(mixed.pages.find(({ path }) => path === '/teich')?.google?.status, 'discovered')
    const { summary } = await read()
    assert.deepEqual([summary.arrived, summary.arrivalDays], [1, { from: 2, to: 2 }])
    const { rows } = await t.admin.query<{ url: string }>('SELECT url FROM data.inspection_history')
    assert.deepEqual(
      rows.map(({ url }) => url),
      ['https://garten.example/teich'],
    )
  })

  await suite.test('who may read and what belongs to another website', async () => {
    const seen = await read(people.reader)
    assert.deepEqual([seen.mayReport, seen.changes.length], [false, 3])
    assert.deepEqual((await read(owner, b)).changes, [])
    await assert.rejects(read(people.foreign), code('not_found'))
  })

  await suite.test('programs read the same way, filtered by the open step', async () => {
    await using server = await agentServer(t, {
      providers: { external: true, externalSend: world.send },
    })
    const program = await server.connect('mcp')
    const ask = async (from: typeof program, args: object) => {
      const reply = await server.call(from, 'actions_get', { site: a, view: 'reports', ...args })
      assert.equal(reply.status, 200, reply.text)
      return reply.body.data as { openPages: number; items: { id: string; pages: { path: string }[] }[] }
    }
    const all = await ask(program, {})
    assert.partialDeepStrictEqual(all, {
      ...{ changes: 3, openPages: 2, reporting: 'ready', searchConsole: 'ready' },
    })
    assert.equal(all.items.length, 3)
    const ids = async (open: string) => (await ask(program, { open })).items.map(({ id }) => id)
    assert.deepEqual(await ids('report'), [beds.packageId])
    assert.deepEqual(await ids('google'), [beds.packageId, titles.packageId])
    const reader = await server.connect('mcp', { rights: without('audit', 'run') })
    assert.equal((await ask(reader, {})).items.length, 3)
    const elsewhere = await server.connect('api', { customer: customerA, sites: [a] })
    const refused = await server.rest(elsewhere, 'GET', `/api/v1/sites/${b}/impact/reports`)
    assert.deepEqual([refused.status, refused.body.error], [404, 'not_found'])
  })
})
