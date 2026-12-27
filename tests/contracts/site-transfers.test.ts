import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Library, MutationResult } from '@crawlfoundry/contracts/keywords'
import { local } from '../../tools/local.ts'
import { expectProblem, readHeaders } from '../client.ts'
import { featureClient, ok } from '../features.ts'
import { account, add, claimed, inspect, move } from '../site-transfer.ts'

const preferences = {
  revision: 0,
  name: 'Private customer label',
  market: 'DE',
  language: 'de',
  pageLimit: 20,
  crawl: { rendering: 'auto', maxDepth: null, exclude: [] },
}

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
  await expectProblem(await editor.request({ action: 'list' }), 403)
  await expectProblem(await editor.request({ action: 'check', workspaceId: a }), 403)
  const body = JSON.stringify({ revision: 0, change: { action: 'list' } })
  const asKey = { ...readHeaders(apiKey), 'content-type': 'application/json' }
  await expectProblem(await fetch(source.path, { method: 'POST', headers: asKey, body }), 403)
  const { headers } = await source.current()
  await expectProblem(await fetch(source.path + '?code=x', { method: 'POST', headers, body }), 400)
  // The codes a receiving owner used to issue are gone with their address.
  const former = source.path.replace('/site-handovers', '/site-transfers')
  await expectProblem(await fetch(former, { headers }), 404)
  const owner = await featureClient(t, 'owner')
  await expectProblem(await source.request({ action: 'check', workspaceId: c }), 404)
  const { scope } = await source.check()
  assert.equal(scope.domain, 'garten.example')
  await expectProblem(
    await source.request({ action: 'create', scope: { ...scope, sourceName: 'Somebody else' } }),
    409,
  )
  const { code } = await source.create()
  assert.ok(!JSON.stringify([await source.list(), await target.list()]).includes(code))
  await expectProblem(await source.request({ action: 'inspect', code }), 404)
  const accept = await claimed(target, code)
  assert.equal(accept.recipient.organizationId, foreignOrg)
  assert.equal(accept.recipient.organization, 'Atelier West')
  await expectProblem(await source.request({ ...accept, confirmed: false }), 400)
  await expectProblem(
    await source.request({
      ...accept,
      recipient: { ...accept.recipient, organization: 'Another organization' },
    }),
    409,
  )
  await expectProblem(await target.request(accept), 404)
  // Until then both websites work as before, and the new organization sees none of them.
  for (const id of [a, b])
    assert.equal((await source.dashboard()).sites.find((s) => s.workspaceId === id)?.canStart, true)
  await ok(await owner.call('settings', preferences, b))
  await ok(await owner.call('settings'))
  assert.ok(!(await target.dashboard()).sites.some((s) => s.domain === 'garten.example'))
  const attempt = await source.current()
  // Both requests must see the live handover before one of them can consume it.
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
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 404])
  const destination = (await target.dashboard()).sites.find((s) => s.domain === 'garten.example')
  assert.ok(destination?.canStart)
  assert.notEqual(destination.workspaceId, a)
  assert.equal(destination.organizationId, foreignOrg)
  const site = destination.workspaceId
  const earlier = (await source.dashboard()).sites.find((s) => s.workspaceId === a)
  assert.ok(earlier?.archived)
  assert.equal(earlier.canStart, false)
  assert.deepEqual([await source.list(), await target.list()], [[], []])
  const grants = await probe.pg.query<{ id: string; revoked: boolean }>(
    'SELECT id,revoked FROM app.access_grant WHERE id IN ($1,$2)',
    [apiKey.id, grantB.id],
  )
  assert.equal(grants.rows.find((r) => r.id === apiKey.id)?.revoked, true)
  assert.equal(grants.rows.find((r) => r.id === grantB.id)?.revoked, false)
  assert.deepEqual(await rights(), before)
  assert.deepEqual(
    (await neighbor.dashboard()).sites.filter((s) => !s.archived).map((s) => s.workspaceId),
    [b],
  )
  assert.equal(
    (await neighbor.dashboard()).sites.find((s) => s.workspaceId === b)?.accessRevision,
    neighbor.data.sites.find((s) => s.workspaceId === b)?.accessRevision,
  )
  assert.equal(
    (await probe.pg.query('SELECT 1 FROM app.assignment WHERE target=$1', [site])).rowCount,
    0,
  )
  assert.deepEqual(
    (
      await probe.pg.query(
        `SELECT action,subject FROM app.organization_event
         WHERE action IN ('transferSite','receiveSite') ORDER BY action`,
      )
    ).rows,
    [
      { action: 'receiveSite', subject: site },
      { action: 'transferSite', subject: a },
    ],
  )
  await expectProblem(await owner.call('settings', undefined, site), 404)
  await expectProblem(await owner.call('settings', preferences), 403)
  await ok(await owner.call('settings', undefined, b))
  const recipient = await featureClient(t, 'other')
  await ok(await recipient.call('settings', undefined, site))
  await expectProblem(await recipient.call('settings', undefined, a), 404)
  await expectProblem(await source.request(accept), 404)
})

