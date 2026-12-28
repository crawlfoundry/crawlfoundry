import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { agentConnections, digest, websiteSources } from '@crawlfoundry/core'
import { connectedTracking as tracking, type Principal } from '@crawlfoundry/database'
import { moduleCommand } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'
import { hash, key, role } from './connect-link-fixture.ts'
import { traffic, visits } from './measured-fixture.ts'

await test('Connect live reads respect the caller and revocation without changing saved history', async () => {
  await using stack = new AsyncDisposableStack()
  const t = stack.use(await setup())
  const { app, admin } = t
  const { owner, org, customerA, a } = t.fixture
  const call = await role(stack, t.urls.app, t.epoch)
  const origin = 'http://127.0.0.1:3100'
  const link = randomUUID()
  const id = randomUUID()
  const offer = { domain: 'garten.example', origin: 'https://stats.example', location: 'Germany' }
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await call(owner, 'billing.connect_local_store($1,$2)', [
    {
      id: link,
      installation: randomUUID(),
      ...key('live'),
      monthlyLimit: 1000,
      payer: 'Studio Nord',
      origin: 'https://relay.example',
    },
    's'.repeat(80),
  ])
  await admin.query(
    `UPDATE billing.connect_local SET status='{"state":"active"}',status_at=billing.now_ms() WHERE grant_id=$1`,
    [link],
  )
  assert.equal(await call(owner, 'billing.connect_share_set($1,$2,0,1)', [link, org]), 'changed')
  const attached = await moduleCommand('monitoring', app, owner, a, (tx, s) =>
    tracking.attach(tx, s, id, hash(id), link, offer),
  )
  assert.equal(attached, id)
  const script = { websiteId: randomUUID(), proof: hash('proof') }
  assert.equal(await tracking.install(app, id, a, offer.domain, link, script), true)
  const fetchedAt = Date.now()
  await admin.query('UPDATE data.measurement_source SET fetched_at=$2,snapshot=$3 WHERE id=$1', [
    id,
    fetchedAt,
    traffic,
  ])
  const { token, resource } = await agentConnections.createConnection(app, owner, org, origin, {
    kind: 'api',
    label: 'Live figures',
    customerId: customerA,
    sites: [a],
    rights: { visitors: ['read'] },
    lifetimeDays: null,
    requestId: randomUUID(),
  })
  const reader: Principal = {
    kind: 'api',
    client: '',
    resource,
    digest: digest(token),
    area: 'visitors',
    right: 'read',
    targetSite: a,
    targetCustomer: customerA,
  }
  const state = async () =>
    (
      await admin.query<{ revision: number; pending: boolean; received: boolean; rows: number }>(
        `SELECT b.revision::int, b.resume_at IS NOT NULL AS pending, s.received_at IS NOT NULL AS received,
         (SELECT count(*)::int FROM data.page_behavior WHERE source=b.source) AS rows
       FROM data.connected_tracking b JOIN data.measurement_source s ON s.id=b.source WHERE b.source=$1`,
        [id],
      )
    ).rows[0]
  const calls: string[] = []
  let unavailable = false
  let endDuringRead = false
  let remoteScript: { websiteId: string; proof: string } | null = null
  let inspected = 0
  const sources = websiteSources(app, {
    origin,
    key: randomBytes(32),
    providers: [],
    candidates: () => Promise.resolve([]),
    read: () => assert.fail('unexpected local report'),
    check: (input, expected) => {
      inspected++
      assert.equal(input.target, script.websiteId)
      assert.deepEqual(expected, {
        url: offer.origin + '/api/website-analytics/script',
        proof: script.proof,
      })
      return Promise.resolve('script')
    },
    tracking: async (grant, query) => {
      assert.equal(grant, link)
      calls.push(query.mode)
      if (query.mode === 'check') {
        assert.deepEqual(query, { mode: 'check', source: id, offer })
        return remoteScript && { mode: 'check', ...remoteScript }
      }
      if (query.mode === 'report') return { mode: 'report', data: traffic }
      if (query.mode === 'live') {
        if (unavailable) return null
        if (endDuringRead) assert.equal(await call(owner, 'billing.connect_local_end($1)', [link]), true)
        return { mode: 'live', data: { active: 2, today: visits, last30: 5, latest: [], topPage: null } }
      }
      assert.equal(query.mode, 'changes')
      const { after } = query
      return {
        mode: 'changes',
        data: {
          after,
          next: after + 1,
          more: false,
          receivedAt: fetchedAt,
          rows: [
            { day: Math.floor(fetchedAt / 86400000), event: 'view', target: '', path: '/', count: 1 },
          ],
        },
      }
    },
  })
  // Verification never starts or reassigns a collector, even after a remote reset.
  const check = async () => (await sources.verify(owner, a, { feature: 'monitoring', id })).status
  assert.equal(await check(), 'unavailable')
  remoteScript = { ...script, websiteId: randomUUID() }
  assert.equal(await check(), 'unavailable')
  remoteScript = { ...script, proof: hash('other') }
  assert.equal(await check(), 'unavailable')
  assert.equal(inspected, 0)
  remoteScript = script
  assert.equal(await check(), 'script')
  assert.equal(inspected, 1)
  assert.deepEqual(calls.splice(0), ['check', 'check', 'check', 'check'])

  const live = (actor: Principal) => sources.live(actor, a, { id, fetchedAt, offset: 0 })
  assert.equal((await live(reader)).live?.active, 2)
  assert.deepEqual(calls, ['live'])
  assert.deepEqual(await state(), { revision: 0, pending: false, received: false, rows: 0 })

  // The program's read must not replace the next browser's authorized import.
  assert.equal((await live(owner)).live?.active, 2)
  assert.deepEqual(calls, ['live', 'live', 'changes'])
  assert.deepEqual(await state(), { revision: 1, pending: false, received: true, rows: 1 })

  // The main installation check must also reject the old snippet, even if a
  // traffic report and a previous page view are still available.
  remoteScript = { ...script, proof: hash('changed') }
  const stale = await sources.refresh(owner, a, { feature: 'monitoring', id, automatic: false })
  assert.equal(stale.source?.failure, 'mismatch')
  assert.equal(stale.source?.receivedAt, fetchedAt)
  assert.equal(stale.install, null)
  assert.deepEqual(calls.splice(0), ['live', 'live', 'changes', 'check'])
  remoteScript = script

  // A refusal by the relay cannot replay the last success while local status is still active.
  unavailable = true
  assert.equal((await live(reader)).live, null)
  unavailable = false
  endDuringRead = true
  await assert.rejects(live(reader), { code: 'forbidden' })
  await assert.rejects(live(owner), { code: 'forbidden' })
  await assert.rejects(check(), { code: 'forbidden' })
  assert.deepEqual(calls, ['live', 'live'])
  assert.equal((await admin.query('SELECT FROM data.page_behavior WHERE source=$1', [id])).rowCount, 1)
})
