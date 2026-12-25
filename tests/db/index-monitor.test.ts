// The watch of a website in the Google index (index_monitor.sql) with a given clock: who may do
// what, how requests are shared, what one reading changes and what stays when access ends.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { IndexPageQuery } from '@crawlfoundry/contracts/index-monitor'
import { indexMonitor, google, type Principal } from '@crawlfoundry/database'
import { sql } from 'drizzle-orm'
import { Client } from 'pg'
import { setup, type TestSystem } from '../setup.ts'
import { site } from './action-agent-fixture.ts'
import { checkFunctionAccess } from './migration-catalog.ts'
import { answer, authority, connectSearch, watchPages } from './index-fixture.ts'

const minute = 60_000
const hour = 60 * minute
const day = 24 * hour
const quarter = 15 * minute

type Person = Extract<Principal, { kind: 'session' }>
const paths = (count: number, prefix = '/seite-') =>
  Array.from({ length: count }, (_, i) => prefix + String(i))
const reader = (t: TestSystem, person: Person, w: WorkspaceId) => ({
  state: (source: string) => site(t, person, w, 'read', (tx, s) => indexMonitor.state(tx, s, source)),
  pages: (source: string, change: Partial<IndexPageQuery> = {}) =>
    site(t, person, w, 'read', (tx, s) =>
      indexMonitor.pages(tx, s, {
        ...{ source, filter: {}, sort: 'clicks', descending: true, page: 1, size: 100 },
        ...change,
      }),
    ),
  command: (source: string, action: 'start' | 'pause' | 'resume') =>
    site(t, person, w, 'start', (tx, s) => indexMonitor.command(tx, s, { source, action })),
})
const list = (names: readonly string[], at: number | null = null) =>
  new Map(names.map((path) => [path, at] as const))
const indexed = (batch: indexMonitor.Batch, state = 1) =>
  batch.pages.map(({ id }) => ({ id, state, crawledAt: null, canonical: null }))

