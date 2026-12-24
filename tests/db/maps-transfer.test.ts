// A website that follows places changes its organization. The places and paid searches of the
// former one never arrive at the new one.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { SiteTransferCommand } from '@crawlfoundry/contracts/site-transfer'
import { dashboard, organizationService } from '@crawlfoundry/core'
import { changeBusiness, readBusinesses } from '@crawlfoundry/core/local-businesses'
import { confirmed } from '../site-transfer.ts'
import { selfhost } from './area-run-fixture.ts'
import { businessSearch, followed, ownBusiness } from './maps-run-fixture.ts'

type Installation = Awaited<ReturnType<typeof selfhost>>
function party(t: Installation, side: 'owner' | 'other') {
  const service = organizationService(t.app, randomBytes(32))
  const id = side === 'owner' ? t.org : t.foreignOrg
  // Every change renews the access revision.
  const current = async () => {
    const { directory } = await dashboard(t.app, t[side])
    const org = directory?.organizations.find((row) => row.organizationId === id)
    assert.ok(org)
    return { org, actor: { ...t[side], expectedAccess: org.accessRevision } }
  }
  return {
    act: async (change: unknown) => {
      const { org, actor } = await current()
      return service.transfer(actor, id, SiteTransferCommand.parse({ revision: org.revision, change }))
    },
    pending: async () => (await service.transfers((await current()).actor, id)).transfers,
  }
}
await test('followed places and a running search hold a transfer back, and neither moves along', async () => {
  await using resources = new AsyncDisposableStack()
  const t = await selfhost(resources)
  const source = party(t, 'owner')
  const target = party(t, 'other')
  const stored = async () =>
    (
      await t.admin.query<{ id: string }>('SELECT id FROM data.local_business WHERE workspace_id=$1', [
        t.a,
      ])
    ).rows.map((row) => row.id)
  const ticket = async () => {
    const issued = await target.act({ action: 'issue', replace: null })
    assert.ok(issued.action === 'issue')
    return issued.code
  }
  const preview = async (code: string) => {
    const seen = await source.act({ action: 'preview', workspaceId: t.a, code })
    assert.ok(seen.action === 'preview')
    return seen.transfer
  }
  // The server judges the blockers itself, whatever the browser claims.
  const offer = async (code: string) =>
    source.act(confirmed({ ...(await preview(code)), blockers: [] }, code))

  const place = await followed(t.app, t.owner, t.a)
  const first = await ticket()
  assert.deepEqual((await preview(first)).blockers, ['documents'])
  assert.deepEqual(await offer(first), { action: 'blocked', blockers: ['documents'] })
  await changeBusiness(t.app, t.owner, t.a, {
    action: 'remove',
    id: place.id,
    version: place.version,
  })
  await t.start(await businessSearch(t.admin), 1)
  await t.tick()
  assert.deepEqual((await preview(first)).blockers, ['jobs'])
  t.supplier.ready = true
  await t.tick(2)
  assert.equal((await readBusinesses(t.app, t.owner, t.a)).searches[0]?.places.length, 2)

  // A cancelled offer keeps the removed place, so following it again brings the same one back.
  const cancelled = await preview(first)
  assert.deepEqual(cancelled.blockers, [])
  assert.deepEqual(await offer(first), { action: 'offer' })
  assert.deepEqual(await source.act({ action: 'cancel', id: cancelled.id }), { action: 'cancel' })
  assert.deepEqual(await stored(), [place.id])

  const second = await ticket()
  assert.deepEqual(await offer(second), { action: 'offer' })
  const [proposed] = await target.pending()
  assert.ok(proposed)
  assert.deepEqual(await target.act(confirmed(proposed)), { action: 'accept' })
  assert.deepEqual(await stored(), [])
  const arrived = await readBusinesses(t.app, t.other, t.a)
  assert.deepEqual([arrived.items, arrived.searches], [[], []])
  const [again] = (await changeBusiness(t.app, t.other, t.a, ownBusiness)).items
  assert.ok(again)
  assert.notEqual(again.id, place.id)
  await assert.rejects(readBusinesses(t.app, t.owner, t.a), { code: 'not_found' })
})
