import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ConnectResult, RecordedVitals } from '@crawlfoundry/contracts/sources'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'

await test('saved URL vitals only read the current authorized snapshot without provider requests', async () => {
  const { providers, remote, calls } = analyticsFixture()
  await using site = await local({ providers, worker: false })
  const owner = await featureClient(site, 'owner')
  const connected = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: {
          login: { provider: 'umami', auth: { kind: 'cloud', token: 'hidden-key' } },
          target: remote,
        },
      }),
    ),
  )
  assert.ok(connected.ok && connected.state.source?.fetchedAt)
  const { id, fetchedAt } = connected.state.source
  const query = { id, fetchedAt }
  const route = 'sources/saved-vitals'
  const reader = await featureClient(site, 'reader')
  const before = calls.length
  assert.deepEqual(RecordedVitals.parse(await ok(await reader.call(route, query))).pages, [])
  assert.equal(calls.length, before)

  await ok(await owner.call('sources/vitals', { ...query, page: '/see' }))
  const after = calls.length
  assert.ok(after > before)
  const data = await ok(await reader.call(route, query))
  const result = RecordedVitals.parse(data)
  assert.equal(result.workspaceId, site.fixture.a)
  assert.equal(result.id, id)
  assert.equal(result.fetchedAt, fetchedAt)
  assert.deepEqual(
    result.pages.map(({ path }) => path),
    ['/see'],
  )
  assert.deepEqual(result.pages[0]?.readings.inp, { p75: 115, count: 7 })
  assert.doesNotMatch(JSON.stringify(data), /hidden-key|sealed|lease|daily|devices|private/)
  await expectProblem(await (await featureClient(site, 'other')).call(route, query), 404)
  await expectProblem(await owner.call(route, query, site.fixture.b), 409)
  await expectProblem(await reader.call(route, { ...query, page: '/see' }), 400)
  await expectProblem(await reader.call(route, { id, fetchedAt: fetchedAt - 1 }), 409)
  await expectProblem(await reader.call(route, { id: randomUUID(), fetchedAt }), 409)
  assert.equal(calls.length, after)
  await ok(await owner.call('sources/disconnect', { id, feature: 'monitoring' }))
  await expectProblem(await reader.call(route, query), 409)
  await ok(
    await owner.call('settings/modules', {
      level: 'organization',
      feature: 'monitoring',
      version: 0,
      enabled: false,
    }),
  )
  await expectProblem(await owner.call(route, query), 403)
})