await test('a manager runs the watch, everyone with access reads it', async (suite) => {
  await using t = await setup()
  const { owner, editor, reader: guest, other, a, b } = t.fixture
  await using worker = await t.worker().then((db) => ({
    db,
    [Symbol.asyncDispose]: () => db.close(),
  }))
  const source = await connectSearch(t, a, owner.subject)
  const own = reader(t, owner, a)

  await suite.test('new functions keep their rights', () => checkFunctionAccess(t.admin))

  await suite.test('nothing runs before somebody starts it', async () => {
    assert.partialDeepStrictEqual(await own.state(source), {
      watch: null,
      offer: { found: 0, pages: 0, days: 1, limit: 2000 },
    })
    const later = Date.now() + 30 * day
    assert.equal(await indexMonitor.takeBatch(t.app, later), null)
    assert.equal(await indexMonitor.takeSearch(t.app, later), null)
    assert.equal(await indexMonitor.takeList(worker.db, later), null)
  })

  await suite.test('readers, editors and strangers cannot start it', async () => {
    for (const person of [editor, guest])
      await assert.rejects(reader(t, person, a).command(source, 'start'))
    await assert.rejects(reader(t, other, a).command(source, 'start'))
    await assert.rejects(reader(t, other, a).state(source))
    // The source belongs to another website of the same person.
    await assert.rejects(reader(t, owner, b).command(source, 'start'))
    assert.equal(await reader(t, owner, b).state(source), null)
  })

  await suite.test('starting takes over the definite answers of earlier single checks', async () => {
    const saved = (verdict: string, facts: object = {}) =>
      JSON.stringify({
        ...{ verdict, robots: null, indexing: null, fetch: null, crawledAt: 5 },
        ...{ googleCanonical: null, userCanonical: null, ...facts },
      })
    await t.admin.query(
      `INSERT INTO data.inspection_history(source,url,checked_at,attempted_at,current)
       SELECT $1,'https://'||w.domain||v.path,$2,$2,v.current::jsonb FROM app.workspace w CROSS JOIN (VALUES
         ('/alt-gut',$4),('/alt-noindex',$5),('/alt-unklar',$6)) v(path,current) WHERE w.id=$3`,
      [
        ...[source, Date.now() - day, a, saved('PASS')],
        ...[saved('NEUTRAL', { indexing: 'BLOCKED_BY_META_TAG' }), saved('NEUTRAL')],
      ],
    )
    assert.equal(await own.command(source, 'start'), 'ok')
    assert.equal(await own.command(source, 'start'), 'conflict')
    const found = await reader(t, guest, a).pages(source, { sort: 'path', descending: false })
    assert.deepEqual(
      found?.rows.map(({ path, status, crawledAt }) => [path, status, crawledAt]),
      [
        ['/alt-gut', 'indexed', 5],
        ['/alt-noindex', 'noindex', 5],
      ],
    )
  })

  await suite.test('the worker lists the pages, Google decides the order', async () => {
    const ticket = await indexMonitor.takeList(worker.db)
    assert.ok(ticket)
    assert.equal(await indexMonitor.takeList(worker.db), null, 'one reader at a time')
    assert.equal(await indexMonitor.listActive(worker.db, ticket), true)
    const names = ['/a', '/b', '/c', '/alt-gut', '/zu/lang' + 'x'.repeat(600)]
    assert.ok(await indexMonitor.finishList(worker.db, ticket, { pages: list(names), complete: true }))
    // Without clicks nothing is asked yet. The first requests belong to the strongest pages.
    assert.equal(await indexMonitor.takeBatch(t.app), null)
    const search = await indexMonitor.takeSearch(t.app)
    assert.ok(search)
    const pages = new Map([
      ['/c', { clicks: 9, impressions: 100 }],
      ['/nur-suche', { clicks: 1, impressions: 7 }],
      ['/b', { clicks: 0, impressions: 50 }],
    ])
    assert.ok(await indexMonitor.finishSearch(t.app, search, { pages, complete: true }))
    const batch = await indexMonitor.takeBatch(t.app)
    assert.ok(batch)
    assert.deepEqual(
      new Set(batch.pages.map(({ path }) => path)),
      new Set(['/c', '/nur-suche', '/b', '/a']),
    )
    assert.equal(await indexMonitor.active(t.app, batch), true)
    assert.ok(await indexMonitor.finishBatch(t.app, batch, indexed(batch), null))
    assert.equal(await indexMonitor.finishBatch(t.app, batch, [], null), false, 'the lease is spent')
    const state = await own.state(source)
    assert.partialDeepStrictEqual(state?.watch, {
      ...{ pause: null, pages: 6, checked: 6, skipped: 0 },
      ...{ quota: { used: 4, limit: 2000 }, statuses: [{ status: 'indexed', count: 5 }] },
    })
  })

  await suite.test('only its own role may run a background step', async () => {
    await assert.rejects(worker.db.process((tx) => tx.execute(sql`SELECT data.take_index_batch(NULL)`)))
    await assert.rejects(t.app.entry((tx) => tx.execute(sql`SELECT data.take_index_list(NULL)`)))
    await assert.rejects(
      site(t, owner, a, 'start', (tx) => tx.execute(sql`SELECT data.take_index_batch(NULL)`)),
    )
  })

  await suite.test('pausing stops everything until a manager resumes', async () => {
    await assert.rejects(reader(t, editor, a).command(source, 'pause'))
    assert.equal(await own.command(source, 'pause'), 'ok')
    assert.equal(await own.command(source, 'pause'), 'conflict')
    assert.equal((await own.state(source))?.watch?.pause, 'user')
    const later = Date.now() + 9 * day
    assert.equal(await indexMonitor.takeBatch(t.app, later), null)
    assert.equal(await indexMonitor.takeList(worker.db, later), null)
    assert.equal(await own.command(source, 'resume'), 'ok')
    assert.ok(await indexMonitor.takeList(worker.db, later))
  })

  await suite.test('without the right no request goes out and nothing is stored', async () => {
    const at = Date.now() + 10 * day
    const batch = await indexMonitor.takeBatch(t.app, at)
    assert.ok(batch)
    const modules = (names: string[]) =>
      t.admin.query('UPDATE app.organization SET disabled_modules=$1 WHERE id=$2', [
        names,
        t.fixture.org,
      ])
    await modules(['googleSearch'])
    assert.equal(await indexMonitor.active(t.app, batch), false)
    assert.equal(await indexMonitor.finishBatch(t.app, batch, indexed(batch, 8), null, at), false)
    assert.equal(await indexMonitor.takeBatch(t.app, at + day), null)
    await modules([])
    assert.equal((await own.state(source))?.watch?.pause, null, 'it goes on by itself')
    const next = await indexMonitor.takeBatch(t.app, at + 2 * day)
    assert.ok(next)
    // The product drops the Google login of a member who may no longer manage.
    await t.admin.query("UPDATE app.membership SET role='member',level='edit' WHERE user_id=$1", [
      owner.subject,
    ])
    assert.equal(await indexMonitor.active(t.app, next), false)
    assert.equal(await indexMonitor.takeBatch(t.app, at + 3 * day), null)
    assert.equal(await authority(t, source), null)
    const state = await reader(t, guest, a).state(source)
    assert.partialDeepStrictEqual(state?.watch, { pause: 'permission', pages: 6 })
  })
})

