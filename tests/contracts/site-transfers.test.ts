import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Library, MutationResult } from '@crawlfoundry/contracts/keywords'
import { transferGroups } from '@crawlfoundry/contracts/site-transfer'
import { local } from '../../tools/local.ts'
import { expectProblem, readHeaders } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { account, confirmed, inspect } from '../site-transfer.ts'

await test('both owners confirm the same site, and the cutover only removes access to that site', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const { a, b, c, org, foreignOrg, reader, grantB, apiKey } = t.fixture
  await probe.pg.query('INSERT INTO app.assignment(user_id,organization_id,target) VALUES($1,$2,$3)', [
    reader.subject,
    org,
    b,
  ])
  const rights = async () =>
    (
      await probe.pg.query<{ revision: number; active: boolean }>(
        'SELECT revision,active FROM app.membership WHERE organization_id=$1 AND user_id=$2',
        [org, reader.subject],
      )
    ).rows
  const before = await rights()
  const neighbor = await featureClient(t, 'reader')
  const source = await account(t, 'owner'),
    target = await account(t, 'other'),
    editor = await account(t, 'editor')
  await expectProblem(await editor.read(), 403)
  await expectProblem(await editor.request({ action: 'issue', replace: null }), 403)
  await expectProblem(await fetch(source.path, { headers: readHeaders(apiKey) }), 403)
  await expectProblem(
    await fetch(source.path + '?code=x', { headers: (await source.current()).headers }),
    400,
  )
  const owner = await featureClient(t, 'owner')
  const update = {
    revision: 0,
    name: 'Private customer label',
    market: 'DE',
    language: 'de',
    pageLimit: 20,
    crawl: { rendering: 'auto', maxDepth: null, exclude: [] },
  }
  const ticket = await target.issue()
  assert.ok(!(await (await target.read()).text()).includes(ticket.code))
  assert.equal((await target.list()).ticket?.id, ticket.id)
  await expectProblem(
    await source.request({ action: 'preview', workspaceId: c, code: ticket.code }),
    404,
  )
  await expectProblem(
    await target.request({ action: 'preview', workspaceId: c, code: ticket.code }),
    404,
  )
  const preview = await source.preview(ticket.code)
  assert.equal(preview.source, org)
  assert.equal(preview.target, foreignOrg)
  assert.equal(preview.domain, 'garten.example')
  assert.equal(preview.targetName, 'Atelier West')
  const offer = confirmed(preview, ticket.code)
  await expectProblem(await source.request({ ...offer, confirmed: false }), 400)
  await expectProblem(await source.request({ ...offer, targetName: 'Another organization' }), 409)
  assert.equal((await source.act(offer)).action, 'offer')
  await expectProblem(await source.request(offer), 404)
  const proposed = (await target.list()).transfers.at(0)
  assert.ok(proposed)
  assert.equal(proposed.workspaceId, a)
  assert.equal((await source.dashboard()).sites.find((s) => s.workspaceId === a)?.canStart, false)
  assert.equal((await source.dashboard()).sites.find((s) => s.workspaceId === b)?.canStart, true)
  await expectProblem(await owner.call('settings', update), 403)
  await ok(await owner.call('settings', update, b))
  await ok(await owner.call('settings'))
  assert.equal(
    (await target.dashboard()).sites.some((s) => s.workspaceId === a),
    false,
  )
  const accept = confirmed(proposed)
  await expectProblem(await source.request(accept), 404)
  await expectProblem(await target.request({ ...accept, source: foreignOrg }), 409)
  const attempt = await target.current()
  // Both requests must see the live offer before one of them can consume it.
  await probe.pg.query('BEGIN')
  let pending: Promise<Response[]>
  try {
    await probe.pg.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('site-transfer:'||$1::text,0))",
      [a],
    )
    pending = Promise.all([attempt.request(accept), attempt.request(accept)])
    await probe.pin(a, 'ExclusiveLock', false, 2)
  } finally {
    await probe.pg.query('ROLLBACK')
  }
  const responses = await pending
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409])
  const destination = (await target.dashboard()).sites.find((s) => s.workspaceId === a)
  assert.ok(destination?.canStart)
  assert.equal(destination.organizationId, foreignOrg)
  assert.equal(destination.domain, 'garten.example')
  assert.equal(
    (await source.dashboard()).sites.some((s) => s.workspaceId === a),
    false,
  )
  assert.equal((await source.list()).transfers.length, 0)
  assert.equal((await target.list()).transfers.length, 0)
  const grants = await probe.pg.query<{ id: string; revoked: boolean }>(
    'SELECT id,revoked FROM app.access_grant WHERE id IN ($1,$2)',
    [apiKey.id, grantB.id],
  )
  assert.equal(grants.rows.find((r) => r.id === apiKey.id)?.revoked, true)
  assert.equal(grants.rows.find((r) => r.id === grantB.id)?.revoked, false)
  assert.deepEqual(await rights(), before)
  assert.deepEqual(
    (await neighbor.dashboard()).sites.map((s) => s.workspaceId),
    [b],
  )
  assert.equal(
    (await neighbor.dashboard()).sites[0]?.accessRevision,
    neighbor.data.sites.find((s) => s.workspaceId === b)?.accessRevision,
  )
  assert.equal((await probe.pg.query('SELECT 1 FROM app.assignment WHERE target=$1', [a])).rowCount, 0)
  assert.equal(
    (
      await probe.pg.query(
        "SELECT 1 FROM app.organization_event WHERE action IN ('transferSite','receiveSite') AND subject=$1",
        [a],
      )
    ).rowCount,
    2,
  )
  assert.equal((await owner.dashboard()).sites.length, 1)
  await expectProblem(await owner.call('settings'), 404)
  await expectProblem(await owner.call('settings', update), 404)
  await ok(await owner.call('settings', undefined, b))
  const recipient = await featureClient(t, 'other')
  await ok(await recipient.call('settings'))
  await expectProblem(await target.request(accept), 404)
})

