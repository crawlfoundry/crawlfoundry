import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import { ConnectResult, DailyState, PeriodResult, SourceState } from '@crawlfoundry/contracts/sources'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { daily, openDatabase } from '@crawlfoundry/database'
import { policy } from '@crawlfoundry/core'
import { local, type Local } from '../../tools/local.ts'
import { ok, featureClient } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'
import { googleFixture } from '../google.ts'
import { expectProblem } from '../client.ts'
import { ProviderResponse } from '../../packages/core/src/providers/provider-http.ts'

async function scheduled(handles: AsyncDisposableStack, site: Local) {
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  handles.defer(() => pg.end())
  const worker = await openDatabase({ url: site.urls.worker, role: 'worker', epoch: site.epoch, policy })
  const controller = new AbortController()
  handles.defer(async () => {
    controller.abort()
    await worker.close()
  })
  const due = async (id: string) => {
    await pg.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [id])
    await pg.query('UPDATE data.daily_report SET next_at=1 WHERE source=$1', [id])
    await Promise.all([daily.dispatch(worker), daily.dispatch(worker)])
  }
  const consume = () => daily.consume(worker, controller.signal)
  return { pg, worker, due, consume }
}

async function until(predicate: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (await predicate()) return
    await delay(150)
  }
  assert.fail('Daily report did not reach the expected state')
}