await test('one property has one quota, whoever asks', async (suite) => {
  await using t = await setup()
  const { owner, a, b } = t.fixture
  const start = Date.parse('2026-12-01T00:00:00Z')
  const target = 'sc-domain:example'
  const sources = [
    await connectSearch(t, a, owner.subject, target),
    await connectSearch(t, b, owner.subject, target),
  ]
  await watchPages(t, a, sources[0]!, paths(3000), start - hour)
  await watchPages(t, b, sources[1]!, paths(3000), start - hour)
  const sent: { at: number; count: number; monitor: number }[] = []
  // Google never sees more than 2,000 requests in any 24 hours.
  const spent = (at: number) =>
    sent.filter((row) => row.at > at - day).reduce((sum, row) => sum + row.count, 0)
  const reserve = async (count: number, at: number) => {
    const { rows } = await t.admin.query<{ n: number }>(
      'SELECT data.reserve_index_quota(data.index_property($1),$2,true,$3) AS n',
      [target, count, at],
    )
    if (rows[0]!.n) sent.push({ at, count: rows[0]!.n, monitor: 0 })
    return rows[0]!.n
  }

  await suite.test('two days stay below the limit and both websites get their share', async () => {
    let single = 0
    for (let at = start; at < start + 2 * day; at += quarter) {
      for (;;) {
        const batch = await indexMonitor.takeBatch(t.app, at)
        if (!batch) break
        sent.push({ at, count: batch.pages.length, monitor: batch.monitor })
        await indexMonitor.finishBatch(t.app, batch, indexed(batch), null, at)
      }
      // People keep checking single pages in between, 25 at once.
      if ((at - start) % (3 * hour) === 0) {
        assert.equal(await reserve(25, at + minute), 25, 'a person never waits for the background')
        single += 25
      }
      assert.ok(spent(at + minute) <= 2000)
    }
    const share = (monitor: number) =>
      sent.filter((row) => row.monitor === monitor).reduce((sum, row) => sum + row.count, 0)
    const [first = 0, second = 0] = [...new Set(sent.map((row) => row.monitor))]
      .filter(Boolean)
      .map(share)
    assert.ok(Math.abs(first - second) < 200, `${String(first)} and ${String(second)}`)
    assert.ok(first + second + single > 3700, 'the allowance is used')
  })

  await suite.test('a refusal of Google rests the background, not a person', async () => {
    const at = start + 2 * day
    const batch = await indexMonitor.takeBatch(t.app, at)
    assert.ok(batch)
    assert.ok(await indexMonitor.finishBatch(t.app, batch, [], 'quota', at))
    assert.equal(await indexMonitor.takeBatch(t.app, at + 45 * minute), null)
    assert.equal(await reserve(1, at + 45 * minute), 1)
    const next = await indexMonitor.takeBatch(t.app, at + 61 * minute)
    assert.ok(next, 'one try after an hour')
    assert.ok(await indexMonitor.finishBatch(t.app, next, [], 'quota', at + 61 * minute))
    assert.equal(await indexMonitor.takeBatch(t.app, at + 160 * minute), null, 'then more rarely')
  })

  await suite.test('a request never takes more than is left', async () => {
    const at = start + 20 * day
    for (let i = 0; i < 79; i++) assert.equal(await reserve(25, at + i), 25)
    assert.equal(await reserve(20, at + 100), 20)
    assert.equal(await reserve(6, at + 200), 0, 'all or nothing')
    assert.equal(await reserve(5, at + 200), 5)
    assert.equal(await reserve(1, at + day - 5 * minute), 0)
    assert.equal(await reserve(1, at + day + 6 * minute), 1)
  })
})