await test('withdrawal, expiry, restore and owner changes restore writes without reusing a ticket', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const { a, org, apiKey, owner } = t.fixture
  const source = await account(t, 'owner'),
    target = await account(t, 'other')
  const issue = await target.issue()
  await expectProblem(await target.request({ action: 'issue', replace: null }), 409)
  const next = await target.issue(issue.id)
  await expectProblem(await source.request({ action: 'preview', workspaceId: a, code: issue.code }), 404)
  await expectProblem(await source.request({ action: 'cancel', id: next.id }), 404)
  const initial = await source.preview(next.code)
  await source.act(confirmed(initial, next.code))
  const update = {
    revision: 0,
    name: 'Private customer label',
    market: 'DE',
    language: 'de',
    pageLimit: 20,
    crawl: { rendering: 'auto', maxDepth: null, exclude: [] },
  }
  const current = await featureClient(t, 'owner')
  const active = async () => (await source.dashboard()).sites.find((s) => s.workspaceId === a)?.canStart
  const assertRestored = async () => {
    assert.equal(await active(), true)
    assert.equal((await target.list()).transfers.length, 0)
    assert.equal(
      (
        await probe.pg.query<{ revoked: boolean }>('SELECT revoked FROM app.access_grant WHERE id=$1', [
          apiKey.id,
        ])
      ).rows[0]?.revoked,
      false,
    )
  }
  const offer = async () => {
    const ticket = await target.issue()
    await source.act(confirmed(await source.preview(ticket.code), ticket.code))
    assert.equal(await active(), false)
    const transfer = (await target.list()).transfers[0]
    assert.ok(transfer)
    return transfer
  }
  await target.act({ action: 'cancel', id: next.id })
  await assertRestored()
  await ok(await current.call('settings', update))
  const resumed = await offer()
  await source.act({ action: 'cancel', id: resumed.id })
  await assertRestored()
  await expectProblem(await target.request(confirmed(resumed)), 404)
  const expired = await offer()
  await probe.pg.query(
    'UPDATE app.site_transfer SET created_at=1,offered_at=2,expires_at=3 WHERE id=$1',
    [expired.id],
  )
  await expectProblem(await target.request(confirmed(expired)), 404)
  await assertRestored()
  const restored = await offer()
  await probe.pg.query('UPDATE app.site_transfer SET epoch=gen_random_uuid() WHERE id=$1', [restored.id])
  await expectProblem(await target.request(confirmed(restored)), 404)
  await assertRestored()
  const stale = await offer()
  await probe.pg.query(
    'UPDATE app.membership SET revision=revision+1 WHERE organization_id=$1 AND user_id=$2',
    [org, owner.subject],
  )
  assert.deepEqual((await target.list()).transfers[0]?.blockers, ['changed'])
  await expectProblem(await target.request(confirmed(stale)), 409)
  await source.act({ action: 'cancel', id: stale.id })
  await assertRestored()
})

