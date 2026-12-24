import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArrangedOverview, OverviewArea } from '@crawlfoundry/contracts/modules'
import { local } from '../../tools/local.ts'
import { expectProblem, readHeaders } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { account, confirmed, inspect } from '../site-transfer.ts'

const path = 'settings/overview'

await test('a team hides areas of the overview for one website, and only its managers may', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const { a, b, c, apiKey } = t.fixture
  const [owner, editor, reader] = await Promise.all(
    ['owner', 'editor', 'reader'].map((name) => featureClient(t, name)),
  )
  assert.ok(owner && editor && reader)
  const seen = async (client: typeof owner, site: string = a) =>
    (await client.dashboard()).sites.find((row) => row.workspaceId === site)
  const arrange = async (hide: string[], show: string[] = [], site: string = a) =>
    ArrangedOverview.parse(await ok(await owner.call(path, { hide, show }, site))).hidden

  assert.equal((await seen(owner))?.overviewHidden, undefined)
  assert.equal((await seen(owner))?.canManage, true)
  assert.equal((await seen(editor))?.canManage, undefined)
  assert.equal((await seen(reader))?.canManage, undefined)

  // Everyone on this website sees the result, the neighbour website keeps its own.
  const { revision } = (await seen(owner)) ?? {}
  assert.deepEqual(await arrange(['rankings', 'backlinks']), ['backlinks', 'rankings'])
  for (const client of [owner, editor, reader])
    assert.deepEqual((await seen(client))?.overviewHidden, ['backlinks', 'rankings'])
  assert.equal((await seen(owner))?.revision, (revision ?? 0) + 1)
  assert.equal((await seen(owner, b))?.overviewHidden, undefined)
  // The module itself stays on.
  assert.ok((await seen(owner))?.modules?.includes('backlinks'))

  // Two changes at once both last. Repeating one changes nothing.
  await Promise.all([arrange(['visibility']), arrange(['audit'], ['rankings'])])
  assert.deepEqual((await seen(owner))?.overviewHidden, ['audit', 'backlinks', 'visibility'])
  const before = (await seen(owner))?.revision
  await arrange(['audit'], ['rankings'])
  assert.equal((await seen(owner))?.revision, before)

  // Nobody without the right to change the settings, and nobody from elsewhere.
  const change = { hide: ['keywords'], show: [] }
  await expectProblem(await editor.call(path, change), 403)
  await expectProblem(await reader.call(path, change), 403)
  await expectProblem(await owner.call(path, change, c), 404)
  await expectProblem(await owner.call(path, change, a, { 'X-Crawl-Access': 'x' }), 403)
  await expectProblem(
    await fetch(t.origin + '/api/v1/workspaces/' + a + '/' + path, {
      method: 'POST',
      headers: { ...readHeaders(apiKey), 'content-type': 'application/json' },
      body: JSON.stringify(change),
    }),
    403,
  )
  for (const body of [
    { hide: [], show: [] },
    { hide: ['audit'], show: ['audit'] },
    { hide: ['agents'], show: [] },
    { hide: ['audit'] },
    { ...change, workspaceId: c },
  ])
    await expectProblem(await owner.call(path, body), 400)
  assert.deepEqual((await seen(owner))?.overviewHidden, ['audit', 'backlinks', 'visibility'])

  // SQL admits exactly the areas of the contract.
  assert.deepEqual(await arrange([...OverviewArea.options]), [...OverviewArea.options].sort())
  await assert.rejects(
    probe.pg.query("UPDATE app.workspace SET overview_hidden='{agents}' WHERE id=$1", [a]),
    { code: '23514' },
  )
  await assert.rejects(
    probe.pg.query('UPDATE app.workspace SET overview_hidden=ARRAY[NULL]::text[] WHERE id=$1', [a]),
    { code: '23514' },
  )

  // Another organization starts with every area again.
  const source = await account(t, 'owner')
  const target = await account(t, 'other')
  const ticket = await target.issue()
  const preview = await source.preview(ticket.code)
  await source.act(confirmed(preview, ticket.code))
  // While the transfer waits the website is paused, so nothing can be arranged.
  assert.equal((await seen(owner))?.canManage, undefined)
  await expectProblem(await owner.call(path, { hide: [], show: ['audit'] }), 403)
  const proposed = (await target.list()).transfers.at(0)
  assert.ok(proposed)
  await target.act(confirmed(proposed))
  const moved = (await target.dashboard()).sites.find((row) => row.workspaceId === a)
  assert.ok(moved?.canManage)
  assert.equal(moved.overviewHidden, undefined)
})