await test('one reading at a time', async (suite) => {
  await using t = await setup()
  const { owner, a } = t.fixture
  await using worker = await t.worker().then((db) => ({
    db,
    [Symbol.asyncDispose]: () => db.close(),
  }))
  const start = Date.now() - 20 * day
  const source = await connectSearch(t, a, owner.subject)
  const own = reader(t, owner, a)
  const monitor = await watchPages(t, a, source, paths(6, '/p'), start)
  const row = async (path: string) =>
    (await own.pages(source, { filter: { text: path } }))?.rows.find((page) => page.path === path)
  // The view and the export find the change of a page in different ways and have to agree.
  const agree = async () => {
    for (const move of [undefined, 'pending', 'dropped', 'gained'] as const) {
      const filter = move ? { move } : {}
      const listed = await own.pages(source, { filter })
      const part = await site(t, owner, a, 'read', (tx, s) =>
        indexMonitor.rows(tx, s, { source, filter, after: 0 }),
      )
      assert.ok(listed && part)
      assert.deepEqual(
        part.rows,
        listed.rows.toSorted((x, y) => x.id - y.id),
      )
      assert.equal(part.next, null)
    }
  }
  const lists = async (at: number, names: string[], complete = true, changed: number | null = null) => {
    await t.admin.query('UPDATE data.index_monitor SET list_due_at=0 WHERE id=$1', [monitor])
    const ticket = await indexMonitor.takeList(worker.db, at)
    assert.ok(ticket)
    const found = { pages: list(names, changed), complete }
    assert.ok(await indexMonitor.finishList(worker.db, ticket, found, at))
  }

  await suite.test('a loss needs two answers on two days', async () => {
    const all = Object.fromEntries(paths(6, '/p').map((path) => [path, 1]))
    await answer(t, monitor, all, start)
    await answer(t, monitor, { '/p0': 2 }, start + 7 * day)
    await answer(t, monitor, { '/p0': 2 }, start + 7 * day + hour)
    assert.partialDeepStrictEqual(await row('/p0'), {
      status: 'indexed',
      move: { kind: 'pending', was: 'indexed', at: start + 7 * day },
    })
    await agree()
    await answer(t, monitor, { '/p0': 8 }, start + 8 * day)
    assert.partialDeepStrictEqual(await row('/p0'), {
      status: 'missing',
      move: { kind: 'dropped', was: 'indexed', at: start + 8 * day },
    })
    // Another reason outside the index is the same loss.
    await answer(t, monitor, { '/p0': 9 }, start + 9 * day)
    assert.partialDeepStrictEqual(await row('/p0'), {
      status: 'soft404',
      move: { kind: 'dropped', at: start + 8 * day },
    })
    await agree()
    await answer(t, monitor, { '/p0': 1 }, start + 10 * day)
    assert.partialDeepStrictEqual(await row('/p0'), {
      status: 'indexed',
      move: { kind: 'gained', was: 'soft404', at: start + 10 * day },
    })
    await agree()
  })

  await suite.test('a failed request changes no reading and comes back later', async () => {
    const before = await row('/p1')
    await answer(t, monitor, { '/p1': null }, start + 11 * day)
    assert.deepEqual(await row('/p1'), before)
    const due = await t.admin.query<{ wait: string; failures: number }>(
      "SELECT due_at-$2::bigint AS wait,failures FROM data.index_page WHERE monitor=$1 AND path='/p1'",
      [monitor, start + 11 * day],
    )
    assert.deepEqual(due.rows, [{ wait: String(hour), failures: 1 }])
  })

  await suite.test('filters, sorting and export agree', async () => {
    const paged = await own.pages(source, { filter: { move: 'gained' }, sort: 'since' })
    assert.deepEqual(
      paged?.rows.map(({ path }) => path),
      ['/p0'],
    )
    assert.equal((await own.pages(source, { filter: { status: 'excluded' } }))?.total, 0)
    assert.equal((await own.pages(source, { filter: { status: 'unchecked' } }))?.total, 0)
    assert.equal((await own.pages(source, { filter: { age: 'older' } }))?.total, 5)
    assert.equal((await own.pages(source, { page: 2, size: 10 }))?.rows.length, 0)
    const parts = await site(t, owner, a, 'read', (tx, s) =>
      indexMonitor.rows(tx, s, { source, filter: { text: '/P' }, after: 0 }),
    )
    assert.equal(parts?.rows.length, 6)
    assert.equal(parts.next, null)
    const id = parts.rows[0]!.id
    const detail = await site(t, owner, a, 'read', (tx, s) =>
      indexMonitor.page(tx, s, { source, page: id }),
    )
    assert.deepEqual(
      detail?.history.map(({ status }) => status),
      ['indexed', 'soft404', 'missing'],
    )
  })

  // A command of a person locks the website before the watch. A reading holds the watch already.
  await suite.test('a reading does not wait for a person who holds the website', async () => {
    const person = new Client({ connectionString: t.urls.migrate })
    await person.connect()
    try {
      await person.query('BEGIN')
      await person.query('SELECT FROM app.workspace WHERE id=$1 FOR UPDATE', [a])
      const stored = answer(t, monitor, { '/p2': 1 }, start + 11 * day).then(() => 'stored')
      const limit = new AbortController()
      const waiting = sleep(10_000, 'waiting', { signal: limit.signal }).catch(() => 'stopped')
      const first = await Promise.race([stored, waiting])
      limit.abort()
      await person.query('ROLLBACK')
      await stored
      assert.equal(first, 'stored')
    } finally {
      await person.end()
    }
  })

  await suite.test('a page leaves after two lists without it, never by a broken list', async () => {
    const at = start + 12 * day
    const rest = ['/p0', '/p2', '/p3', '/p4', '/p5']
    await lists(at, rest, false)
    assert.ok(await row('/p1'), 'a cut list proves nothing')
    await lists(at + day, rest)
    await lists(at + day + hour, rest)
    assert.ok(await row('/p1'))
    await lists(at + 3 * day, rest)
    assert.equal(await row('/p1'), undefined)
  })

  await suite.test('a changed page is asked again soon, a rebuilt sitemap is no change', async () => {
    const at = start + 16 * day
    const names = paths(400, '/shop/')
    await lists(at, [...names, '/p0'], true, at - day)
    const all = await t.admin.query<{ path: string }>(
      'SELECT path FROM data.index_page WHERE monitor=$1 AND state=0',
      [monitor],
    )
    assert.equal(all.rows.length, 400)
    await t.admin.query(
      'UPDATE data.index_page SET state=1,checked_at=$2::bigint,due_at=$2::bigint+604800000,turn=3 WHERE monitor=$1',
      [monitor, at],
    )
    const waiting = async () =>
      (
        await t.admin.query('SELECT FROM data.index_page WHERE monitor=$1 AND turn=1 AND due_at<=$2', [
          monitor,
          at + day,
        ])
      ).rowCount
    await t.admin.query('UPDATE data.index_monitor SET list_due_at=0 WHERE id=$1', [monitor])
    const ticket = await indexMonitor.takeList(worker.db, at + day)
    assert.ok(ticket)
    const pages = new Map<string, number | null>([...list(names, at - day), ['/shop/7', at + hour]])
    await indexMonitor.finishList(worker.db, ticket, { pages, complete: true }, at + day)
    assert.equal(await waiting(), 1)
    await lists(at + 2 * day, names, true, at + 30 * hour)
    assert.equal(await waiting(), 1)
  })
})

