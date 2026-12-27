import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { OAuthStart } from '@crawlfoundry/contracts/google'
import { SearchRowPage } from '@crawlfoundry/contracts/analytics'
import { ConnectResult, PeriodResult } from '@crawlfoundry/contracts/sources'
import { ActionList, SearchWorkPackage, WorkTeam } from '@crawlfoundry/contracts/evidence'
import { local } from '../../tools/local.ts'
import { googleFixture } from '../google.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem, readHeaders } from '../client.ts'

await test('search work freezes one exact property row and separates approval, implementation and later evidence', async () => {
  const { providers, property, url, calls } = googleFixture()
  await using handles = new AsyncDisposableStack()
  const t = handles.use(await local({ providers, worker: false }))
  const pg = new Client({ connectionString: t.urls.migrate })
  await pg.connect()
  handles.defer(() => pg.end())
  const owner = await featureClient(t, 'owner')
  const editor = await featureClient(t, 'editor')
  const reader = await featureClient(t, 'reader')
  const { a, b } = t.fixture
  const auth = OAuthStart.parse(
    await ok(await owner.call('google/begin', { provider: 'gsc', label: 'Search', shared: false })),
  )
  const state = new URL(auth.url).searchParams.get('state')
  assert.ok(state)
  const next = await owner.callback(new URLSearchParams({ state, code: 'fixture-gsc' }))
  const account = new URLSearchParams(next.headers.get('location')?.split('?')[1]).get('google')
  assert.ok(account)
  const result = ConnectResult.parse(
    await ok(
      await owner.call('sources/connect', {
        request: randomUUID(),
        input: { login: { provider: 'gsc', account }, target: property },
      }),
    ),
  )
  assert.ok(
    result.ok && result.state.source?.snapshot?.kind === 'search' && result.state.source.fetchedAt,
  )
  const { snapshot, fetchedAt, id, createdAt } = result.state.source
  const history = async () =>
    (await owner.dashboard()).sites.find((site) => site.workspaceId === a)?.indicators?.search?.history
  const key = (await history())?.key
  assert.ok(key)
  const selection = { group: 'page', index: 0, snapshotAt: fetchedAt }
  const choice = { key, span: 30, period: snapshot.current.period, selection }
  const list = 'work-packages'
  const create = list + '/search'
  const count = calls.length
  await expectProblem(await owner.call(create, choice), 409)
  await expectProblem(await reader.call(create, choice), 403)
  await expectProblem(await owner.call(create, choice, b), 404)
  await expectProblem(await owner.call(create, { ...choice, clicks: 20 }), 400)
  await expectProblem(
    await owner.call(create, { ...choice, selection: { ...selection, group: 'query' } }),
    400,
  )
  const update = (json: unknown, at = fetchedAt) =>
    pg.query('UPDATE data.measurement_source SET snapshot=$1, fetched_at=$2 WHERE id=$3', [json, at, id])
  const loss = structuredClone(snapshot)
  const page = loss.groups.page?.[0]
  assert.ok(page?.previous)
  page.previous.clicks = 27
  const rows = async (dimension: 'page' | 'queryPage', focus: 'decline' | 'overlap') =>
    SearchRowPage.parse(await ok(await owner.call('google/search-rows', { dimension, focus })))
  const taskState = async () => {
    const result = await pg.query<{ revision: number; packages: number; proofs: number }>(
      `SELECT revision,
         (SELECT count(*)::int FROM data.work_package WHERE workspace_id=$1) AS packages,
         (SELECT count(*)::int FROM data.search_evidence WHERE workspace_id=$1) AS proofs
       FROM app.workspace WHERE id=$1`,
      [a],
    )
    assert.ok(result.rows[0])
    return result.rows[0]
  }
  const firstUrl = { ...page, name: 'rosen pflegen', page: url }
  const secondUrl = { ...firstUrl, page: url + '/' }
  await update({ ...loss, queryPages: [firstUrl, secondUrl] })
  const falling = await rows('page', 'decline')
  assert.equal(falling.source, 'snapshot')
  assert.equal(falling.items[0]?.page, url)
  assert.equal(falling.items[0]?.previous?.clicks, 27)
  assert.equal((await rows('queryPage', 'overlap')).total, 2)
  // Keep the underlying observations, but incomparable dates and duplicate
  // query/page pairs cannot supply a loss or a second confirmed page.
  await update({
    ...loss,
    current: { ...loss.current, availableTo: loss.current.period.from },
    queryPages: [firstUrl, secondUrl, secondUrl],
  })
  const clipped = await rows('page', 'decline')
  assert.equal(clipped.hasComparison, false)
  assert.equal(clipped.total, 0)
  assert.equal((await rows('queryPage', 'overlap')).total, 0)
  assert.equal(calls.length, count)
  const before = await taskState()
  await expectProblem(await owner.call(create, choice), 409)
  await update({ ...loss, limited: ['previous'] })
  await expectProblem(await owner.call(create, choice), 409)
  assert.deepEqual(await taskState(), before)
  const stale = Date.now() - 2 * 86400000
  await pg.query('UPDATE data.measurement_source SET created_at=1 WHERE id=$1', [id])
  await update(loss, stale)
  await expectProblem(
    await owner.call(create, { ...choice, selection: { ...selection, snapshotAt: stale } }),
    409,
  )
  await pg.query('UPDATE data.measurement_source SET created_at=$1 WHERE id=$2', [createdAt, id])
  for (const invalid of [
    { ...loss, previous: null },
    { ...loss, limited: ['page'] },
    { ...loss, groups: { page: [{ ...page, name: 'https://other.example/rosen' }] } },
    { ...loss, groups: { page: [{ ...page, previous: null }] } },
    { ...loss, groups: { page: [page, page] } },
  ]) {
    await update(invalid)
    await expectProblem(await owner.call(create, choice), 409)
  }
  Object.assign(page, { internalTrace: 'private-current' })
  Object.assign(page.previous, { internalTrace: 'private-previous' })
  await update(loss)
  for (const changed of [
    { span: 7 },
    { key: '1'.repeat(64) },
    { selection: { ...selection, snapshotAt: 1 } },
    { selection: { ...selection, index: 1 } },
  ])
    await expectProblem(await owner.call(create, { ...choice, ...changed }), 409)
  const created = await Promise.all(
    [owner, editor].map(async (user) =>
      SearchWorkPackage.parse(await ok(await user.call(create, choice))),
    ),
  )
  const task = created[0]
  assert.ok(task && task.before.state === 'retained')
  assert.equal(created[1]?.packageId, task.packageId)
  assert.equal(task.before.snapshot.url, url)
  assert.equal(task.before.snapshot.previous?.values.clicks, 27)
  assert.equal(task.before.snapshot.query, null)
  assert.doesNotMatch(JSON.stringify(task), /internalTrace|private-/)
  await update(snapshot)
  assert.equal(calls.length, count)
  const path = list + '/' + task.packageId
  await expectProblem(await owner.call(path, undefined, b), 404)
  const auditReader = (endpoint: string) =>
    fetch(t.origin + '/api/v1/workspaces/' + a + '/' + endpoint, {
      headers: readHeaders(t.fixture.apiKey),
    })
  await expectProblem(await auditReader(path), 404)
  await expectProblem(await auditReader('work-team'), 403)
  assert.deepEqual(ActionList.parse(await ok(await auditReader(list))).packages, [])
  await pg.query("UPDATE data.measurement_source SET failure='access' WHERE id=$1", [id])
  await expectProblem(await reader.call(path), 404)
  await expectProblem(await owner.call(create, choice), 404)
  await pg.query('UPDATE data.measurement_source SET failure=NULL WHERE id=$1', [id])
  const team = WorkTeam.parse(await ok(await owner.call('work-team')))
  const member = team.members.find((m) => m.name === t.fixture.editor.name)?.id
  assert.ok(member)
  assert.deepEqual(WorkTeam.parse(await ok(await editor.call('work-team'))).members, [])
  const assign = { action: 'assign', member, revision: task.revision }
  const decision = path + '/decision'
  await expectProblem(await editor.call(decision, assign), 403)
  await expectProblem(await owner.call(decision, { ...assign, member: randomUUID() }), 404)
  const assigned = SearchWorkPackage.parse(await ok(await owner.call(decision, assign)))
  assert.equal(assigned.assignment.name, t.fixture.editor.name)
  const approve = { action: 'approve', revision: assigned.revision }
  await expectProblem(await editor.call(decision, approve), 403)
  await expectProblem(
    await editor.call(decision, { decision: 'applied', revision: assigned.revision }),
    409,
  )
  const approved = SearchWorkPackage.parse(await ok(await owner.call(decision, approve)))
  assert.equal(approved.assignment.approvedBy, t.fixture.owner.name)
  await expectProblem(
    await owner.call(decision, { decision: 'applied', revision: approved.revision }),
    403,
  )
  await expectProblem(await editor.call(decision, { decision: 'applied' }), 409)
  const applied = SearchWorkPackage.parse(
    await ok(await editor.call(decision, { decision: 'applied', revision: approved.revision })),
  )
  assert.equal(applied.state, 'waiting')
  const read = async () => SearchWorkPackage.parse(await ok(await reader.call(path)))
  assert.deepEqual((await read()).before, task.before)
  const measure = { action: 'measure', revision: applied.revision }
  await expectProblem(await owner.call(decision, measure), 409)
  assert.equal((await read()).after, null)

  // A separately stored seven-day comparison and its exact query/URL pair.
  const stored = PeriodResult.parse(
    await ok(
      await owner.call('sources/period', { feature: 'googleSearch', key, span: 7, refresh: true }),
    ),
  )
  assert.ok(stored.fetchedAt && stored.series?.kind === 'search')
  const pair = stored.series.breakdown?.queryPages?.[0]
  assert.ok(pair?.previous)
  pair.previous.position = 2
  await pg.query('UPDATE data.dashboard_period SET series=$1 WHERE source=$2 AND span=7', [
    stored.series,
    id,
  ])
  const saved = { span: 7, at: stored.fetchedAt }
  const query = {
    key,
    span: 7,
    period: stored.series.current.period,
    selection: { ...selection, group: 'queryPage', saved },
  }
  await expectProblem(
    await owner.call(create, {
      ...query,
      selection: { ...query.selection, saved: { ...saved, at: 1 } },
    }),
    409,
  )
  const beforePair = await taskState()
  const clippedSeries = structuredClone(stored.series)
  clippedSeries.current.availableTo = clippedSeries.current.period.from
  await pg.query('UPDATE data.dashboard_period SET series=$1 WHERE source=$2 AND span=7', [
    clippedSeries,
    id,
  ])
  await expectProblem(await owner.call(create, query), 409)
  assert.deepEqual(await taskState(), beforePair)
  await pg.query('UPDATE data.dashboard_period SET series=$1 WHERE source=$2 AND span=7', [
    stored.series,
    id,
  ])
  const queryTask = SearchWorkPackage.parse(await ok(await owner.call(create, query)))
  assert.ok(queryTask.before.state === 'retained')
  assert.equal(queryTask.before.snapshot.query, pair.name)
  assert.equal(queryTask.before.snapshot.criterion, 'position')
  assert.equal(queryTask.before.snapshot.url, url)
  assert.notEqual(queryTask.packageId, task.packageId)
  assert.equal(ActionList.parse(await ok(await reader.call(list))).packages.length, 2)
  assert.doesNotMatch(JSON.stringify(queryTask), /fingerprint|private-|fixture-|sealed|account/i)

  // Advance a disposable baseline by moving its original dates back one year.
  const previous = structuredClone(task.before.snapshot)
  const shift = (date: string) => new Date(Date.parse(date) - 365 * 86400000).toISOString().slice(0, 10)
  assert.ok(previous.previous)
  for (const period of [previous.period, previous.previous.period]) {
    period.from = shift(period.from)
    period.to = shift(period.to)
  }
  await pg.query(
    'UPDATE data.search_evidence SET snapshot=$1,checked_at=checked_at-31536000000 WHERE package_id=$2',
    [previous, task.packageId],
  )
  await pg.query('UPDATE data.work_package SET decided_at=decided_at-25920000000 WHERE id=$1', [
    task.packageId,
  ])
  const followup = { ...measure, revision: (await read()).revision }
  const changed = structuredClone(snapshot)
  const later = changed.groups.page?.[0]
  assert.ok(later)
  later.clicks = 35
  later.name = url + '/'
  await update(changed, Date.now())
  await expectProblem(await editor.call(decision, followup), 409)
  assert.equal((await read()).after, null)
  later.name = url
  await update(changed, Date.now())
  const proof = SearchWorkPackage.parse(await ok(await editor.call(decision, followup)))
  assert.equal(proof.state, 'improved')
  assert.ok(proof.after?.state === 'retained' && proof.before.state === 'retained')
  assert.equal(proof.after.snapshot.values.clicks, 35)
  assert.deepEqual(proof.before.snapshot, previous)
  await expectProblem(await editor.call(decision, { ...followup, revision: proof.revision }), 409)
  await pg.query('UPDATE data.search_evidence SET expires_at=checked_at+1 WHERE id=$1', [
    proof.before.evidenceId,
  ])
  const expired = await read()
  assert.equal(expired.state, 'expired')
  assert.doesNotMatch(JSON.stringify(expired), /rosen|clicks/i)
  await expectProblem(await reader.call('google/search-rows/sync', { source: id }), 403)
  const sync = await ok(await owner.call('google/search-rows/sync', { source: id, span: 30 }))
  assert.ok(sync && typeof sync === 'object' && 'ok' in sync && sync.ok === true)
  const imported = SearchRowPage.parse(
    await ok(
      await owner.call('google/search-rows', {
        dimension: 'page',
        period: snapshot.current.period,
        span: 30,
      }),
    ),
  )
  assert.equal(imported.source, 'rows')
  assert.deepEqual(imported.period, snapshot.current.period)
  assert.equal(imported.items[0]?.page, url)
  await pg.query('DELETE FROM data.google_binding WHERE source=$1', [id])
  assert.deepEqual(ActionList.parse(await ok(await owner.call(list))).packages, [])
  await expectProblem(await owner.call(path), 404)
  assert.equal(
    (await pg.query('SELECT FROM data.search_evidence WHERE snapshot IS NOT NULL')).rowCount,
    0,
  )
})
