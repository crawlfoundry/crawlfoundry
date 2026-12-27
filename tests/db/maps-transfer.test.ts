// A website that follows places goes to another organization. Its places and paid searches
// stay with the former one.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeBusiness, readBusinesses } from '@crawlfoundry/core/local-businesses'
import { selfhost } from './area-run-fixture.ts'
import { handovers } from './handover.ts'
import { businessSearch, followed, ownBusiness } from './maps-run-fixture.ts'

await test('a running search holds a handover back, and followed places never move along', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const { act, blockers, claimed } = handovers(t)
  const source = [t.owner, t.org] as [typeof t.owner, string]
  const target = [t.other, t.foreignOrg] as [typeof t.other, string]
  const stored = async (site: string) =>
    (
      await t.admin.query<{ id: string }>('SELECT id FROM data.local_business WHERE workspace_id=$1', [
        site,
      ])
    ).rows.map((row) => row.id)

  const place = await followed(t.app, t.owner, t.a)
  assert.deepEqual(await blockers(source, t.a), [])
  await t.start(await businessSearch(t.admin), 1)
  await t.tick()
  assert.deepEqual(await blockers(source, t.a), ['jobs'])
  t.supplier.ready = true
  await t.tick(2)
  assert.equal((await readBusinesses(t.app, t.owner, t.a)).searches[0]?.places.length, 2)

  // A handover that was withdrawn changes nothing.
  const cancelled = await claimed(source, target, t.a)
  assert.deepEqual(await act(source, { action: 'withdraw', id: cancelled.id }), { action: 'withdraw' })
  assert.deepEqual(await stored(t.a), [place.id])

  const done = await act(source, await claimed(source, target, t.a))
  assert.ok(done.action === 'confirm')
  const site = done.workspaceId
  assert.deepEqual(await stored(site), [])
  assert.deepEqual(await stored(t.a), [place.id])
  const arrived = await readBusinesses(t.app, t.other, site)
  assert.deepEqual([arrived.items, arrived.searches], [[], []])
  const [again] = (await changeBusiness(t.app, t.other, site, ownBusiness)).items
  assert.ok(again)
  assert.notEqual(again.id, place.id)
  await assert.rejects(readBusinesses(t.app, t.owner, site), { code: 'not_found' })
  await assert.rejects(readBusinesses(t.app, t.other, t.a), { code: 'not_found' })
})
