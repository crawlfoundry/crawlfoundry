import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Browse, Index, Stored, areaInfo } from '@crawlfoundry/contracts/documents'
import { local } from '../../tools/local.ts'
import { expectProblem } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { areaFixture } from '../area-fixture.ts'

await test('area imports preserve depth evidence without granting tracking or cross-site access', async () => {
  await using t = await local({ worker: false })
  const manager = await featureClient(t, 'owner')
  const editor = await featureClient(t, 'editor')
  const viewer = await featureClient(t, 'reader')
  const other = await featureClient(t, 'other')
  const { b, c } = t.fixture
  const body = areaFixture()
  const draft = { id: randomUUID(), version: null, maximumCents: 0, title: 'Mitte', body }
  const save = 'documents/save'
  const browse = 'documents/browse'
  const path = 'documents/areaMeasurement/' + draft.id
  await expectProblem(await viewer.call(save, draft), 403)
  await expectProblem(await manager.call(save, draft, b), 400)
  await expectProblem(await manager.call(save, { ...draft, maximumCents: 1 }), 400)
  await expectProblem(
    await manager.call(save, { ...draft, body: { ...body, observedAt: Date.now() + 60000 } }),
    400,
  )
  const saved = Stored.parse(await ok(await editor.call(save, draft)))
  assert.deepEqual(saved.body, body)
  assert.deepEqual(Stored.parse(await ok(await editor.call(save, draft))), saved)
  assert.deepEqual(Stored.parse(await ok(await viewer.call(path))), saved)
  await expectProblem(await manager.call(path, undefined, b), 404)
  await expectProblem(await other.call(path, undefined, c), 404)
  await expectProblem(await editor.call(save, { ...draft, id: randomUUID() }), 409)
  await expectProblem(
    await editor.call(save, { ...draft, title: 'Another', version: saved.version }),
    409,
  )
  const different = areaFixture(body.observedAt + 1)
  different.market.device = 'desktop'
  await ok(await editor.call(save, { ...draft, id: randomUUID(), body: different }))
  const earlier = areaFixture(body.observedAt - 86400000)
  earlier.points[0]!.urls = null
  await ok(await editor.call(save, { ...draft, id: randomUUID(), body: earlier }))
  const query = { kind: body.kind, page: 1, areaSeries: saved.id }
  const index = Index.parse(await ok(await viewer.call(browse, query)))
  assert.equal(index.total, 2)
  assert.deepEqual(
    index.items.map((row) => row.area),
    [areaInfo(body), areaInfo(earlier)],
  )
  assert.ok(!JSON.stringify(index).includes('/blumen/'))
  assert.equal(Index.parse(await ok(await manager.call(browse, query, b))).total, 0)
  assert.equal(Index.parse(await ok(await other.call(browse, query, c))).total, 0)
  const day = { from: '2025-11-02', to: '2025-11-02' }
  assert.equal(Index.parse(await ok(await viewer.call(browse, { ...query, ...day }))).total, 1)
  assert.equal(Browse.safeParse({ ...query, kind: 'links' }).success, false)
  const latest = { kind: body.kind, page: 1, latestPerArea: true, areaTrend: true, text: 'GÄRT' }
  const series = Index.parse(await ok(await viewer.call(browse, latest)))
  assert.deepEqual(
    series.items.map((row) => row.area),
    [areaInfo(different), areaInfo(body)],
  )
  assert.equal(series.total, 2)
  assert.deepEqual(
    series.items.map((row) => row.areaTrend),
    [[75], [71, 75]],
  )
  assert.equal(Browse.safeParse({ ...query, areaTrend: true }).success, false)
  const filtered = Index.parse(await ok(await viewer.call(browse, { ...latest, ...day })))
  assert.deepEqual(
    filtered.items.map((row) => row.areaTrend),
    [[75], [75]],
  )
  assert.equal(Index.parse(await ok(await other.call(browse, latest, c))).total, 0)
  assert.equal(Browse.safeParse({ ...latest, areaSeries: saved.id }).success, false)
  assert.equal(Browse.safeParse({ ...latest, kind: 'note' }).success, false)
  const removal = { id: saved.id, kind: body.kind, version: saved.version, confirmed: true }
  await expectProblem(await editor.call('documents/remove', removal), 403)
  await ok(await manager.call('documents/remove', removal))
  await expectProblem(await viewer.call(path), 404)
  await expectProblem(await editor.call(save, draft), 409)
  await ok(
    await manager.call('settings/modules', {
      level: 'organization',
      feature: 'keywords',
      version: 0,
      enabled: false,
    }),
  )
  await expectProblem(await viewer.call(browse, query), 403)
  await expectProblem(await viewer.call(browse, latest), 403)
  await expectProblem(await manager.call(save, { ...draft, id: randomUUID() }), 403)
})
