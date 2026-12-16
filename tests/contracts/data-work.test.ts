import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { DataWorkList } from '@crawlfoundry/contracts/evidence'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { expectProblem, readHeaders } from '../client.ts'

await test('stored-data work has its own routes, session scope and roles', async () => {
  await using handles = new AsyncDisposableStack()
  const t = handles.use(await local({ worker: false }))
  const owner = await featureClient(t, 'owner')
  const reader = await featureClient(t, 'reader')
  const { a, c } = t.fixture
  const list = 'work-packages/data'
  const empty = DataWorkList.parse(await ok(await owner.call(list)))
  assert.equal(empty.workspaceId, a)
  assert.deepEqual(empty.packages, [])
  const run = DataWorkList.parse(await ok(await owner.call(list, {})))
  assert.equal(run.created, 0)
  await expectProblem(await owner.call(list, { sources: ['ranking'] }), 400)
  await expectProblem(await reader.call(list, {}), 403)
  await expectProblem(await owner.call(list, {}, c), 404)
  const change = { action: 'applied', revision: run.revision }
  await expectProblem(await owner.call('work-packages/' + randomUUID() + '/data', change), 404)
  await expectProblem(
    await fetch(t.origin + '/api/v1/workspaces/' + a + '/' + list, {
      headers: readHeaders(t.fixture.apiKey),
    }),
    403,
  )
})
