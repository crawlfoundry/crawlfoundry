import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { ConnectResult, UpdateReceipt, SourceState } from '@crawlfoundry/contracts/sources'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { ok, featureClient } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'

await test('normal dashboard refresh is bound to the exact reading and live access', async (suite) => {
  const { providers, state, calls } = analyticsFixture()
  const transport = providers.trackingSend
  assert.ok(transport)
  let wait: (() => Promise<void>) | undefined
  providers.trackingSend = async (req) => {
    const result = await transport(req)
    if (wait) await wait()
    return result
  }
  await using handles = new AsyncDisposableStack()
  const site = handles.use(await local({ providers, worker: false }))
  const owner = await featureClient(site, 'owner'),
    reader = await featureClient(site, 'reader'),
    other = await featureClient(site, 'other'),
    editor = await featureClient(site, 'editor')
  const pg = new Client({ connectionString: site.urls.migrate })
  await pg.connect()
  handles.defer(() => pg.end())
  const { a, b } = site.fixture
  const connect = async (workspace: string) =>
    ConnectResult.parse(
      await ok(
        await owner.call(
          'sources/connect',
          { request: randomUUID(), input: { provider: 'tracking' } },
          workspace,
        ),
      ),
    )
  const linked = await connect(a)
  assert.ok(linked.ok && linked.state.source?.snapshot)
  const { id } = linked.state.source
  const second = await connect(b)
  assert.ok(second.ok && second.state.source?.snapshot)
  const path = 'sources/update'
  const request = async () => {
    const data = (await owner.dashboard()).sites.find((s) => s.workspaceId === a)?.indicators?.traffic
    assert.ok(data?.history?.canRefresh && data.fetchedAt)
    return { feature: 'monitoring', key: data.history.key, fetchedAt: data.fetchedAt }
  }
  const first = await request()
  const refresh = async (input: unknown) => UpdateReceipt.parse(await ok(await owner.call(path, input)))
  const age = async () => pg.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [id])
  await suite.test('no implicit refresh, cross-customer access or cooldown bypass', async () => {
    const before = calls.length
    for (const user of [reader, editor]) await expectProblem(await user.call(path, first), 403)
    await expectProblem(await other.call(path, first, a), 404)
    await expectProblem(await owner.call(path, first, b), 409)
    await expectProblem(await owner.call(path, { ...first, feature: 'googleSearch' }), 409)
    await expectProblem(await owner.call(path, { ...first, id }), 400)
    await expectProblem(await owner.call(path, { ...first, key: '0'.repeat(64) }), 409)
    await expectProblem(await owner.call(path, { ...first, fetchedAt: 1 }), 409)
    assert.deepEqual(await refresh(first), { ...first, state: 'deferred', workspaceId: a, issue: null })
    assert.equal(calls.length, before)
  })
  await suite.test(
    'failure keeps the previous measurement, success changes its timestamp and rejects replay',
    async () => {
      await age()
      state.down = true
      try {
        assert.deepEqual(await refresh(first), {
          ...first,
          state: 'failed',
          issue: 'unavailable',
          workspaceId: a,
        })
        assert.deepEqual(await request(), first)
      } finally {
        state.down = false
      }
      await age()
      const receipt = await refresh(first)
      assert.equal(receipt.state, 'updated')
      assert.ok(receipt.fetchedAt > first.fetchedAt)
      assert.deepEqual(receipt, {
        ...first,
        fetchedAt: receipt.fetchedAt,
        workspaceId: a,
        state: 'updated',
        issue: null,
      })
      await age()
      const before = calls.length
      await expectProblem(await owner.call(path, first), 409)
      assert.equal(calls.length, before)
    },
  )
  await suite.test(
    'module withdrawal followed by reactivation stops every subsequent provider call and publication',
    async () => {
      const latest = await request()
      const entered = Promise.withResolvers<void>(),
        pause = Promise.withResolvers<void>()
      wait = () => {
        entered.resolve()
        return pause.promise
      }
      const before = calls.length
      const job = owner.call(path, latest)
      try {
        await Promise.race([entered.promise, job.then(() => assert.fail('expected provider request'))])
        assert.equal((await refresh(latest)).state, 'deferred')
        for (const version of [0, 1]) {
          await ok(
            await owner.call('settings/modules', {
              level: 'organization',
              feature: 'monitoring',
              version,
              enabled: version === 1,
            }),
          )
        }
      } finally {
        wait = undefined
        pause.resolve()
      }
      await expectProblem(await job, 409)
      assert.equal(calls.length, before + 1)
      const status = SourceState.parse(await ok(await owner.call('sources/monitoring')))
      assert.equal(status.source?.fetchedAt, latest.fetchedAt)
      assert.equal(status.source?.failure, null)
    },
  )
})