const path = 'sources/schedule'
const day = 86400000
await test('daily tracking requires explicit consent and is deliverable without an open session', async (suite) => {
  const { providers, state, calls } = analyticsFixture()
  await using handles = new AsyncDisposableStack()
  const site = handles.use(await local({ providers, worker: false }))
  const { pg, due, consume, worker } = await scheduled(handles, site)
  let owner = await featureClient(site, 'owner')
  const linked = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', { request: randomUUID(), input: { provider: 'tracking' } }),
    ),
  )
  assert.ok(linked.ok && linked.state.source?.fetchedAt)
  const { id, fetchedAt } = linked.state.source
  const read = { id, feature: 'monitoring', action: 'status' }
  const apply = (version: string | null, action = 'enable') => ({ ...read, action, version })
  const schedule = async (body: unknown = read) =>
    DailyState.parse(await ok(await owner.call(path, body)))
  const period = async () =>
    (
      await pg.query<{ key: string; fetched: string | null; failure: string | null }>(
        `SELECT p.binding AS key,p.fetched_at AS fetched,p.failure FROM data.dashboard_period p
         WHERE p.source=$1 AND p.span=30 AND p.selection='{}'::jsonb AND p.lease IS NULL`,
        [id],
      )
    ).rows[0]
  const off = await schedule()
  assert.equal(off.mode, 'off')
  assert.equal(off.version, null)
  const afterConnect = calls.length
  await suite.test(
    'no implicit consent, missing role, other site, malformed body or stale revision',
    async () => {
      for (const role of ['reader', 'editor']) {
        const user = await featureClient(site, role)
        await expectProblem(await user.call(path, read), 403)
        await expectProblem(await user.call(path, apply(null)), 403)
      }
      await expectProblem(await owner.call(path, apply(null), site.fixture.b), 409)
      await expectProblem(await owner.call(path, { ...apply(null), actor: 'other' }), 400)
      await expectProblem(
        await owner.call(path, apply(null), site.fixture.a, { 'X-Crawl-Access': 'stale' }),
        403,
      )
      await expectProblem(await owner.call(path, apply(randomUUID())), 409)
      assert.equal(calls.length, afterConnect)
    },
  )
  const on = await schedule(apply(null))
  assert.equal(on.mode, 'on')
  assert.ok(on.version && on.nextAt && on.nextAt > Date.now())
  assert.equal(on.nextAt % day, 1800000)
  await expectProblem(await owner.call(path, apply(null)), 409)
  await daily.dispatch(worker)
  assert.equal((await pg.query("SELECT FROM pgboss.job WHERE name='daily-report-v1'")).rowCount, 0)
  const toggle = async (feature: string, version: number, enabled: boolean) =>
    ok(await owner.call('settings/modules', { level: 'organization', feature, version, enabled }))
  await suite.test(
    'a different module stays independent, actual withdrawal permanently blocks the old grant',
    async () => {
      await toggle('backlinks', 0, false)
      assert.deepEqual(await schedule(), on)
      await toggle('monitoring', 1, false)
      await expectProblem(await owner.call(path, read), 403)
      await toggle('monitoring', 2, true)
      const blocked = await schedule()
      assert.equal(blocked.mode, 'blocked')
      assert.equal(blocked.nextAt, null)
      await expectProblem(await owner.call(path, apply(on.version)), 409)
      assert.equal((await schedule(apply(blocked.version))).mode, 'on')
      assert.equal(calls.length, afterConnect)
    },
  )
  await suite.test(
    'a queued report can be withdrawn before delivery and an old request cannot resume it',
    async () => {
      await due(id)
      const queue = await pg.query<{ id: string; data: unknown }>(
        "SELECT id,data FROM pgboss.job WHERE name='daily-report-v1'",
      )
      assert.equal(queue.rowCount, 1)
      const job = queue.rows[0]
      assert.ok(job)
      assert.deepEqual(job.data, { v: 1, id: job.id })
      const enabled = await schedule()
      const paused = await schedule(apply(enabled.version, 'pause'))
      assert.equal(paused.mode, 'off')
      await expectProblem(await owner.call(path, apply(null)), 409)
      await consume()
      await until(
        async () =>
          !!(await pg.query("SELECT FROM pgboss.job WHERE id=$1 AND state='completed'", [job.id]))
            .rowCount,
      )
      assert.equal(calls.length, afterConnect)
      assert.equal((await schedule(apply(paused.version))).mode, 'on')
    },
  )
  await suite.test(
    'closed browsers, multiple overdue days and competing dispatchers produce one report',
    async () => {
      await pg.query('DELETE FROM auth.session')
      await due(id)
      await until(
        async () =>
          !!(
            await pg.query('SELECT FROM data.daily_report WHERE source=$1 AND finished_at IS NOT NULL', [
              id,
            ])
          ).rowCount,
      )
      assert.equal((await pg.query('SELECT FROM auth.session')).rowCount, 0)
      owner = await featureClient(site, 'owner')
      const saved = await schedule()
      assert.ok(saved.finishedAt && saved.scheduledAt && saved.nextAt && saved.startedAt)
      assert.equal(saved.failure, null)
      assert.equal(saved.interrupted, false)
      assert.equal(saved.nextAt - saved.scheduledAt, day)
      assert.equal(saved.scheduledAt % day, 1800000)
      assert.ok(saved.scheduledAt <= saved.startedAt && saved.nextAt > saved.finishedAt)
      const status = SourceState.parse(await ok(await owner.call('sources/monitoring')))
      assert.ok(status.source?.fetchedAt && status.source.fetchedAt > fetchedAt)
      assert.equal(status.source.fetchedAt, saved.finishedAt)
      // The last 30 days follow the report, so members who may not load a period see them too.
      await until(async () => !!(await period())?.fetched)
      assert.equal(calls.slice(afterConnect).filter((s) => s === 'auth/login').length, 2)
      const { key } = (await period())!
      const reader = await featureClient(site, 'reader')
      const request = { feature: 'monitoring', key, span: 30, refresh: false }
      const seen = PeriodResult.parse(await ok(await reader.call('sources/period', request)))
      assert.ok(seen.series?.kind === 'traffic' && 'ai' in seen.series)
      assert.deepEqual([seen.issue, seen.stale], [null, false])
      await daily.dispatch(worker)
      assert.deepEqual(await schedule(), saved)
    },
  )
  const earlier = () =>
    pg.query(
      'UPDATE data.daily_report SET scheduled_at=scheduled_at-$1, started_at=started_at-$1, finished_at=finished_at-$1',
      [day],
    )
  await suite.test('a failed period keeps the report and the days stored before', async () => {
    await earlier()
    // The report holds the lease of the daily fetch, the period comes after it.
    state.hold = async () => {
      const { rowCount } = await pg.query(
        'SELECT FROM data.daily_report WHERE source=$1 AND lease IS NULL',
        [id],
      )
      if (rowCount) throw new ProviderResponse(503)
    }
    try {
      await due(id)
      await until(async () => !!(await period())?.failure)
    } finally {
      delete state.hold
    }
    assert.ok((await period())?.fetched)
    const saved = await schedule()
    assert.ok(saved.finishedAt && saved.finishedAt > Date.now() - 60_000)
    assert.equal(saved.failure, null)
    const current = SourceState.parse(await ok(await owner.call('sources/monitoring')))
    assert.equal(current.source?.failure, null)
    assert.equal(current.source?.fetchedAt, saved.finishedAt)
  })
  await suite.test(
    'pausing a claimed report stops its remaining calls and preserves its last good measurements',
    async () => {
      const before = SourceState.parse(await ok(await owner.call('sources/monitoring')))
      const enabled = await schedule()
      await earlier()
      const gate = Promise.withResolvers<void>()
      let entered = false
      state.hold = () => {
        entered = true
        return gate.promise
      }
      try {
        await due(id)
        await until(() => Promise.resolve(entered))
        assert.equal((await schedule(apply(enabled.version, 'pause'))).mode, 'off')
      } finally {
        delete state.hold
        gate.resolve()
      }
      await delay(180)
      const current = SourceState.parse(await ok(await owner.call('sources/monitoring')))
      assert.equal(current.source?.fetchedAt, before.source?.fetchedAt)
      assert.equal(current.source?.failure, null)
      assert.equal(current.source?.loading, false)
    },
  )
  await suite.test(
    'an interrupted lease never looks like a success and will not replay its slot',
    async () => {
      const active = await schedule(apply((await schedule()).version))
      assert.ok(active.nextAt)
      const token = randomUUID()
      await pg.query('UPDATE data.measurement_source SET lease=$1,attempted_at=$2 WHERE id=$3', [
        token,
        Date.now() - 120000,
        id,
      ])
      await pg.query(
        'UPDATE data.daily_report d SET lease=s.lease,started_at=s.attempted_at,scheduled_at=next_at-86400000 FROM data.measurement_source s WHERE s.id=d.source',
      )
      const before = calls.length
      const state = await schedule()
      assert.equal(state.interrupted, true)
      assert.equal(state.finishedAt, null)
      assert.equal(state.nextAt, active.nextAt)
      await daily.dispatch(worker)
      assert.equal(
        (await pg.query('SELECT FROM data.daily_report WHERE delivery IS NOT NULL')).rowCount,
        0,
      )
      assert.equal(calls.length, before)
    },
  )
  await ok(await owner.call('sources/disconnect', { feature: 'monitoring', id }))
  assert.equal((await pg.query('SELECT FROM data.daily_report')).rowCount, 0)
})