await test('a failed page and a long trend', async (suite) => {
  await using t = await setup()
  const { owner, a } = t.fixture
  const start = Date.now() - 20 * day
  const source = await connectSearch(t, a, owner.subject)
  const own = reader(t, owner, a)
  const monitor = await watchPages(t, a, source, paths(60, '/p'), start)
  // Without clicks every page belongs to the rotation.
  await t.admin.query('UPDATE data.index_page SET clicks=0 WHERE monitor=$1', [monitor])
  await answer(t, monitor, Object.fromEntries(paths(25, '/p').map((path) => [path, 1])), start)
  const later = paths(60, '/p').slice(25)
  for (let i = 0; i < later.length; i += 25)
    await answer(
      t,
      monitor,
      Object.fromEntries(later.slice(i, i + 25).map((path) => [path, path === '/p59' ? null : 1])),
      start,
    )

  await suite.test('a failed page does not wait behind the whole website', async () => {
    assert.equal((await own.state(source))?.watch?.round.first, true)
    let at = start + 8 * day
    const turn = async () =>
      (
        await t.admin.query<{ turn: number; failures: number }>(
          "SELECT turn,failures FROM data.index_page WHERE monitor=$1 AND path='/p59'",
          [monitor],
        )
      ).rows
    // By now 59 other pages have been due for longer than the next try.
    await answer(t, monitor, { '/p59': null }, at)
    at += 2 * hour
    const batch = await indexMonitor.takeBatch(t.app, at)
    assert.equal(batch?.pages.length, 21)
    assert.ok(batch.pages.some(({ path }) => path === '/p59'))
    for (let failures = 3; failures < 6; failures++) {
      await answer(t, monitor, { '/p59': null }, (at += day))
      assert.deepEqual(await turn(), [{ turn: 1, failures }])
    }
    assert.equal((await own.state(source))?.watch?.round.first, false, 'it holds up no round')
    await answer(t, monitor, { '/p59': null }, at + day)
    assert.deepEqual(await turn(), [{ turn: 3, failures: 6 }], 'then it waits for its turn')
  })

  await suite.test('the trend never holds more than 28 days', async () => {
    await t.admin.query(
      `INSERT INTO data.index_day(monitor,day) SELECT $1,(now() AT TIME ZONE 'UTC')::date-n
       FROM generate_series(-1,60) n ON CONFLICT DO NOTHING`,
      [monitor],
    )
    assert.equal((await own.state(source))?.watch?.days.length, 28)
  })
})