await test('sensitive and conflicting sites stay at the source, checked at preview, offer and acceptance', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const { a, b } = t.fixture
  const source = await account(t, 'owner'),
    target = await account(t, 'other')
  const owner = await featureClient(t, 'owner')
  const ticket = await target.issue()
  const initial = await source.preview(ticket.code)
  const doc = {
    id: crypto.randomUUID(),
    title: 'Private report',
    version: null,
    maximumCents: 0,
    body: {
      kind: 'report',
      period: { from: '2026-03-01', to: '2026-03-02' },
      intro: 'Team',
      sections: [{ heading: 'Audit', date: '2026-03-02', text: 'Notes', source: 'Report' }],
    },
  }
  await ok(await owner.call('documents/save', doc))
  await expectProblem(await source.request(confirmed(initial, ticket.code)), 409)
  assert.deepEqual((await source.preview(ticket.code)).blockers, ['documents'])
  assert.deepEqual((await target.list()).transfers, [])
  const second = await source.preview(ticket.code, b)
  await source.act(confirmed(second, ticket.code))
  const offer = (await target.list()).transfers[0]
  assert.ok(offer)
  await probe.pg.query(
    "INSERT INTO billing.budget(id,kind,subject,unit,period,maximum) VALUES(gen_random_uuid(),'workspace',$1,'jobs','parallel',5)",
    [b],
  )
  assert.deepEqual(await target.act(confirmed(offer)), { action: 'blocked', blockers: ['funds'] })
  await ok(
    await (
      await target.current()
    ).request({ action: 'addSite', domain: 'radhaus.example', confirmed: true }, '/change'),
  )
  assert.deepEqual((await target.list()).transfers[0]?.blockers, ['domain', 'funds'])
  await target.act({ action: 'cancel', id: ticket.id })
  assert.equal((await source.dashboard()).sites.filter((s) => s.canStart).length, 2)
  assert.equal(
    (await target.dashboard()).sites.some((s) => s.workspaceId === a || s.workspaceId === b),
    false,
  )
})

await test('both sides approve exactly the manual keyword history, including same-count changes', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const { a } = t.fixture
  const source = await account(t, 'owner'),
    target = await account(t, 'other'),
    user = await featureClient(t, 'owner')
  const { ids } = MutationResult.parse(
    await ok(
      await user.call('keywords/import', {
        market: 'DE',
        language: 'de',
        device: 'desktop',
        location: null,
        engine: 'google',
        source: 'manual',
        list: 'Frühling',
        tracked: true,
        maximumCents: 0,
        entries: [{ phrase: 'Blumensamen', topic: 'Garten' }],
      }),
    ),
  )
  assert.ok(ids[0])
  const base = { source: 'manual', costCents: 0, observedAt: Date.now() - 4000 }
  await ok(
    await user.call('keywords/readings', {
      id: ids[0],
      reading: {
        ...base,
        kind: 'serp',
        value: {
          depth: 1,
          results: [{ organic: 1, absolute: 1, title: null, url: 'https://garten.example/' }],
        },
      },
    }),
  )
  await ok(
    await user.call('keywords/readings', {
      id: ids[0],
      reading: {
        ...base,
        kind: 'metrics',
        value: { volume: 73, difficulty: null, competition: null, cpc: null, intent: null, trend: [] },
      },
    }),
  )
  const changed = async (topic: string) =>
    probe.pg.query('UPDATE data.keyword SET topic=$2 WHERE workspace_id=$1', [a, topic])
  const ticket = await target.issue()
  const original = await source.preview(ticket.code)
  assert.deepEqual(
    transferGroups.map((g) => original.inventory[g]),
    [1, 1, 1, 0],
  )
  const originalProof = confirmed(original, ticket.code)
  assert.ok(!JSON.stringify(originalProof).includes('Blumensamen'))
  await expectProblem(await source.request({ ...originalProof, approved: ['keywords'] }), 409)
  await changed('Freiland')
  await expectProblem(await source.request(originalProof), 409)
  const snapshot = await source.preview(ticket.code)
  assert.notEqual(snapshot.inventory.fingerprint, original.inventory.fingerprint)
  await source.act(confirmed(snapshot, ticket.code))
  const incoming = (await target.list()).transfers[0]
  assert.ok(incoming)
  assert.deepEqual(incoming.inventory, snapshot.inventory)
  assert.ok(!JSON.stringify(incoming).includes('Freiland'))
  const accept = confirmed(incoming)
  await expectProblem(await target.request({ ...accept, approved: [] }), 409)
  await changed('Unerwartet')
  await expectProblem(await target.request(accept), 409)
  await changed('Freiland')
  const filter = { page: 1, order: 'phrase', desc: false, tracked: true }
  const before = Library.parse(await ok(await user.call('keywords/search', filter)))
  await target.act(accept)
  const receiver = await featureClient(t, 'other')
  const after = Library.parse(await ok(await receiver.call('keywords/search', filter)))
  assert.deepEqual(after.items, before.items)
  assert.equal(after.items[0]?.id, ids[0])
  await expectProblem(await user.call('keywords/search', filter), 404)
})
