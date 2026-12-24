import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { Candidates, ConnectResult, SourceState, PeriodResult } from '@crawlfoundry/contracts/sources'
import { analyticsServices } from '../analytics-services.ts'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'

await test('external website analytics stay bound to the workspace during collection and refresh', async (suite) => {
  const { providers, configurations, state, sensitive, other } = analyticsServices()
  await using handles = new AsyncDisposableStack()
  const t = handles.use(await local({ worker: false, providers }))
  const owner = await featureClient(t, 'owner'),
    reader = await featureClient(t, 'reader')
  const db = new Client({ connectionString: t.urls.migrate })
  await db.connect()
  handles.defer(() => db.end())

  for (const { login, target, metric } of configurations) {
    await suite.test(login.provider, async () => {
      state.fault = undefined
      const before = state.requests
      await expectProblem(await reader.call('sources/sites', login), 403)
      await expectProblem(await owner.call('sources/sites', login, t.fixture.c), 404)
      assert.equal(state.requests, before)
      const choices = Candidates.parse(await ok(await owner.call('sources/sites', login)))
      assert.ok(choices.ok)
      assert.deepEqual(
        choices.items.map((site) => site.id),
        [target],
      )
      assert.doesNotMatch(JSON.stringify(choices), sensitive)
      const connect = async (id: string) =>
        ConnectResult.parse(
          await ok(
            await owner.call('sources/connect', { request: randomUUID(), input: { login, target: id } }),
          ),
        )
      assert.deepEqual(await connect(other), { ok: false, issue: 'mismatch' })
      const connection = await connect(target)
      assert.ok(connection.ok && connection.state.source)
      const { id, failure, snapshot } = connection.state.source
      assert.equal(failure, null)
      assert.doesNotMatch(JSON.stringify(connection), sensitive)
      assert.ok(snapshot?.kind === 'traffic')
      const { current, previous, live, groups } = snapshot
      assert.equal(snapshot.groupMetric, metric)
      assert.deepEqual(current.period, { from: '2026-04-01', to: '2026-04-30' })
      assert.deepEqual(previous?.period, { from: '2026-03-02', to: '2026-03-31' })
      assert.equal(current.days.length, 30)
      assert.equal(previous?.days.length, 30)
      assert.equal(current.values.views, 8)
      assert.equal(current.days.at(-1)?.views, 8)
      assert.equal(groups.country?.[0]?.name, 'DE')
      assert.equal(groups.page?.length, 1)
      assert.equal(groups.page?.[0]?.name, '/rosen')
      if (login.provider === 'cloudflare') {
        assert.deepEqual(current.values, {
          visits: 3,
          views: 8,
          visitors: null,
          duration: null,
          bounce: null,
        })
        assert.equal(current.days[0]?.visitors, null)
        assert.deepEqual(groups.page[0], { name: '/rosen', value: 3, before: 2, share: 37.5 })
        assert.equal(groups.referrer?.[0]?.name, 'foo.example')
        assert.equal(live?.last30, 3)
        assert.equal(live?.active, null)
        assert.equal(live?.topPage, '/rosen')
      } else {
        assert.equal(current.values.bounce, 25)
        assert.equal(current.values.duration, 75)
        assert.equal(current.values.visits, 4)
        assert.equal(live?.active, 2)
        assert.equal(live?.last30, null)
        assert.equal(groups.country?.[0]?.before, 1)
        if (login.provider === 'matomo') {
          assert.equal(current.values.visitors, null)
          assert.equal(previous?.values.visitors, 3)
          assert.equal(current.days[0]?.visits, null)
          assert.equal(groups.language, undefined)
          assert.equal(groups.entry?.[0]?.value, 1)
          assert.equal(live?.latest[0]?.source, 'example.org')
          assert.equal(live?.latest[0]?.views, 1)
          assert.equal(live?.latest[0]?.city, null)
          assert.equal(live?.today.views, null)
        } else {
          assert.equal(current.values.visitors, 3)
          assert.equal(current.days[0]?.visitors, 0)
          assert.equal(previous?.values.visitors, 2)
          assert.equal(groups.channel, undefined)
          assert.deepEqual(
            groups.referrer?.map((item) => item.name),
            ['Google'],
          )
        }
      }
      const history = (await owner.dashboard()).sites.find((s) => s.workspaceId === t.fixture.a)
        ?.indicators?.traffic?.history
      assert.ok(history?.canRefresh)
      for (const [span, count] of [
        [60, 60],
        [480, 480],
      ] as const) {
        const requests = state.requests
        const input = { feature: 'monitoring', key: history.key, span, refresh: true }
        const data = PeriodResult.parse(await ok(await owner.call('sources/period', input)))
        assert.equal(data.issue, null)
        assert.ok(data.series?.kind === 'traffic')
        assert.equal(data.series.current.days.length, count)
        assert.equal(data.series.previous?.days.length, count)
        assert.equal(data.series.current.days.at(-1)?.views, 8)
        assert.equal(data.series.current.values.visitors, login.provider === 'plausible' ? 3 : null)
        assert.equal(data.series.previous?.period.to, span === 480 ? '2025-01-05' : '2026-03-01')
        const { ai } = data.series
        assert.deepEqual([ai?.value, ai?.before, ai?.days.at(-1)], [5, 2, 5])
        // Totals first, then the visits from AI services in the same read.
        assert.equal(
          state.requests - requests,
          login.provider === 'plausible' ? 4 + 5 : login.provider === 'matomo' ? 2 + 3 : 3 + 2,
        )
        assert.doesNotMatch(JSON.stringify(data), sensitive)
      }
      const binding = { feature: 'monitoring', id }
      async function refresh() {
        await db.query('UPDATE data.measurement_source SET attempted_at=1 WHERE workspace_id=$1', [
          t.fixture.a,
        ])
        return SourceState.parse(
          await ok(await owner.call('sources/refresh', { ...binding, automatic: false })),
        ).source
      }
      for (const reason of ['mismatch', 'quota', 'access', 'invalid'] as const) {
        state.fault = reason
        const rejected = await refresh()
        assert.equal(rejected?.failure, reason)
        assert.deepEqual(rejected.snapshot, snapshot)
        assert.doesNotMatch(JSON.stringify(rejected), sensitive)
      }
      state.fault = undefined
      assert.equal((await refresh())?.failure, null)
      await ok(await owner.call('sources/disconnect', binding))
    })
  }
})