await test('the end of a connection', async (suite) => {
  await using t = await setup()
  const { owner, a } = t.fixture
  await using worker = await t.worker().then((db) => ({
    db,
    [Symbol.asyncDispose]: () => db.close(),
  }))
  const own = reader(t, owner, a)
  let source: string = await connectSearch(t, a, owner.subject)
  const monitor = await watchPages(t, a, source, paths(3))
  await answer(t, monitor, Object.fromEntries(paths(3).map((path) => [path, 1])))
  const detach = () => t.admin.query('DELETE FROM data.measurement_source WHERE id=$1', [source])

  await suite.test('Google refusing the property waits for a person', async () => {
    const at = Date.now() + 8 * day
    for (const [issue, pause] of [
      ['access', 'access'],
      ['property', 'property'],
    ] as const) {
      const batch = await indexMonitor.takeBatch(t.app, at)
      assert.ok(batch)
      assert.ok(await indexMonitor.finishBatch(t.app, batch, [], issue, at))
      assert.equal((await own.state(source))?.watch?.pause, pause)
      assert.equal(await indexMonitor.takeBatch(t.app, at + hour), null)
      assert.equal(await own.command(source, 'resume'), 'ok')
      await t.admin.query('DELETE FROM data.index_quota')
    }
  })

  await suite.test('the same property connected again goes on by itself', async () => {
    await t.admin.query("UPDATE data.index_monitor SET reason='access' WHERE id=$1", [monitor])
    // Connecting again gives the source a new number and a new login, as sources.ts does.
    const { rows: login } = await t.admin.query<{ account: string }>(
      'DELETE FROM data.google_binding WHERE source=$1 RETURNING account',
      [source],
    )
    const { rows } = await t.admin.query<{ id: string }>(
      `UPDATE data.measurement_source SET id=gen_random_uuid(),fingerprint=repeat('b',64) WHERE id=$1
       RETURNING id`,
      [source],
    )
    source = rows[0]!.id
    await t.admin.query('INSERT INTO data.google_binding(source,account) VALUES($1,$2)', [
      source,
      login[0]?.account,
    ])
    assert.partialDeepStrictEqual((await own.state(source))?.watch, { pause: null, checked: 3 })
  })

  await suite.test('another property keeps the readings once a manager confirms it', async () => {
    await detach()
    source = await connectSearch(t, a, owner.subject, 'https://garten.example/')
    assert.partialDeepStrictEqual((await own.state(source))?.watch, { pause: 'property', checked: 3 })
    assert.equal(await indexMonitor.takeBatch(t.app, Date.now() + 9 * day), null)
    assert.equal(await own.command(source, 'resume'), 'ok')
    assert.partialDeepStrictEqual((await own.state(source))?.watch, { pause: null, checked: 3 })
  })

  await suite.test('without a connection everything is erased after a day', async () => {
    await detach()
    const left = async () => (await t.admin.query('SELECT FROM data.index_page')).rowCount
    await indexMonitor.takeList(worker.db, Date.now() + 23 * hour)
    assert.equal(await left(), 3)
    await indexMonitor.takeList(worker.db, Date.now() + 25 * hour)
    assert.equal(await left(), 0)
  })

  await suite.test('a check by a person needs the right and keeps what it learned', async () => {
    source = await connectSearch(t, a, owner.subject)
    await watchPages(t, a, source, ['/x'])
    const stamp = await site(
      t,
      owner,
      a,
      'start',
      async (tx, s) => (await google.inspectionAuthority(tx, s, source)).stamp,
    )
    assert.ok(stamp)
    const read = { state: 6, crawledAt: null, canonical: null }
    const act = (stamped: string) =>
      site(t, owner, a, 'start', async (tx, s) => [
        await indexMonitor.reserve(tx, s, source, stamped, 2),
        await indexMonitor.save(tx, s, source, stamped, [
          { path: '/x', ...read },
          { path: '/fremd', ...read },
        ]),
      ])
    assert.deepEqual(await act('0'.repeat(64)), ['gone', false])
    assert.deepEqual(await act(stamp), ['ok', true])
    const found = await own.pages(source)
    assert.deepEqual(
      found?.rows.map(({ path, status }) => [path, status]),
      [['/x', 'noindex']],
    )
    assert.equal((await own.state(source))?.watch?.quota.used, 2)
  })
})
