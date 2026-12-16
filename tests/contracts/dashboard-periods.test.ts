import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { ConnectResult, PeriodResult } from '@crawlfoundry/contracts/sources'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { ok, featureClient } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'

await test('saved dashboard periods stay bound to the measured website', async (suite) => {
  const { providers, state, calls } = analyticsFixture()
  const measured = Date.parse('2026-03-31T12:00:00Z')
  providers.now = () => measured
  await using handles = new AsyncDisposableStack()
  const site = handles.use(await local({ providers, worker: false }))
  const owner = await featureClient(site, 'owner'),
    other = await featureClient(site, 'other'),
    reader = await featureClient(site, 'reader'),
    editor = await featureClient(site, 'editor')
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  handles.defer(() => pg.end())
  const { a, b } = site.fixture
  const connect = async () =>
    ConnectResult.parse(
      await ok(
        await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
      ),
    )
  const linked = await connect()
  assert.ok(linked.ok && linked.state.source?.snapshot?.kind === 'traffic')
  const { id, snapshot, fetchedAt } = linked.state.source
  const path = 'sources/period'
  const history = async (client = owner) =>
    (await client.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators?.traffic?.history
  const info = await history()
  assert.ok(info?.canRefresh)
  assert.deepEqual(info.saved, [])
  assert.deepEqual(await history(reader), { ...info, canRefresh: false })
  const load = { feature: 'monitoring', key: info.key, span: 480, refresh: true }
  const read = { ...load, refresh: false }
  const result = async (input: unknown, client = owner) =>
    PeriodResult.parse(await ok(await client.call(path, input)))
  await suite.test(
    'no network access through reads, invalid keys, other sites or viewer sessions',
    async () => {
      const before = calls.length
      assert.equal((await result(read, reader)).series, null)
      for (const client of [reader, editor]) await expectProblem(await client.call(path, load), 403)
      await expectProblem(await owner.call(path, { ...load, span: 96 }), 400)
      await expectProblem(await owner.call(path, { ...load, key: '0'.repeat(64) }), 409)
      await expectProblem(await owner.call(path, load, b), 409)
      await expectProblem(await other.call(path, read, a), 404)
      await expectProblem(await owner.call(path, { ...read, feature: 'googleSearch' }), 409)
      assert.equal(calls.length, before)
    },
  )
  await suite.test(
    'calendar ranges use unique totals once and short daily chunks, then only saved data',
    async () => {
      const before = calls.length
      const response = await result(load)
      assert.equal(response.issue, null)
      assert.ok(response.series?.kind === 'traffic' && response.series.previous)
      assert.equal(response.series.measuredThrough, measured)
      const { current, previous } = response.series
      assert.equal(current.period.to, snapshot.current.period.to)
      assert.equal(current.days.length, previous.days.length)
      assert.ok(current.days.length >= 484 && current.days.length <= 490)
      assert.equal(Date.parse(current.period.from) - Date.parse(previous.period.to), 86400000)
      assert.equal(current.values.visitors, 1)
      assert.equal(current.values.visits, 2)
      assert.equal(response.series.breakdown?.groups.page?.[0]?.before, 1)
      assert.equal(response.series.breakdown?.byPage?.[0]?.path, '/see')
      // Two unique totals plus one exact-path read for the fixture's single page.
      assert.equal(calls.slice(before).filter((path) => path.endsWith('/stats')).length, 3)
      assert.equal(calls.slice(before).filter((path) => path.endsWith('/pageviews')).length, 6)
      const after = calls.length
      assert.deepEqual((await history(reader))?.saved, [{ span: 480, at: response.fetchedAt }])
      assert.deepEqual(await result(read, reader), response)
      assert.deepEqual(await result(load), response)
      assert.doesNotMatch(JSON.stringify(response), /private|tracking|garden|garten|example/)
      assert.equal(calls.length, after)
    },
  )
  await suite.test(
    'a legacy 30-day cache stays hidden and allows a full month after the ordinary cooldown',
    async () => {
      const month = { ...load, span: 30 }
      const current = {
        ...snapshot.current,
        period: { from: '2026-03-02', to: '2026-03-31' },
        days: snapshot.current.days.slice(1),
      }
      await pg.query(
        `INSERT INTO data.dashboard_period
          (source,span,selection,binding,attempted_at,fetched_at,series)
          VALUES ($1,30,'{}',$2,1,$3,$4)`,
        [id, info.key, fetchedAt, { kind: 'traffic', current, previous: null }],
      )
      const before = calls.length
      const hidden = await result({ ...month, refresh: false }, reader)
      assert.equal(hidden.series, null)
      assert.equal(hidden.fetchedAt, null)
      assert.equal(hidden.issue, null)
      await pg.query(
        'UPDATE data.dashboard_period SET attempted_at=floor(extract(epoch FROM clock_timestamp())*1000) WHERE source=$1 AND span=30',
        [id],
      )
      assert.deepEqual(await result(month), { ...hidden, issue: 'quota' })
      assert.equal(calls.length, before)
      await pg.query('UPDATE data.dashboard_period SET attempted_at=1 WHERE source=$1 AND span=30', [id])
      const refreshed = await result(month)
      assert.ok(calls.length > before)
      assert.deepEqual(refreshed.series?.current.period, { from: '2026-03-01', to: '2026-03-31' })
      assert.deepEqual(await result({ ...month, refresh: false }, reader), refreshed)
    },
  )
  await suite.test(
    'unavailable providers preserve saved measurements and throttle repeated attempts',
    async () => {
      await pg.query('UPDATE data.dashboard_period SET fetched_at=1,attempted_at=1 WHERE source=$1', [
        id,
      ])
      state.down = true
      try {
        const stale = await result(load)
        assert.equal(stale.issue, 'unavailable')
        assert.ok(stale.series)
        const before = calls.length
        assert.deepEqual(await result(read, reader), stale)
        assert.equal((await result(load)).issue, 'quota')
        assert.equal(calls.length, before)
      } finally {
        state.down = false
      }
    },
  )
  await suite.test('a fresher source on the same day makes its earlier periods stale', async () => {
    const query = { ...load, span: 180 }
    const previous = await result(query)
    assert.ok(previous.series && !previous.stale)
    await pg.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [id])
    await ok(await owner.call('sources/refresh', { feature: load.feature, id, automatic: false }))
    const current = await result({ ...query, refresh: false })
    assert.equal(current.stale, true)
    assert.deepEqual(current.series, previous.series)
    await pg.query('UPDATE data.dashboard_period SET attempted_at=1 WHERE source=$1', [id])
    const refreshed = await result(query)
    assert.ok(refreshed.series && !refreshed.stale)
    assert.notEqual(refreshed.fetchedAt, previous.fetchedAt)
  })
  await suite.test('one fetch at a time and late responses cannot reach a new connection', async () => {
    const ready = Promise.withResolvers<void>(),
      finish = Promise.withResolvers<void>()
    state.hold = () => {
      ready.resolve()
      return finish.promise
    }
    let before: number
    const pending = owner.call(path, { ...load, span: 60 })
    try {
      await Promise.race([ready.promise, pending.then(() => assert.fail('provider call never started'))])
      assert.equal((await result({ ...load, span: 60 })).issue, 'quota')
      assert.equal((await result({ ...load, span: 365 })).issue, 'quota')
      before = calls.length
      await pg.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [id])
      await ok(await owner.call('sources/refresh', { feature: load.feature, id, automatic: false }))
      assert.equal(calls.length, before)
      await ok(await owner.call('sources/disconnect', { feature: 'monitoring', id }))
    } finally {
      delete state.hold
      finish.resolve()
    }
    await expectProblem(await pending, 409)
    assert.equal(calls.length, before)
    assert.equal(
      (await pg.query('SELECT source FROM data.dashboard_period WHERE source=$1', [id])).rowCount,
      0,
    )
    assert.ok((await connect()).ok)
    const newHistory = await history()
    assert.ok(newHistory && newHistory.key !== load.key)
    assert.deepEqual(newHistory.saved, [])
    await expectProblem(await owner.call(path, read), 409)
  })
})
