import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { policy } from '@crawlfoundry/core'
import { identity, linkClient } from '@crawlfoundry/core/connect-relay'
import { openDatabase, relayTracking as tracking, connectLinks } from '@crawlfoundry/database'
import type { Interaction } from '@crawlfoundry/contracts/sources'
import { createRelay } from '../../apps/server/src/connect-relay.ts'
import { access, connectCloud, hash, key, refused, role, value } from './connect-link-fixture.ts'

const domain = 'shop.example'
const view: Interaction[] = [{ event: 'view', target: '', count: 1 }]
const click: Interaction[] = [{ event: 'click', target: '/offer', count: 2 }]

await test('managed tracking belongs to one source and one approval of a Connect installation', async (suite) => {
  await using stack = new AsyncDisposableStack()
  const cloud = stack.use(await connectCloud())
  const { admin, epoch, fixture } = cloud
  const db = await openDatabase({
    url: cloud.urls.app,
    role: 'app',
    epoch,
    policy,
    serviceMode: 'cloud',
  })
  stack.defer(() => db.close())
  const app = await role(stack, cloud.urls.app, epoch)
  const worker = await role(stack, cloud.urls.worker, epoch)
  async function pair(
    name: string,
    former?: connectLinks.Caller,
    foreign = false,
    credential = key(name),
  ) {
    const actor = foreign ? fixture.other : fixture.owner
    const organization = foreign ? fixture.foreignOrg : fixture.org
    const installation = former?.installation ?? randomUUID()
    const peer = former?.epoch ?? randomUUID()
    const id = randomUUID()
    const challenge = hash('challenge-' + name)
    const created = await app(undefined, 'billing.connect_pair_open($1)', [
      {
        id,
        installation,
        epoch: peer,
        keyHash: credential.keyHash,
        publicKey: credential.publicKey,
        challenge,
        origin: 'https://installation.example',
        ...(former && { renews: former.link, proof: former.key }),
      },
    ])
    assert.equal(created, 'open')
    const stamp = await access(admin, organization, actor.subject)
    assert.equal(
      await app(actor, "billing.connect_pair_decide($1,$2,$3,$4,true,1000,NULL,'Tracker')", [
        ...stamp,
        id,
      ]),
      'approved',
    )
    const granted = await app<{ id: string }>(undefined, 'billing.connect_pair_collect($1,$2,$3)', [
      id,
      challenge,
      credential.keyHash,
    ])
    return { link: granted.id, installation, key: credential.keyHash, epoch: peer }
  }
  const peerKey = identity()
  const link = await pair('first', undefined, false, peerKey)
  const other = await pair('other', undefined, true)
  const source = randomUUID()
  const site = await tracking.open(db, link, source, domain)
  assert.ok(site && !site.active)
  const { websiteId } = site
  const changes = (after = 0) => tracking.changes(db, link, source, domain, after)
  const collect = (events: Interaction[], path = '/') =>
    tracking.collect(db, websiteId, domain, path, events)
  const queued = (id: string) =>
    value<boolean>(admin, 'EXISTS(SELECT FROM data.relay_tracking_purge WHERE website_id=$1)', [id])
  const status = (action: string) =>
    access(admin, fixture.org, fixture.owner.subject).then((stamp) =>
      app(fixture.owner, 'billing.connect_link_change($1,$2,$3,$4,$5)', [...stamp, link.link, action]),
    )
  const activate = async (caller: connectLinks.Caller, local: string) => {
    const entry = await tracking.open(db, caller, local, domain)
    assert.ok(entry)
    assert.equal(await tracking.activate(db, caller, local, domain, entry.websiteId), true)
    return entry.websiteId
  }

  await suite.test('no public writes before activation and no authority from the hostname', async () => {
    assert.notEqual(websiteId, source)
    assert.deepEqual(await tracking.open(db, link, source, domain), site)
    assert.equal(await tracking.open(db, link, source, 'other.example'), null)
    assert.equal(await tracking.open(db, link, randomUUID(), 'localhost'), null)
    assert.equal(await tracking.lookup(db, link, source, domain), null)
    assert.equal(await changes(), null)
    assert.equal(await tracking.accepts(db, websiteId, domain), false)
    assert.equal(await collect(view), false)
    assert.equal(await tracking.activate(db, link, source, domain, randomUUID()), false)
    assert.equal(await tracking.activate(db, link, source, 'other.example', websiteId), false)
    assert.equal(await tracking.activate(db, other, source, domain, websiteId), false)
    assert.equal(await activate(link, source), websiteId)
    assert.equal(await activate(link, source), websiteId)
    assert.deepEqual(await tracking.open(db, link, source, domain), { websiteId, active: true })
    assert.equal(await tracking.lookup(db, link, source, domain), websiteId)
    assert.equal(await tracking.accepts(db, websiteId, 'other.example'), false)
    assert.equal(await tracking.accepts(db, websiteId, domain), true)
    for (const bad of [
      { key: other.key },
      { epoch: other.epoch },
      { installation: other.installation },
      { link: other.link },
    ]) {
      const wrong = { ...link, ...bad }
      assert.equal(await tracking.open(db, wrong, source, domain), null)
      assert.equal(await tracking.lookup(db, wrong, source, domain), null)
      assert.equal(await tracking.activate(db, wrong, source, domain, websiteId), false)
      assert.equal(await tracking.pause(db, wrong, source, domain, 1, true), false)
      assert.equal(await tracking.close(db, wrong, source), false)
      assert.equal(await tracking.changes(db, wrong, source, domain, 0), null)
    }
    const separate = await activate(other, source)
    assert.notEqual(separate, websiteId)
    assert.equal(await tracking.lookup(db, other, source, domain), separate)
    assert.equal(await tracking.lookup(db, link, source, domain), websiteId)
    await assert.rejects(app(undefined, '(SELECT count(*) FROM data.relay_tracking_site)'), refused)
    await assert.rejects(app(undefined, '(SELECT count(*) FROM data.relay_tracking_purge)'), refused)
    for (const [run, actor] of [
      [app, fixture.owner],
      [worker, undefined],
    ] as const) {
      await assert.rejects(run(actor, 'data.relay_tracking_purge_due()'), refused)
      await assert.rejects(run(actor, 'data.relay_tracking_purged($1)', [websiteId]), refused)
    }
    await assert.rejects(
      worker(undefined, 'data.relay_tracking_accepts($1,$2)', [websiteId, domain]),
      refused,
    )
    assert.equal(
      await app(fixture.owner, 'data.relay_tracking_accepts($1,$2)', [websiteId, domain]),
      false,
    )
  })

  await suite.test(
    'only a view starts collection, concurrent increments return absolute totals',
    async () => {
      assert.equal(await collect(click), false)
      assert.equal(await collect(view, '/login'), false)
      assert.equal(await collect(view, '/p?q=1'), false)
      assert.equal(await collect(view), true)
      const first = await changes()
      assert.ok(first?.receivedAt)
      assert.equal(first.next, 1)
      assert.equal(first.rows.length, 1)
      assert.equal(await collect([{ event: 'click', target: '/', count: 26 }]), false)
      assert.equal(await collect(Array.from({ length: 49 }, () => click[0]!)), false)
      assert.equal(await collect([{ event: 'cell', target: '40', count: 1 }]), false)
      const results = await Promise.all([collect(click), collect([...click, ...click]), collect(click)])
      assert.deepEqual(results, [true, true, true])
      const next = await changes(first.next)
      assert.ok(next)
      assert.deepEqual(
        next.rows.map((r) => [r.event, r.count]),
        [['click', 8]],
      )
      assert.deepEqual(await changes(first.next), next)
      assert.equal(next.next, 4)
      assert.equal((await changes(next.next))?.rows.length, 0)
      assert.equal(await changes(next.next + 1), null)
      assert.equal(await tracking.changes(db, link, source, 'other.example', 0), null)
      assert.equal((await tracking.changes(db, other, source, domain, 0))?.receivedAt, null)
    },
  )

  await suite.test('a full page never skips the rest of the last batch', async () => {
    const before = await changes()
    assert.ok(before)
    const batch = Array.from({ length: 48 }, (_, n): Interaction => ({
      event: 'click',
      target: '/item-' + n,
      count: 1,
    }))
    for (let n = 0; n < 11; n++) assert.equal(await collect(batch, '/list-' + n), true)
    const one = await changes(before.next)
    assert.ok(one?.more)
    assert.equal(one.rows.length, 480)
    assert.equal(one.next, before.next + 10)
    const two = await changes(one.next)
    assert.ok(two && !two.more)
    assert.equal(two.rows.length, 48)
    assert.equal(two.next, one.next + 1)
    assert.equal(new Set([...one.rows, ...two.rows].map((r) => r.path + ' ' + r.target)).size, 528)
    assert.deepEqual(await changes(one.next), two)
  })

  await suite.test('a measurement pause stops both directions and keeps every counter', async () => {
    const before = await changes()
    assert.ok(before?.receivedAt)
    const signing = identity()
    const relay = createRelay({
      config: {
        mode: 'pairing-only',
        identity: signing,
        cloud: 'https://cloud.example',
        nextPublicKey: null,
        tracking: {
          id: randomUUID(),
          epoch,
          origin: 'http://connect-umami:3000',
          publicOrigin: 'https://connect.example',
          location: 'Germany',
          scriptKey: 'a'.repeat(64),
          password: 'b'.repeat(64),
        },
      },
      db,
      store: connectLinks.relayStore(db),
      trackingSend: () => assert.fail('pausing must not contact Umami'),
    })
    const client = linkClient(
      async (path, body) => {
        const response = await relay.app.request(path, { method: 'POST', body: JSON.stringify(body) })
        assert.equal(response.status, 200)
        return { status: 200, body: (await response.json()) as unknown }
      },
      [signing],
      { ...link, key: peerKey },
    )
    const pause = async (version: number, paused: boolean) => {
      const reply = await client.tracking({ mode: 'pause', source, domain, version, paused })
      assert.ok(reply?.mode === 'pause')
      return reply.applied
    }
    assert.equal(await tracking.pause(db, link, source, domain, 0, true), false)
    assert.equal(await tracking.pause(db, link, source, 'other.example', 5, true), false)
    assert.equal(
      await app(fixture.owner, "data.relay_tracking_binding($1,$2,$3,$4,$5,$6,'pause',NULL,5,true)", [
        link.link,
        link.installation,
        link.key,
        link.epoch,
        source,
        domain,
      ]),
      null,
    )
    assert.equal(await pause(2, true), true)
    assert.equal(await pause(2, true), true)
    assert.equal(await pause(2, false), false)
    assert.equal(await pause(1, false), false)
    assert.equal(await tracking.accepts(db, websiteId, domain), false)
    assert.equal(await collect(view), false)
    assert.equal(await collect(click), false)
    assert.equal(await tracking.open(db, link, source, domain), null)
    assert.equal(await tracking.activate(db, link, source, domain, websiteId), false)
    assert.equal(await tracking.lookup(db, link, source, domain), null)
    assert.equal(await changes(), null)
    assert.ok(await tracking.lookup(db, other, source, domain))
    assert.equal(await queued(websiteId), false)
    assert.equal(await pause(3, false), true)
    assert.equal(await pause(3, false), true)
    assert.equal(await pause(2, true), false)
    assert.equal(await tracking.lookup(db, link, source, domain), websiteId)
    assert.equal(await tracking.accepts(db, websiteId, domain), true)
    assert.deepEqual(await changes(), before)
  })

  await suite.test('the payer and the installation can independently turn monitoring off', async () => {
    const before = await changes()
    const neighbor = await tracking.lookup(db, other, source, domain)
    assert.ok(neighbor)
    await admin.query("UPDATE app.organization SET disabled_modules='{monitoring}' WHERE id=$1", [
      fixture.org,
    ])
    assert.equal(await tracking.accepts(db, websiteId, domain), false)
    assert.equal(await tracking.accepts(db, neighbor, domain), true)
    assert.equal(await collect(view), false)
    assert.equal(await tracking.open(db, link, randomUUID(), domain), null)
    assert.equal(await tracking.lookup(db, link, source, domain), null)
    assert.equal(await changes(), null)
    assert.equal(await tracking.pause(db, link, source, domain, 4, true), true)
    await admin.query("UPDATE app.organization SET disabled_modules='{}' WHERE id=$1", [fixture.org])
    assert.equal(await tracking.accepts(db, websiteId, domain), false)
    await admin.query("UPDATE app.installation SET disabled_modules='{monitoring}'")
    assert.equal(await tracking.pause(db, link, source, domain, 5, false), true)
    assert.equal(await tracking.accepts(db, websiteId, domain), false)
    assert.equal(await tracking.accepts(db, neighbor, domain), false)
    assert.equal(await collect(click), false)
    await admin.query("UPDATE app.installation SET disabled_modules='{}'")
    assert.equal(await tracking.accepts(db, websiteId, domain), true)
    assert.deepEqual(await changes(), before)
  })

  await suite.test(
    'expired events are hidden and both sweeps remove bounded batches on a silent site',
    async () => {
      await admin.query(
        `UPDATE data.relay_tracking_event SET day=(billing.now_ms()/86400000)::int-32 WHERE website_id=$1`,
        [websiteId],
      )
      assert.equal((await changes())?.rows.length, 0)
      const count = () =>
        value<number>(admin, 'count(*)::int FROM data.relay_tracking_event WHERE website_id=$1', [
          websiteId,
        ])
      const before = await count()
      assert.ok(before > 0)
      await admin.query(
        `INSERT INTO data.relay_tracking_event(website_id,day,path,event,target,count,revision)
          SELECT $1,(billing.now_ms()/86400000)::int-33,'/old-'||n,'view','',1,1 FROM generate_series(1,20000) n`,
        [websiteId],
      )
      assert.deepEqual(await tracking.purgeDue(db), [])
      assert.equal(await count(), before)
      await worker(undefined, 'billing.connect_links_sweep()')
      assert.equal(await count(), 0)
    },
  )

  await suite.test(
    'the purge leases exact site IDs and retries only missing acknowledgements',
    async () => {
      const neighbor = await tracking.lookup(db, other, source, domain)
      assert.ok(neighbor && neighbor !== websiteId)
      const start = await value<number>(admin, 'billing.now_ms()::float8')
      const ids: string[] = []
      for (const active of [false, true]) {
        for (const erase of [false, true]) {
          const local = randomUUID()
          const pending = await tracking.open(db, link, local, domain)
          assert.ok(pending)
          const id = pending.websiteId
          if (active) assert.equal(await activate(link, local), id)
          if (erase) {
            await admin.query('DELETE FROM data.relay_tracking_site WHERE website_id=$1', [id])
          } else {
            assert.equal(await tracking.close(db, link, local), true)
            assert.equal(await tracking.close(db, link, local), true)
          }
          ids.push(id)
        }
      }
      const fifth = randomUUID()
      ids.push(await activate(other, fifth))
      assert.equal(await tracking.close(db, other, fifth), true)
      assert.equal(await queued(websiteId), false)
      assert.equal(await queued(neighbor), false)
      assert.equal(await value(admin, 'count(*)::int FROM data.relay_tracking_purge'), 5)
      assert.equal(
        await value(admin, 'min(due_at)>=$1 FROM data.relay_tracking_purge', [start + 300000]),
        true,
      )
      assert.deepEqual(await tracking.purgeDue(db), [])
      await admin.query('UPDATE data.relay_tracking_purge SET due_at=1')
      const attempts = await Promise.all([tracking.purgeDue(db), tracking.purgeDue(db)])
      assert.ok(attempts.every((batch) => batch.length > 0 && batch.length <= 4))
      assert.deepEqual(attempts.flat().sort(), ids.sort())
      assert.deepEqual(await tracking.purgeDue(db), [])
      const [missing, ...done] = ids
      assert.ok(missing)
      for (const id of done) await tracking.purged(db, id)
      await admin.query('UPDATE data.relay_tracking_purge SET due_at=1')
      assert.deepEqual(await tracking.purgeDue(db), [missing])
      await tracking.purged(db, missing)
      await tracking.purged(db, missing)
      assert.equal(await value(admin, 'count(*)::int FROM data.relay_tracking_purge'), 0)
      assert.equal(await tracking.lookup(db, link, source, domain), websiteId)
      assert.equal(await tracking.lookup(db, other, source, domain), neighbor)
    },
  )

  await suite.test('50,000 keys fill the day, a known counter can still change', async () => {
    await admin.query(
      `INSERT INTO data.relay_tracking_event(website_id,day,path,event,target,count,revision)
      SELECT $1,(billing.now_ms()/86400000)::int,'/page-'||n,'view','',1,20+n FROM generate_series(1,50000) n`,
      [websiteId],
    )
    await admin.query('UPDATE data.relay_tracking_site SET revision=50020 WHERE website_id=$1', [
      websiteId,
    ])
    assert.equal(await collect(view, '/another'), true)
    assert.equal(await collect(view, '/page-1'), true)
    assert.deepEqual(
      (await changes(50020))?.rows.map((r) => [r.path, r.count]),
      [['/page-1', 2]],
    )
    assert.equal(
      await value(admin, 'count(*)::int FROM data.relay_tracking_event WHERE website_id=$1', [
        websiteId,
      ]),
      50000,
    )
  })

  await suite.test('a close wins even before open, and after a delayed activation', async () => {
    const reserved = randomUUID()
    assert.equal(await tracking.close(db, link, reserved), true)
    assert.equal(await tracking.close(db, link, reserved), true)
    assert.equal(await tracking.open(db, link, reserved, domain), null)
    const started = randomUUID()
    const waiting = await tracking.open(db, link, started, domain)
    assert.ok(waiting)
    assert.equal(await tracking.close(db, link, started), true)
    assert.equal(await tracking.activate(db, link, started, domain, waiting.websiteId), false)
    assert.equal(await queued(waiting.websiteId), true)
    assert.equal(await tracking.open(db, link, started, domain), null)
    assert.equal(await tracking.close(db, other, source), true)
    assert.equal(await tracking.lookup(db, other, source, domain), null)
    assert.equal(await tracking.lookup(db, link, source, domain), websiteId)
  })

  await suite.test('a pause can overtake start but a resume can never undo close', async () => {
    const reordered = randomUUID()
    assert.equal(await tracking.pause(db, link, reordered, domain, 2, false), true)
    assert.equal(await tracking.pause(db, link, reordered, domain, 1, true), false)
    assert.ok(await tracking.open(db, link, reordered, domain))
    const pending = randomUUID()
    const pause = (version: number, paused: boolean) =>
      tracking.pause(db, link, pending, domain, version, paused)
    assert.equal(await tracking.pause(db, link, pending, 'localhost', 10, true), false)
    assert.equal(await pause(1, true), true)
    assert.equal(await tracking.open(db, link, pending, domain), null)
    assert.equal(await pause(2, false), true)
    const reservation = await tracking.open(db, link, pending, domain)
    assert.ok(reservation && !reservation.active)
    const id = reservation.websiteId
    assert.equal(await pause(3, true), true)
    assert.equal(await tracking.activate(db, link, pending, domain, id), false)
    assert.equal(await queued(id), false)
    assert.equal(await pause(4, false), true)
    assert.equal(await activate(link, pending), id)
    assert.equal(await pause(5, true), true)
    assert.equal(await tracking.close(db, link, pending), true)
    assert.equal(await pause(6, false), false)
    assert.equal(await pause(7, true), false)
    assert.equal(await tracking.open(db, link, pending, domain), null)
    assert.equal(await queued(id), true)
  })

  await suite.test(
    'pause, rotation, copied keys and approval reuse never transfer the website',
    async () => {
      const removed = randomUUID()
      const oldId = await activate(link, removed)
      assert.equal(await tracking.collect(db, oldId, domain, '/', view), true)
      assert.equal(await status('pause'), 'changed')
      assert.equal(await tracking.accepts(db, websiteId, domain), true)
      assert.equal(await collect(view, '/page-1'), true)
      assert.ok(await changes(50021))
      assert.ok(await tracking.open(db, link, randomUUID(), domain))
      for (const bad of [
        { key: other.key },
        { epoch: other.epoch },
        { installation: other.installation },
      ])
        assert.equal(await tracking.close(db, { ...link, ...bad }, source), false)
      assert.equal(await tracking.close(db, link, removed), true)
      assert.equal(await tracking.close(db, link, removed), true)
      await tracking.purgeDue(db)
      assert.equal(await tracking.accepts(db, websiteId, domain), true)
      assert.equal(await status('resume'), 'changed')
      assert.equal(await tracking.accepts(db, oldId, domain), false)
      assert.equal(await tracking.open(db, link, removed, domain), null)
      assert.equal(await tracking.collect(db, oldId, domain, '/', view), false)
      assert.equal(await tracking.changes(db, link, removed, domain, 0), null)
      assert.equal(await tracking.accepts(db, websiteId, domain), true)
      const rotate = (to: string) =>
        app(undefined, 'billing.connect_link_rotate($1,$2,$3,$4)', [
          link.link,
          link.key,
          hash(to),
          key(to).publicKey,
        ])
      assert.equal(await rotate('second'), 'renewed')
      const current = { ...link, key: hash('second') }
      assert.equal(await tracking.lookup(db, current, source, domain), websiteId)
      assert.equal(await queued(websiteId), false)
      assert.equal(await rotate('copy'), 'copied')
      assert.equal(await tracking.accepts(db, websiteId, domain), false)
      assert.equal(await tracking.lookup(db, current, source, domain), null)
      assert.equal(await tracking.close(db, current, source), false)
      const replacement = await pair('new', current)
      assert.equal(replacement.link, link.link)
      assert.equal(await tracking.open(db, replacement, source, domain), null)
      assert.equal(await tracking.lookup(db, replacement, source, domain), null)
      assert.equal(await tracking.accepts(db, websiteId, domain), false)
      assert.equal(await queued(websiteId), true)
      // Reapproval must not wait for the full history to be erased. The old
      // site is unreachable even while its counters are being swept.
      const remaining = () =>
        value<number>(admin, 'count(*)::int FROM data.relay_tracking_event WHERE website_id=$1', [
          websiteId,
        ])
      assert.equal(await remaining(), 50000)
      await admin.query('UPDATE data.relay_tracking_purge SET due_at=1 WHERE website_id=$1', [websiteId])
      await tracking.purged(db, websiteId)
      assert.equal(await queued(websiteId), true)
      for (const n of [30000, 10000, 0]) {
        const due = await tracking.purgeDue(db)
        assert.equal(due.includes(websiteId), n === 0)
        assert.equal(await remaining(), n)
        assert.equal(await tracking.accepts(db, websiteId, domain), false)
      }
      await tracking.purged(db, websiteId)
      assert.equal(await queued(websiteId), false)
      assert.equal(await tracking.open(db, link, randomUUID(), domain), null)
      const fresh = randomUUID()
      const siteId = await activate(replacement, fresh)
      const restored = { ...replacement, epoch: randomUUID() }
      assert.equal(
        await app(undefined, 'billing.connect_link_seen($1,$2,$3,false)', [
          restored.link,
          restored.key,
          restored.epoch,
        ]),
        'restored',
      )
      assert.equal(await tracking.lookup(db, restored, fresh, domain), null)
      assert.equal(await tracking.lookup(db, replacement, fresh, domain), siteId)
      assert.equal(await tracking.accepts(db, siteId, domain), true)
      assert.equal(await queued(siteId), false)
      assert.equal(
        await app(undefined, 'billing.connect_link_seen($1,$2,$3,true)', [
          restored.link,
          restored.key,
          restored.epoch,
        ]),
        'active',
      )
      assert.equal(await tracking.accepts(db, siteId, domain), false)
      assert.equal(await queued(siteId), true)
      assert.equal(await tracking.open(db, restored, fresh, domain), null)
      const last = randomUUID()
      const id = await activate(restored, last)
      assert.equal(
        await app(undefined, 'billing.connect_link_leave($1,$2)', [restored.link, restored.key]),
        'changed',
      )
      assert.equal(await tracking.accepts(db, id, domain), false)
      assert.equal(await queued(id), true)
      assert.equal(await tracking.lookup(db, restored, last, domain), null)
    },
  )
})
