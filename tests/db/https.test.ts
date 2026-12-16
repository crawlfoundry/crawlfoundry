import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { CrawlData } from '@crawlfoundry/contracts/evidence'
import { dashboard, getOperation, policy, startAudit } from '@crawlfoundry/core'
import { complete, prepare, processAudit } from '@crawlfoundry/core/worker'
import { installation, openDatabase, work } from '@crawlfoundry/database'
import { maintain, Maintenance } from '@crawlfoundry/database/operator'
import { samples } from '@crawlfoundry/worker/sample'
import { setup } from '../setup.ts'

await test('HTTPS grant belongs to the exact isolated site, owner, installation and operation', async (suite) => {
  await using t = await setup()
  const { a, b, c, org, owner, editor, foreignOrg } = t.fixture
  const worker = await t.worker()
  await using handles = new AsyncDisposableStack()
  handles.defer(() => worker.close())
  const { admin } = t
  const command = {
    action: 'approve-https-lab',
    email: 'owner@demo.example',
    workspace: a,
    organization: org,
    origin: 'https://garten.example',
    slot: 4,
    minutes: 60,
    confirmed: true,
  } as const
  const call = (cmd: Parameters<typeof maintain>[2]) => maintain(t.urls.migrate, t.epoch, cmd)
  const approve = async () => {
    const result = await call(command)
    assert.ok('profile' in result)
    return result
  }
  const revoke = (approvalId: string) =>
    ({
      action: 'revoke-https-lab',
      organization: org,
      workspace: a,
      email: command.email,
      approvalId,
    }) as const
  const start = () => startAudit(t.app, editor, a, randomUUID(), { mode: 'http', pageLimit: 25 })
  const unavailable = () => assert.rejects(start(), { code: 'unavailable' })
  const website = async () =>
    (await dashboard(t.app, editor)).sites.find((site) => site.workspaceId === a)

  await suite.test(
    'the operator must also own this organization and confirm a configured lab origin',
    async () => {
      await assert.rejects(approve())
      await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
      await assert.rejects(approve())
      await admin.query('UPDATE app.workspace SET offline=true WHERE id=$1', [a])
      for (const invalid of [
        { confirmed: false },
        { slot: 32 },
        { minutes: 0 },
        { minutes: 1441 },
        { origin: 'http://garten.example' },
        { origin: 'https://garten.example/' },
        { origin: 'https://site.example.org' },
        { origin: 'https://127.0.0.1' },
        { origin: 'https://user@garten.example' },
        { origin: 'https://garten.example:443' },
      ])
        assert.equal(Maintenance.safeParse({ ...command, ...invalid }).success, false)
      for (const invalid of [
        { workspace: b },
        { workspace: c },
        { organization: foreignOrg },
        { origin: 'https://radhaus.example' },
        { email: 'editor@demo.example' },
      ])
        await assert.rejects(call({ ...command, ...invalid }))
      await assert.rejects(maintain(t.urls.migrate, randomUUID(), command))
      assert.equal((await admin.query('SELECT FROM app.https_approval')).rowCount, 0)
      await assert.rejects(worker.process((tx) => tx.execute(sql`SELECT * FROM app.https_approval`)))
      await assert.rejects(t.app.read(owner, (tx) => tx.execute(sql`SELECT * FROM app.https_approval`)))
    },
  )

  const { profile, version } = await approve()
  assert.equal(version, 1)
  await suite.test(
    'a preview, stale, wrong-site or modified browser profile cannot start a crawl',
    async () => {
      await unavailable()
      await installation.heartbeat(worker, true, true)
      await unavailable()
      for (const changed of [
        { approvalId: randomUUID() },
        { workspaceId: b },
        { organizationId: foreignOrg },
        { slot: 3 },
        { origin: 'https://radhaus.example' },
        { expiresAt: profile.expiresAt + 1 },
      ]) {
        await installation.heartbeat(worker, true, { ...profile, ...changed })
        await unavailable()
      }
      await installation.heartbeat(worker, true, profile)
      assert.equal((await website())?.httpReady, true)
      assert.ok(!JSON.stringify(await dashboard(t.app, owner)).includes(profile.approvalId))
      await admin.query('UPDATE app.https_approval SET seen=1 WHERE id=$1', [profile.approvalId])
      await unavailable()
      await installation.heartbeat(worker, true, profile)
      await installation.heartbeat(worker, false)
      await unavailable()
      await installation.heartbeat(worker, true, profile)
      await assert.rejects(
        startAudit(t.app, editor, a, randomUUID(), { mode: 'http', pageLimit: 101 }),
        {
          name: 'ZodError',
        },
      )
      await assert.rejects(admin.query('UPDATE app.https_approval SET expires_at=expires_at+1'))
    },
  )

  const pending = await start()
  const next = await approve()
  assert.equal(next.version, version + 1)
  assert.notEqual(next.profile.approvalId, profile.approvalId)
  await suite.test(
    'renewal cannot transfer a queued job or let a stale operator revoke its successor',
    async () => {
      await assert.rejects(call(revoke(profile.approvalId)))
      await installation.heartbeat(worker, true, profile)
      await unavailable()
      await installation.heartbeat(worker, true, next.profile)
      let fetched = false
      await processAudit(
        worker,
        samples(undefined, () => {
          fetched = true
          return Promise.resolve({ ok: false, reason: 'denied' })
        }),
        pending.operationId,
      )
      assert.equal(fetched, false)
      assert.equal((await getOperation(t.app, editor, a, pending.operationId)).reason, 'access_changed')
    },
  )

  await suite.test(
    'revocation after receipt blocks lease renewal and publication, and restores HTML import',
    async () => {
      const { operationId } = await start()
      const lease = await work.claim(worker, operationId, Date.now())
      assert.ok(lease)
      const step = await prepare(worker, lease, Date.now())
      assert.ok(step?.action === 'run')
      assert.equal(step.target.approvalId, next.profile.approvalId)
      const source = samples(undefined, ({ path, binding }) => {
        assert.deepEqual(binding, {
          approvalId: next.profile.approvalId,
          workspaceId: a,
          organizationId: org,
        })
        return Promise.resolve({ ok: true, status: 200, path, html: '<h1>Test</h1>', redirects: 0 })
      })
      const receipt = await source.run(
        step.effectId,
        step.input,
        new AbortController().signal,
        step.target,
        () => work.renew(worker, lease),
      )
      assert.ok(receipt && 'details' in receipt && receipt.details)
      // The service can become unavailable between finishing the job and committing it.
      // A late failure must roll back both the report and its settlement.
      let staged = false
      await assert.rejects(
        work.locked(worker, lease, async (tx, job) => {
          await work.publish(
            tx,
            lease,
            job,
            Date.now(),
            receipt.metrics,
            receipt.id,
            0,
            CrawlData.parse(receipt.details),
          )
          staged = true
          await tx.execute(sql`SELECT app.mark_https(NULL::jsonb)`)
        }),
        { code: 'forbidden' },
      )
      assert.equal(staged, true)
      assert.equal((await admin.query('SELECT FROM data.audit')).rowCount, 0)
      const withdrawal = revoke(next.profile.approvalId)
      await assert.rejects(call({ ...withdrawal, workspace: b }))
      await assert.rejects(call({ ...withdrawal, organization: foreignOrg }))
      await assert.rejects(call({ ...withdrawal, email: 'editor@demo.example' }))
      assert.equal(await work.renew(worker, lease), true)
      assert.deepEqual(await call(withdrawal), { revoked: true })
      await installation.heartbeat(worker, true, next.profile)
      assert.equal(await work.renew(worker, lease), false)
      await complete(worker, lease, Date.now(), receipt)
      const job = await getOperation(t.app, editor, a, operationId)
      assert.equal(job.reason, 'access_changed')
      assert.equal(job.auditId, null)
      assert.equal((await website())?.offline, true)
      assert.equal((await admin.query('SELECT FROM data.audit')).rowCount, 0)
      assert.equal((await admin.query('SELECT FROM billing.hold WHERE NOT settled')).rowCount, 0)
    },
  )

  await suite.test('owner loss and restoration do not silently reauthorize an editor', async () => {
    const fresh = await approve()
    await installation.heartbeat(worker, true, fresh.profile)
    const paths: string[] = []
    const { operationId } = await start()
    await processAudit(
      worker,
      samples(undefined, async ({ path }) => {
        paths.push(path)
        await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [owner.subject])
        return { ok: true, status: 200, path, html: '<a href="/news">More</a>', redirects: 0 }
      }),
      operationId,
    )
    assert.deepEqual(paths, ['/'])
    assert.equal((await getOperation(t.app, editor, a, operationId)).reason, 'access_changed')
    await admin.query('UPDATE app.membership SET active=true WHERE user_id=$1', [owner.subject])
    await installation.heartbeat(worker, true, fresh.profile)
    await unavailable()
  })

  await suite.test(
    'expiry is evaluated against database time even with a recent heartbeat',
    async () => {
      const fresh = await approve()
      // Model an already expired immutable approval without advancing clocks or waiting a minute.
      await admin.query(
        `WITH instant AS (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms)
       INSERT INTO app.https_approval(workspace_id,organization_id,epoch,actor,membership,member_revision,
         version,origin,slot,approved_at,expires_at,seen)
       SELECT workspace_id,organization_id,epoch,actor,membership,member_revision,version+1,origin,slot,
         t.ms-60001,t.ms-1,t.ms
       FROM app.https_approval CROSS JOIN instant t WHERE id=$1`,
        [fresh.profile.approvalId],
      )
      await unavailable()
      assert.equal((await website())?.httpReady, false)
    },
  )

  await suite.test('a matching profile cannot travel to a new installation epoch', async () => {
    const fresh = await approve()
    await installation.heartbeat(worker, true, fresh.profile)
    assert.equal((await website())?.httpReady, true)
    // Retain every other credential deliberately to isolate the epoch check.
    const epoch = randomUUID()
    await admin.query('UPDATE app.installation SET epoch=$1', [epoch])
    const restored = await openDatabase({ url: t.urls.app, role: 'app', epoch, policy })
    handles.defer(() => restored.close())
    const current = await openDatabase({ url: t.urls.worker, role: 'worker', epoch, policy })
    handles.defer(() => current.close())
    await installation.heartbeat(current, true, fresh.profile)
    await assert.rejects(
      startAudit(restored, editor, a, randomUUID(), { mode: 'http', pageLimit: 25 }),
      { code: 'unavailable' },
    )
  })
})