await test('withdrawal, expiry, restore and owner changes end a handover without reusing a code', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const { a, org, foreignOrg, apiKey, owner, other } = t.fixture
  const source = await account(t, 'owner'),
    target = await account(t, 'other')
  const first = await source.create()
  // A new code ends the previous one.
  const next = await source.create()
  await expectProblem(await target.request({ action: 'inspect', code: first.code }), 404)
  await expectProblem(await target.request({ action: 'withdraw', id: next.id }), 404)
  assert.equal((await source.list()).length, 1)
  const untouched = async () => {
    assert.equal((await source.dashboard()).sites.find((s) => s.workspaceId === a)?.canStart, true)
    const { rows } = await probe.pg.query<{ revoked: boolean }>(
      'SELECT revoked FROM app.access_grant WHERE id=$1',
      [apiKey.id],
    )
    assert.equal(rows[0]?.revoked, false)
  }
  const accepted = await claimed(target, next.code)
  // Somebody accepted, so this one has to be declined before another code.
  const { scope } = await source.check()
  await expectProblem(await source.request({ action: 'create', scope }), 409)
  assert.equal((await target.act({ action: 'withdraw', id: accepted.id })).action, 'withdraw')
  await expectProblem(await source.request(accepted), 404)
  await untouched()
  const offer = async () => claimed(target, (await source.create()).code)
  const declined = await offer()
  assert.equal((await source.act({ action: 'withdraw', id: declined.id })).action, 'withdraw')
  await expectProblem(await source.request(declined), 404)
  const expired = await offer()
  await probe.pg.query('UPDATE app.site_handover SET expires_at=3 WHERE id=$1', [expired.id])
  await expectProblem(await source.request(expired), 404)
  assert.deepEqual([await source.list(), await target.list()], [[], []])
  const restored = await offer()
  await probe.pg.query('UPDATE app.site_handover SET epoch=gen_random_uuid() WHERE id=$1', [restored.id])
  await expectProblem(await source.request(restored), 404)
  await untouched()
  for (const [team, person] of [
    [org, owner],
    [foreignOrg, other],
  ] as const) {
    const stale = await offer()
    await probe.pg.query(
      'UPDATE app.membership SET revision=revision+1 WHERE organization_id=$1 AND user_id=$2',
      [team, person.subject],
    )
    assert.deepEqual((await source.list())[0]?.blockers, ['changed'])
    await expectProblem(await source.request(stale), 404)
    await source.act({ action: 'withdraw', id: stale.id })
    await untouched()
  }
})

await test('private notes stay at the source, a known domain names the way out at every step', async () => {
  await using t = await local({ worker: false })
  await using probe = await inspect(t)
  const { a, b } = t.fixture
  const source = await account(t, 'owner'),
    target = await account(t, 'other')
  const owner = await featureClient(t, 'owner')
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
  const { site } = await move(source, target, a)
  const rows = (table: string, id: string) =>
    probe.pg.query(`SELECT FROM ${table} WHERE workspace_id=$1`, [id])
  assert.equal((await rows('data.document', a)).rowCount, 1)
  assert.equal((await rows('data.document', site)).rowCount, 0)

  // Back to the former organization: its archive still holds the domain.
  const back = await target.create(site)
  const { blockers, ...seen } = await source.open(back.code)
  assert.deepEqual(blockers, ['archived'])
  assert.deepEqual(await source.act({ ...seen, action: 'claim', code: back.code, customerId: null }), {
    action: 'blocked',
    blockers: ['archived'],
  })

  // The other way round the domain is in use, already before and also after the claim.
  const second = await source.create(b)
  const proof = await claimed(target, second.code)
  await add(target, 'radhaus.example')
  assert.deepEqual((await source.list())[0]?.blockers, ['domain'])
  assert.deepEqual(await source.act(proof), { action: 'blocked', blockers: ['domain'] })
  await source.act({ action: 'withdraw', id: second.id })
  const third = await source.create(b)
  assert.deepEqual((await target.open(third.code)).blockers, ['domain'])
  assert.equal((await source.dashboard()).sites.find((s) => s.workspaceId === b)?.canStart, true)
})

await test('the current owner confirms exactly the manual keyword history, including same-count changes', async () => {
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
  const { scope: original } = await source.check()
  assert.partialDeepStrictEqual(original.inventory, { keywords: 1, metrics: 1, rankings: 1, audits: 0 })
  assert.ok(!JSON.stringify(original).includes('Blumensamen'))
  await changed('Freiland')
  await expectProblem(await source.request({ action: 'create', scope: original }), 409)
  const { code } = await source.create()
  const proof = await claimed(target, code)
  assert.notEqual(proof.scope.inventory.fingerprint, original.inventory.fingerprint)
  const [incoming] = await target.list()
  assert.deepEqual(incoming?.scope, proof.scope)
  assert.ok(!JSON.stringify(incoming).includes('Freiland'))
  const fewer = { ...proof.scope, inventory: { ...proof.scope.inventory, keywords: 0 } }
  await expectProblem(await source.request({ ...proof, scope: fewer }), 409)
  await changed('Unerwartet')
  await expectProblem(await source.request(proof), 409)
  await changed('Freiland')
  const filter = { page: 1, order: 'phrase', desc: false, tracked: true }
  const before = Library.parse(await ok(await user.call('keywords/search', filter)))
  const done = await source.act(proof)
  assert.ok(done.action === 'confirm')
  const receiver = await featureClient(t, 'other')
  const after = Library.parse(await ok(await receiver.call('keywords/search', filter, done.workspaceId)))
  assert.deepEqual(after.items, before.items)
  assert.equal(after.items[0]?.id, ids[0])
  await expectProblem(await user.call('keywords/search', filter, done.workspaceId), 404)
})
