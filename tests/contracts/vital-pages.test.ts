import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { ConnectResult, SourceState, VitalPageResult } from '@crawlfoundry/contracts/sources'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { ok, featureClient } from '../features.ts'
import { analyticsFixture } from '../tracking.ts'

await test('page measurements cannot change their site, snapshot, time range or path and expire on refresh', async () => {
  const { providers, remote } = analyticsFixture()
  const send = providers.externalSend!
  const queries: URL[] = []
  const gate: { hold?: () => Promise<void> } = {}
  providers.externalSend = async (request) => {
    const url = new URL(request.url)
    if (url.searchParams.has('path')) {
      queries.push(url)
      if (gate.hold) await gate.hold()
    }
    return send(request)
  }
  await using handles = new AsyncDisposableStack()
  const site = handles.use(await local({ providers, worker: false }))
  const admin = new Client({ connectionString: site.urls.migrate })
  await admin.connect()
  handles.defer(() => admin.end())
  const owner = await featureClient(site, 'owner')
  const result = ConnectResult.parse(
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
  assert.ok(result.ok && result.state.source?.fetchedAt)
  const { id, fetchedAt, snapshot } = result.state.source
  assert.ok(snapshot?.kind === 'traffic' && snapshot.measuredThrough)
  const query = { id, fetchedAt, page: '/see' }
  const route = 'sources/vitals'
  for (const name of ['editor', 'reader'])
    await expectProblem(await (await featureClient(site, name)).call(route, query), 403)
  await expectProblem(await (await featureClient(site, 'other')).call(route, query), 404)
  await expectProblem(await owner.call(route, query, site.fixture.b), 409)
  for (const page of ['/account', '/other?token=redacted', '/see#tab'])
    await expectProblem(await owner.call(route, { ...query, page }), 400)
  // A comma is a valid path character, so /see,/other is one unknown page, not a list.
  for (const change of [
    { page: '/unseen' },
    { page: '/see,/other' },
    { fetchedAt: fetchedAt - 1 },
    { id: randomUUID() },
  ])
    await expectProblem(await owner.call(route, { ...query, ...change }), 409)
  assert.equal(queries.length, 0)
  const data = await ok(await owner.call(route, query))
  const value = VitalPageResult.parse(data)
  assert.ok(value.ok && value.vitals?.details)
  assert.equal(value.vitals.details.inp.count, 7)
  assert.doesNotMatch(JSON.stringify(data), /hidden-key|sealed|lease|private/)
  assert.equal(queries.length, 11)
  for (const u of queries) {
    assert.equal(u.searchParams.get('path'), 'eq./see')
    // Whole days: the read ends with the last day of the report, yesterday.
    assert.equal(
      u.searchParams.get('endAt'),
      String(Date.parse(snapshot.current.period.to) + 86400000 - 1),
    )
  }
  assert.deepEqual(await ok(await owner.call(route, query)), data)
  assert.equal(queries.length, 11)
  await admin.query('UPDATE data.measurement_source SET attempted_at=1 WHERE id=$1', [id])
  const refreshed = SourceState.parse(
    await ok(await owner.call('sources/refresh', { id, feature: 'monitoring', automatic: false })),
  ).source
  assert.ok(refreshed?.fetchedAt && refreshed.fetchedAt !== fetchedAt)
  assert.equal((await admin.query('SELECT FROM data.vital_page')).rowCount, 0)
  await expectProblem(await owner.call(route, query), 409)
  const entered = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>()
  gate.hold = () => {
    entered.resolve()
    return finish.promise
  }
  const current = { ...query, fetchedAt: refreshed.fetchedAt }
  const attempt = owner.call(route, current)
  try {
    await Promise.race([
      entered.promise,
      attempt.then(() => {
        throw new Error('Expected page measurement')
      }),
    ])
    assert.deepEqual(await ok(await owner.call(route, current)), { ok: false, issue: 'quota' })
    await ok(await owner.call('sources/disconnect', { id, feature: 'monitoring' }))
  } finally {
    finish.resolve()
  }
  await expectProblem(await attempt, 409)
  assert.equal((await admin.query('SELECT FROM data.vital_page')).rowCount, 0)
})
