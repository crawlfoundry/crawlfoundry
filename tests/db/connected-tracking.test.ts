import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import type { Principal } from '@crawlfoundry/database'
import {
  connectedTracking as tracking,
  connectInstallation,
  daily,
  sources,
} from '@crawlfoundry/database'
import type { TrackingChanges } from '@crawlfoundry/contracts/sources'
import {
  closeTracking,
  pauseTracking,
  resumeTracking,
  type TrackingPort,
} from '../../packages/core/src/connected-tracking.ts'
import { moduleCommand, moduleQuery } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'
import { change } from './closure-fixture.ts'
import { access, hash, key, role, value } from './connect-link-fixture.ts'

await test('a managed collector is bound to the approved link, site and customer', async () => {
  await using stack = new AsyncDisposableStack()
  const t = stack.use(await setup())
  const { app, admin } = t
  const { owner, reader, other, org, a, b, c, customerB } = t.fixture
  const worker = await t.worker()
  stack.defer(() => worker.close())
  const call = await role(stack, t.urls.app, t.epoch)
  const link = randomUUID()
  const offer = { domain: 'garten.example', origin: 'https://stats.example', location: 'Germany' }
  const { domain } = offer
  const script = { websiteId: randomUUID(), proof: hash('issued') }
  const grant = (actor: Principal = owner, site = a) =>
    moduleQuery('monitoring', app, actor, site, z.uuid().nullable(), tracking.grant)
  const attach = (id: string, fingerprint = hash(id), actor: Principal = owner, selected = offer) =>
    moduleCommand('monitoring', app, actor, a, (tx, s) =>
      tracking.attach(tx, s, id, fingerprint, link, selected),
    )
  const installed = (id: string, actor: Principal = owner, site = a) =>
    moduleQuery('monitoring', app, actor, site, z.unknown(), (tx, s) => tracking.installed(tx, s, id))
  const detach = (id: string) =>
    moduleCommand('monitoring', app, owner, a, (tx, s) =>
      sources.detach(tx, s, { feature: 'monitoring', id }),
    )
  const route = (id: string) => tracking.route(app, id, a, domain)
  const revision = () => value<number>(admin, 'revision::int FROM app.workspace WHERE id=$1', [a])
  const behavior = (id: string, site = a, actor: Principal = owner) =>
    moduleCommand('monitoring', app, actor, site, (tx, s) => sources.behavior(tx, s, { id, page: null }))
  const events = async (id: string) =>
    (
      await admin.query<{ path: string; count: number }>(
        'SELECT path,count FROM data.page_behavior WHERE source=$1 ORDER BY path',
        [id],
      )
    ).rows

  assert.equal(await grant(), null)
  const context = await app.entry((tx) =>
    tx.execute("SELECT app.config('epoch') AS epoch,app.config('credential') IS NULL AS anonymous"),
  )
  assert.deepEqual(context.rows, [{ epoch: t.epoch, anonymous: true }])
  await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  const installation = randomUUID()
  const approve = async (name: string, id = link, instance = installation) => {
    await call(owner, 'billing.connect_local_store($1,$2)', [
      {
        id,
        installation: instance,
        ...key(name),
        monthlyLimit: 1000,
        payer: 'Studio ' + id.slice(0, 8),
        origin: 'https://relay.example',
      },
      's'.repeat(80),
    ])
    assert.equal(await grant(), null)
    await admin.query(
      `UPDATE billing.connect_local SET status='{"state":"active"}',status_at=billing.now_ms() WHERE grant_id=$1`,
      [id],
    )
  }
  await approve('tracking')
  assert.equal(await call(owner, 'billing.connect_share_set($1,$2,0,1)', [link, org]), 'changed')
  assert.equal(await grant(), link)
  assert.equal(await grant(other, c), null)
  assert.equal(await grant(reader), null)
  await assert.rejects(attach(randomUUID(), hash('refused'), reader))
  await assert.rejects(app.entry((tx) => tx.execute('SELECT * FROM data.connected_tracking')))
  await assert.rejects(worker.process((tx) => tx.execute('DELETE FROM data.connected_tracking_close')))

  // A repeated fingerprint of an ordinary collector cannot opt it into Connect.
  const local = randomUUID()
  assert.equal(
    await moduleCommand('monitoring', app, owner, a, (tx, s) =>
      sources.attach(tx, s, 'monitoring', {
        id: local,
        provider: 'tracking',
        target: local,
        label: domain,
        sealed: null,
        fingerprint: hash(local),
      }),
    ),
    local,
  )
  assert.equal(await attach(local), null)
  assert.equal(await app.entry((tx) => sources.accepts(tx, local, domain)), true)
  const siteTarget = { kind: 'site', target: a }
  await change(t, owner, org, { ...siteTarget, action: 'archive' })
  assert.equal(await app.entry((tx) => sources.accepts(tx, local, domain)), false)
  await change(t, owner, org, { ...siteTarget, action: 'restore' })
  assert.equal(await app.entry((tx) => sources.accepts(tx, local, domain)), true)
  assert.deepEqual((await behavior(local))?.events, [])
  assert.equal(await detach(local), true)
  assert.deepEqual(await tracking.outbox(worker), [])

  const id = randomUUID()
  assert.equal(await attach(id, hash(id), owner, { ...offer, domain: 'radhaus.example' }), null)
  assert.equal(await attach(id), id)
  assert.equal(await attach(id), id)
  assert.equal(await attach(id, hash(id), owner, { ...offer, location: 'Changed' }), null)
  assert.equal(await attach(randomUUID()), null)
  assert.equal(await installed(id, reader), null)
  assert.equal(await installed(id, owner, b), null)
  assert.equal(await installed(id, other, c), null)
  assert.deepEqual(await installed(id), { offer, script: null })
  assert.deepEqual(await route(id), { link, offer, after: 0, script: null })
  assert.equal(await tracking.route(app, id, b, domain), null)
  assert.equal(await tracking.route(worker, id, a, 'radhaus.example'), null)
  assert.equal(await app.entry((tx) => sources.accepts(tx, id, domain)), false)
  assert.equal(
    await app.entry((tx) =>
      sources.collect(tx, id, domain, '/', [{ event: 'view', count: 1, target: '' }]),
    ),
    false,
  )

  const receivedAt = Date.now()
  const row = {
    day: Math.floor(receivedAt / 86400000),
    path: '/start',
    event: 'view',
    target: '',
    count: 3,
  } as const
  const changes: TrackingChanges = { after: 0, next: 1, more: false, receivedAt, rows: [row] }
  const sync = (update: Partial<TrackingChanges> = {}) =>
    tracking.sync(worker, id, a, domain, link, { ...changes, ...update })
  assert.equal(await sync(), false)
  assert.equal(await tracking.install(app, id, a, domain, randomUUID(), script), false)
  assert.equal(await tracking.install(app, id, a, domain, link, script), true)
  assert.equal(await tracking.install(worker, id, a, domain, link, script), true)
  assert.equal(
    await tracking.install(app, id, a, domain, link, { ...script, websiteId: randomUUID() }),
    false,
  )
  assert.equal(
    await tracking.install(app, id, a, domain, link, { ...script, proof: hash('changed') }),
    false,
  )
  assert.deepEqual(await installed(id), { offer, script })
  // Restoring one of two overlapping restrictions does not enable recording.
  // A stale receipt cannot silently resume a more recent pause, or vice versa.
  const decision = (version: number, paused: boolean) => ({
    link,
    source: id,
    domain,
    version,
    paused,
  })
  await admin.query("UPDATE app.organization SET disabled_modules='{monitoring}' WHERE id=$1", [org])
  assert.equal(await route(id), null)
  assert.deepEqual(await tracking.pauses(app), [decision(1, true)])
  await admin.query("UPDATE app.installation SET disabled_modules='{monitoring}'")
  await admin.query("UPDATE app.organization SET disabled_modules='{}' WHERE id=$1", [org])
  assert.deepEqual(await tracking.pauses(worker), [])
  await tracking.applied(worker, link, id, 1)
  assert.equal(await route(id), null)
  await admin.query("UPDATE app.installation SET disabled_modules='{}'")
  assert.deepEqual(await tracking.pauses(worker), [decision(2, false)])
  await change(t, owner, org, { ...siteTarget, action: 'archive' })
  await tracking.applied(app, link, id, 2)
  assert.deepEqual(await tracking.pauses(app), [decision(3, true)])
  await change(t, owner, org, { ...siteTarget, action: 'delete', confirm: domain })
  assert.deepEqual(await tracking.pauses(app), [])
  await change(t, owner, org, { ...siteTarget, action: 'restore' })
  await tracking.applied(app, link, id, 3)
  assert.equal(await route(id), null)
  assert.deepEqual(await tracking.outbox(app, id), [])
  assert.equal(await pauseTracking(app, () => Promise.reject(new Error('offline'))), 1)
  assert.deepEqual(await tracking.pauses(worker), [])
  await admin.query('UPDATE data.connected_tracking SET pause_due=0 WHERE source=$1', [id])
  const calls: unknown[] = []
  await pauseTracking(worker, (grant, query) => {
    calls.push({ link: grant, ...query })
    return Promise.resolve({ mode: 'pause', applied: true })
  })
  assert.deepEqual(calls, [{ mode: 'pause', ...decision(4, false) }])
  assert.deepEqual(await installed(id), { offer, script })
  assert.equal(await tracking.sync(app, id, a, domain, randomUUID(), changes), false)
  assert.equal(await sync({ rows: [row, row] }), false)
  assert.equal(await sync({ rows: [row, { ...row, path: '/other', target: 'ä'.repeat(300) }] }), false)
  assert.equal(
    await sync({ rows: Array.from({ length: 501 }, (_, n) => ({ ...row, path: '/' + n })) }),
    false,
  )
  assert.deepEqual(await events(id), [])
  assert.deepEqual(await route(id), { link, offer, after: 0, script })
  const concurrent = await Promise.all([sync(), tracking.sync(app, id, a, domain, link, changes)])
  assert.deepEqual(concurrent.sort(), [false, true])
  assert.equal(await sync({ after: 1, next: 2, rows: [{ ...row, count: 5 }] }), true)
  assert.equal(await sync(), false)
  assert.deepEqual(await events(id), [{ path: row.path, count: 5 }])
  assert.deepEqual((await behavior(id))?.events, [{ event: 'view', target: '', count: 5 }])
  assert.equal(await behavior(id, b), undefined)
  assert.equal(await behavior(id, c, other), undefined)
  assert.deepEqual(await route(id), { link, offer, after: 2, script })
  const status = await moduleCommand('monitoring', app, owner, a, (tx, s) =>
    sources.status(tx, s, 'monitoring'),
  )
  assert.equal(status?.receivedAt, receivedAt)

  // A restored copy can neither read an old route nor use its pending close.
  await admin.query('UPDATE data.connected_tracking SET epoch=gen_random_uuid() WHERE source=$1', [id])
  assert.equal(await route(id), null)
  assert.equal(await installed(id), null)
  assert.equal(await sync({ after: 2, next: 3 }), false)
  await admin.query('UPDATE data.connected_tracking SET epoch=$2 WHERE source=$1', [id, t.epoch])
  assert.equal(await detach(id), true)
  assert.equal(await attach(id), null)
  assert.equal(await route(id), null)
  assert.deepEqual(await events(id), [])
  await tracking.closed(app, randomUUID(), id)
  assert.deepEqual(await tracking.outbox(worker), [{ link, source: id }])
  await tracking.closed(worker, link, id)
  await tracking.closed(worker, link, id)
  assert.deepEqual(await tracking.outbox(app), [])

  // Two days with 5,000 distinct path totals. Each pass gets at most eight
  // pages and a new process must be able to resume without a foreground tab.
  const many = randomUUID()
  assert.equal(await attach(many), many)
  assert.equal(await tracking.install(app, many, a, domain, link, script), true)
  const second = await t.worker()
  stack.defer(() => second.close())
  let cursor = 0
  for (const day of [row.day - 1, row.day]) {
    const batch = (n: number): TrackingChanges => ({
      receivedAt,
      after: cursor,
      next: cursor + 1,
      more: n < 9,
      rows: Array.from({ length: 500 }, (_, i) => ({
        ...row,
        day,
        path: '/more/' + (n * 500 + i),
        count: 1,
      })),
    })
    assert.equal(await tracking.sync(app, many, a, domain, link, batch(0)), true)
    cursor++
    let page = 1
    const fetchNext: TrackingPort = (grant, query) => {
      assert.equal(grant, link)
      assert.equal(query.mode, 'changes')
      assert.equal(query.source, many)
      assert.equal(query.after, cursor)
      const data = batch(page++)
      cursor++
      return Promise.resolve({ mode: 'changes', data })
    }
    assert.equal((await behavior(many))?.syncing, true)
    const loading = await revision()
    await resumeTracking(worker, fetchNext)
    assert.equal(page, 9)
    assert.equal(await revision(), loading)
    assert.equal((await behavior(many))?.syncing, true)
    assert.equal((await route(many))?.after, cursor)
    await resumeTracking(day === row.day ? app : second, fetchNext)
    assert.equal(page, 10)
    assert.equal(await revision(), loading + 1)
    assert.equal((await behavior(many))?.syncing, undefined)
    assert.deepEqual((await behavior(many))?.events, [
      { event: 'view', target: '', count: day === row.day ? 10000 : 5000 },
    ])
    assert.equal(await tracking.resume(worker), undefined)
  }
  // A refused write with no concurrent advance is a failed sync.
  assert.equal(
    await tracking.sync(app, many, a, domain, link, {
      ...changes,
      after: cursor,
      next: cursor + 1,
      more: true,
    }),
    true,
  )
  cursor++
  await assert.rejects(
    resumeTracking(worker, () =>
      Promise.resolve({
        mode: 'changes',
        data: { ...changes, after: cursor, next: cursor + 1, rows: [row, row] },
      }),
    ),
  )
  assert.equal((await route(many))?.after, cursor)
  assert.equal((await behavior(many))?.syncing, true)
  assert.equal((await behavior(many))?.dailyLimit, undefined)
  await admin.query(
    `INSERT INTO data.page_behavior(source,day,path,event,target,count)
    SELECT $1,$2,'/limit/'||n,'view','',1 FROM generate_series(1,45000) n`,
    [many, row.day],
  )
  assert.equal((await behavior(many))?.dailyLimit, true)
  assert.equal(await detach(many), true)
  await closeTracking(app, () => Promise.reject(new Error('offline')), many)
  assert.deepEqual(await tracking.outbox(worker), [])
  assert.deepEqual(await tracking.outbox(worker, many), [{ link, source: many }])
  await closeTracking(worker, () => Promise.resolve({ mode: 'close', closed: true }), many)
  assert.deepEqual(await tracking.outbox(worker, many), [])

  // Rotating the key of a running installation keeps the source and its cursor.
  const prior = randomUUID()
  assert.equal(await attach(prior), prior)
  assert.equal(await tracking.install(app, prior, a, domain, link, script), true)
  assert.equal(await tracking.sync(app, prior, a, domain, link, changes), true)
  const next = { ...key('rotation'), sealed: 'r'.repeat(80) }
  assert.equal(await connectInstallation.prepareKey(worker, link, next), true)
  assert.equal(await connectInstallation.rotated(worker, link, next.keyHash), true)
  assert.deepEqual(await route(prior), { link, offer, after: 1, script })
  assert.deepEqual(await tracking.outbox(worker), [])

  // A new approval can reuse the payer, grant, installation and both epochs.
  // Neither an old script nor an outstanding read may survive it.
  const stamp = Date.now()
  await admin.query('UPDATE data.measurement_source SET fetched_at=$2,snapshot=$3 WHERE id=$1', [
    prior,
    stamp,
    {
      kind: 'traffic',
      measuredThrough: stamp,
      current: { period: { to: '2026-03-20' } },
      groups: { page: [{ name: row.path, value: 3 }] },
    },
  ])
  const feature = 'monitoring'
  const binding = await value<string>(
    admin,
    'data.period_binding(s) FROM data.measurement_source s WHERE s.id=$1',
    [prior],
  )
  const period = { feature, key: binding, span: 30, refresh: true } as const
  const page = { id: prior, fetchedAt: stamp, page: row.path }
  const schedule = { id: prior, feature } as const
  const dailyState = () =>
    moduleCommand(feature, app, owner, a, (tx, s) => daily.status(tx, s, schedule))
  const reads = await moduleCommand(feature, app, owner, a, async (tx, s) => {
    assert.equal(await daily.change(tx, s, { ...schedule, action: 'enable', version: null }), true)
    const history = await sources.claimPeriod(tx, s, period)
    const vitals = await sources.claimVitals(tx, s, page)
    assert.ok(history && typeof history === 'object')
    assert.ok(vitals && 'lease' in vitals)
    return { history, vitals }
  })
  assert.equal((await dailyState())?.mode, 'on')
  await approve('new-approval')
  assert.equal(await grant(), link)
  assert.equal(await route(prior), null)
  assert.equal(await installed(prior), null)
  assert.equal((await dailyState())?.mode, 'blocked')
  await moduleCommand(feature, app, owner, a, async (tx, s) => {
    const { lease, stamp } = reads.history
    assert.equal(await sources.publishPeriod(tx, s, period, lease, stamp, 'unavailable'), false)
    assert.equal(
      await sources.publishVitals(tx, s, page, reads.vitals.lease, { ok: true, vitals: null }),
      false,
    )
  })
  assert.deepEqual(await events(prior), [{ path: row.path, count: 3 }])
  assert.deepEqual(await tracking.outbox(worker), [{ link, source: prior }])
  assert.equal(await detach(prior), true)
  await tracking.closed(worker, link, prior)

  // A direct erase follows the same cascade as an interactive disconnect.
  const erased = randomUUID()
  assert.equal(await attach(erased), erased)
  await admin.query('DELETE FROM data.measurement_source WHERE id=$1', [erased])
  assert.deepEqual(await tracking.outbox(worker), [{ link, source: erased }])
  await tracking.closed(worker, link, erased)

  const moved = randomUUID()
  assert.equal(await attach(moved), moved)
  assert.equal(await tracking.install(app, moved, a, domain, link, script), true)
  assert.equal(await tracking.sync(app, moved, a, domain, link, changes), true)
  await admin.query("UPDATE app.customer SET name='The next client' WHERE id=$1", [customerB])
  assert.deepEqual(
    await call(owner, 'app.move_customer($1,$2,$3,$4,$5,$5,$6)', [
      ...(await access(admin, org, owner.subject)),
      a,
      customerB,
      {},
    ]),
    { organizationId: org, workspaceId: a },
  )
  assert.deepEqual(await events(moved), [])
  assert.equal(await behavior(moved), undefined)
  assert.equal(await route(moved), null)
  assert.deepEqual(await tracking.outbox(worker), [{ link, source: moved }])
  await tracking.closed(worker, link, moved)

  // Withdrawing the grant stops collection and keeps local history at its site.
  const ended = randomUUID()
  assert.equal(await attach(ended), ended)
  assert.equal(await tracking.install(app, ended, a, domain, link, script), true)
  assert.equal(await tracking.sync(app, ended, a, domain, link, changes), true)
  const connected = await revision()
  assert.equal(await call(owner, 'billing.connect_local_end($1)', [link]), true)
  assert.ok((await revision()) > connected)
  assert.equal(await grant(), null)
  assert.equal(await route(ended), null)
  assert.equal(await installed(ended), null)
  assert.equal(
    await tracking.sync(app, ended, a, domain, link, { ...changes, after: 1, next: 2 }),
    false,
  )
  assert.deepEqual(await events(ended), [{ path: row.path, count: 3 }])
  assert.deepEqual((await behavior(ended))?.events, [{ event: 'view', target: '', count: 3 }])
  assert.deepEqual(await tracking.outbox(worker), [{ link, source: ended }])
  const otherLink = randomUUID()
  await connectInstallation.left(worker, otherLink)
  assert.deepEqual(await tracking.outbox(worker), [{ link, source: ended }])
  // An unrelated pairing must leave both the pending leave and its signing key available.
  const otherInstallation = randomUUID()
  await approve('independent', otherLink, otherInstallation)
  assert.deepEqual(await tracking.outbox(worker), [{ link, source: ended }])
  assert.equal((await connectInstallation.runtime(worker, link))?.leaving, true)
  await connectInstallation.left(worker, link)
  assert.deepEqual(await tracking.outbox(worker), [])
  assert.deepEqual(await events(ended), [{ path: row.path, count: 3 }])
  assert.equal(await detach(ended), true)

  // A different payer approved this same installation. The cloud has already
  // closed its previous grant. The local reports survive the switch.
  const previous = randomUUID()
  assert.equal(await grant(), otherLink)
  assert.equal(
    await moduleCommand('monitoring', app, owner, a, (tx, s) =>
      tracking.attach(tx, s, previous, hash(previous), otherLink, offer),
    ),
    previous,
  )
  assert.equal(await tracking.install(app, previous, a, domain, otherLink, script), true)
  assert.equal(await tracking.sync(app, previous, a, domain, otherLink, changes), true)
  const successor = randomUUID()
  await approve('new-payer', successor, otherInstallation)
  assert.equal(await grant(), successor)
  assert.equal(await route(previous), null)
  assert.equal(await connectInstallation.runtime(worker, otherLink), null)
  assert.deepEqual(await tracking.outbox(worker, previous), [])
  assert.deepEqual((await behavior(previous))?.events, [{ event: 'view', target: '', count: 3 }])
})