await test('the daily Search Console job uses the selected account and property only', async () => {
  const { providers, calls, property } = googleFixture()
  await using handles = new AsyncDisposableStack()
  const site = handles.use(await local({ providers, worker: false }))
  const { pg, due, consume } = await scheduled(handles, site)
  const owner = await featureClient(site, 'owner')
  const login = async () => {
    const auth = OAuthStart.parse(
      await ok(await owner.call('google/begin', { provider: 'gsc', label: 'Garten', shared: false })),
    )
    const state = new URL(auth.url).searchParams.get('state')
    assert.ok(state)
    const reply = await owner.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
    const account = new URLSearchParams(reply.headers.get('location')?.split('?')[1]).get('google')
    assert.ok(account)
    return { provider: 'gsc', account }
  }
  const connect = async (replace?: string) =>
    ConnectResult.parse(
      await ok(
        await owner.call('sources/connect', {
          request: randomUUID(),
          input: { login: await login(), target: property, ...(replace ? { replace } : {}) },
        }),
      ),
    )
  const first = await connect()
  assert.ok(first.ok && first.state.source?.fetchedAt)
  const { id } = first.state.source
  const current = { feature: 'googleSearch', id, action: 'status' }
  const enabled = DailyState.parse(
    await ok(await owner.call(path, { ...current, action: 'enable', version: null })),
  )
  assert.ok(enabled.nextAt)
  assert.equal(enabled.nextAt % day, 33600000)
  const before = calls.length
  await consume()
  await due(id)
  await until(
    async () =>
      !!(await pg.query('SELECT FROM data.daily_report WHERE finished_at IS NOT NULL')).rowCount,
  )
  const saved = DailyState.parse(await ok(await owner.call(path, current)))
  assert.ok(saved.finishedAt && saved.finishedAt > first.state.source.fetchedAt)
  assert.equal(saved.failure, null)
  assert.equal(calls.slice(before).filter((s) => s === '/token').length, 1)
  const second = await connect(id)
  assert.ok(second.ok && second.state.source)
  assert.equal((await pg.query('SELECT FROM data.daily_report')).rowCount, 0)
  assert.equal(
    DailyState.parse(await ok(await owner.call(path, { ...current, id: second.state.source.id }))).mode,
    'off',
  )
  await expectProblem(
    await owner.call(path, { ...current, action: 'enable', version: enabled.version }),
    409,
  )
})
