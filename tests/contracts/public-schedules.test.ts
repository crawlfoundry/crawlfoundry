import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { OperationId } from '@crawlfoundry/contracts/access'
import { PublicStatus, type PublicSchedule } from '@crawlfoundry/contracts/audit'
import { publicInterval, verificationPath } from '@crawlfoundry/contracts/fetch'
import { processAudit } from '@crawlfoundry/core/worker'
import { publicSchedules } from '@crawlfoundry/database'
import { Maintenance } from '@crawlfoundry/database/operator'
import { checkOwnershipFile } from '@crawlfoundry/worker/run'
import { samples } from '@crawlfoundry/worker/sample'
import { featureClient, ok } from '../features.ts'
import { publicSite, publicGoogle } from '../public-https.ts'
import { local } from '../../tools/local.ts'

await test('A finite public audit series requires matching operator and interactive owner approvals', async (suite) => {
  await using handles = new AsyncDisposableStack()
  const google = publicGoogle()
  const t = handles.use(await local({ providers: google.providers, worker: false }))
  const { pg, owner, worker, command, approve, connect, pulse, fileGrant } = await publicSite(
    handles,
    t,
    google,
  )
  const editor = await featureClient(t, 'editor')
  const other = await featureClient(t, 'other')
  const path = 'sources/public-https'
  const read = async () => {
    const { approval } = PublicStatus.parse(await ok(await owner.call(path)))
    assert.ok(approval)
    return approval
  }
  const plan = async (runs = 3): Promise<PublicSchedule> => {
    const { approvalId, version, origin, cadence } = await read()
    assert.ok(cadence)
    return {
      approvalId,
      version,
      origin,
      requestId: randomUUID(),
      cadence,
      pageLimit: 2,
      confirmed: true,
      zone: 'UTC',
      firstAt: (Math.floor(Date.now() / 60_000) + 3) * 60_000,
      runs,
    }
  }
  const schedule = (input: unknown, who = owner) => who.call(path + '/schedule', input)
  const start = ({ approvalId, version, origin }: PublicSchedule) =>
    owner.call(
      path + '/start',
      { approvalId, version, origin, confirmed: true, pageLimit: 2 },
      t.fixture.a,
      { 'Idempotency-Key': randomUUID() },
    )
  const stop = ({ approvalId, version, origin }: PublicSchedule) =>
    owner.call(path + '/revoke', { approvalId, version, origin })
  // Advance only a private slot in this throwaway database. The real timer,
  // owner checks, admission, pg-boss delivery and settlement are unchanged.
  const due = async ({ approvalId }: PublicSchedule, age = 1000) => {
    const result = await pg.query<{ id: string }>(
      `UPDATE jobs.public_https_slot SET planned_at=$2
      WHERE id=(SELECT id FROM jobs.public_https_slot WHERE approval_id=$1 AND state='scheduled' ORDER BY planned_at LIMIT 1)
      RETURNING id`,
      [approvalId, Date.now() - age],
    )
    return OperationId.parse(result.rows[0]?.id)
  }
  const tick = () => publicSchedules.next(t.db)
  const state = async (id: string) =>
    (
      await pg.query<{ state: string; reason: string | null }>(
        'SELECT state,reason FROM jobs.public_https_slot WHERE id=$1',
        [id],
      )
    ).rows[0]
  const waitFor = async (id: string, expected: string) => {
    const end = Date.now() + 14000
    while ((await state(id))?.state !== expected) {
      assert.ok(Date.now() < end, JSON.stringify(await state(id)))
      await delay(100)
    }
  }
  for (const [cadence, minutes] of [
    ['daily', 10081],
    ['weekly', 40321],
    ['daily', 1440],
    ['hourly', 1441],
    ['monthly', 10080],
  ] as const)
    assert.equal(Maintenance.safeParse({ ...command, cadence, minutes }).success, false)
  const grant = await fileGrant('daily')
  const input = await plan(5)
  await suite.test(
    'no implicit recurrence, cross-tenant access or conversion to one-off runs',
    async () => {
      assert.equal((await start(input)).status, 409)
      await pulse({ ...grant.profile, cadence: 'weekly' })
      assert.equal((await read()).state, 'offline')
      assert.equal((await schedule(input)).status, 409)
      await pulse(grant.profile)
      for (const invalid of [
        { confirmed: false },
        { pageLimit: 26 },
        { runs: 1 },
        { runs: 8 },
        { zone: 'Europe/Berlin' },
        { firstAt: input.firstAt + 1 },
        { packageId: randomUUID() },
      ])
        assert.equal((await schedule({ ...input, ...invalid })).status, 400)
      for (const conflict of [
        { cadence: 'weekly' },
        { approvalId: randomUUID() },
        { firstAt: input.firstAt + 6 * publicInterval.daily },
        { firstAt: input.firstAt - 10 * 60_000 },
      ])
        assert.equal((await schedule({ ...input, ...conflict })).status, 409)
      assert.ok((await schedule(input, editor)).status >= 400)
      assert.equal((await schedule(input, other)).status, 404)
      assert.deepEqual(grant.received, [])
      const responses = await Promise.all([schedule(input), schedule(input)])
      assert.deepEqual(
        responses.map((r) => r.status),
        [200, 200],
      )
      assert.equal((await schedule({ ...input, pageLimit: 1 })).status, 409)
      assert.equal((await schedule({ ...input, requestId: randomUUID() })).status, 409)
      const snapshot = await read()
      assert.deepEqual(
        snapshot.schedule?.slots.map((s) => s.plannedAt),
        Array.from({ length: 5 }, (_, i) => input.firstAt + i * publicInterval.daily),
      )
      assert.equal(snapshot.schedule?.scope, undefined)
      assert.equal(snapshot.schedule?.sitemap, undefined)
      assert.ok(!JSON.stringify(snapshot).includes(grant.contents.file))
      assert.equal(
        (
          await pg.query('SELECT FROM jobs.operation WHERE public_https_approval_id=$1', [
            input.approvalId,
          ])
        ).rowCount,
        0,
      )
    },
  )
  await suite.test(
    'missed slots stay missed and a real file check admits once, holds limits, publishes and settles',
    async () => {
      await pg.query(
        `INSERT INTO billing.budget(id,kind,subject,unit,period,maximum)
        VALUES(gen_random_uuid(),'organization',$1,'cents','daily',0)
        ON CONFLICT(kind,subject,unit,period) DO UPDATE SET maximum=0`,
        [t.fixture.org],
      )
      const missed = await due(input, 360000)
      await tick()
      assert.equal((await state(missed))?.state, 'missed')
      assert.deepEqual(grant.received, [])
      const id = await due(input)
      await Promise.all([tick(), tick()])
      assert.equal((await state(id))?.state, 'checking')
      const verify = () =>
        checkOwnershipFile(worker, grant.profile, AbortSignal.timeout(18000), grant.fetch)
      await Promise.all([verify(), verify()])
      assert.deepEqual(grant.received, ['/robots.txt', verificationPath])
      await Promise.all([tick(), tick()])
      assert.equal((await state(id))?.state, 'queued')
      // The same series before the file option kept the original slot input.
      const legacy = await pg.query(
        `SELECT jobs.slot_input(jsonb_populate_record(NULL::app.public_https_schedule,
          to_jsonb(p)||'{"assets":false}'::jsonb)) AS input
         FROM app.public_https_schedule p WHERE approval_id=$1`,
        [input.approvalId],
      )
      assert.deepEqual(legacy.rows, [{ input: { mode: 'http', pageLimit: 2 } }])
      assert.deepEqual((await pg.query('SELECT input FROM jobs.operation WHERE id=$1', [id])).rows, [
        { input: { mode: 'http', pageLimit: 2, assets: true } },
      ])
      assert.equal(
        (await pg.query("SELECT FROM pgboss.job WHERE name='audit-v1' AND id=$1", [id])).rowCount,
        1,
      )
      assert.ok(
        (await pg.query('SELECT FROM billing.hold WHERE operation_id=$1 AND NOT settled', [id]))
          .rowCount,
      )
      const capacity = await due(input)
      await tick()
      assert.equal((await state(capacity))?.reason, 'capacity')
      await processAudit(worker, samples(undefined, grant.fetch), id)
      assert.equal(
        (await pg.query('SELECT FROM billing.hold WHERE operation_id=$1 AND NOT settled', [id]))
          .rowCount,
        0,
      )
      assert.ok((await read()).schedule?.slots.some((s) => s.state === 'completed'))
      // Rule set 13: the desktop sample of the homepage passes the same gateway.
      assert.deepEqual(grant.received, ['/robots.txt', verificationPath, '/robots.txt', '/', '/'])
      grant.contents.file = 'f'.repeat(64)
      const mismatch = await due(input)
      await tick()
      await verify()
      assert.equal((await state(mismatch))?.reason, 'proof')
      const final = await read()
      assert.equal(final.state, 'revoked')
      assert.equal(final.schedule?.slots.at(-1)?.state, 'stopped')
      assert.equal((await schedule(input)).status, 409)
    },
  )
  await suite.test(
    'revocation interrupts a pending proof without a follow-up fetch and cannot restore a stopped series',
    async () => {
      const replacement = await fileGrant('weekly')
      const next = await plan(4)
      assert.equal((await schedule({ ...next, runs: 5 })).status, 409)
      assert.equal((await schedule(next)).status, 200)
      const id = await due(next)
      await tick()
      assert.equal((await state(id))?.state, 'checking')
      await ok(await stop(next))
      await checkOwnershipFile(
        worker,
        replacement.profile,
        AbortSignal.timeout(10000),
        replacement.fetch,
      )
      await pulse(replacement.profile)
      assert.deepEqual(replacement.received, [])
      assert.ok((await read()).schedule?.slots.every((s) => s.state === 'stopped'))
      assert.equal((await schedule(next)).status, 409)
      const single = await fileGrant()
      assert.equal(
        (
          await schedule({
            ...next,
            approvalId: single.profile.approvalId,
            version: (await read()).version,
          })
        ).status,
        409,
      )
      assert.equal((await read()).cadence, undefined)
    },
  )
  await suite.test(
    'a stopped grant blocks queued work, releases its holds and retains existing reports',
    async () => {
      const current = await fileGrant('daily')
      const next = await plan()
      assert.equal((await schedule(next)).status, 200)
      const id = await due(next)
      await tick()
      await checkOwnershipFile(worker, current.profile, AbortSignal.timeout(18000), current.fetch)
      await tick()
      assert.equal((await state(id))?.state, 'queued')
      await ok(await stop(next))
      await processAudit(worker, samples(undefined, current.fetch), id)
      assert.deepEqual(current.received, ['/robots.txt', verificationPath])
      assert.equal((await pg.query('SELECT FROM data.audit WHERE operation_id=$1', [id])).rowCount, 0)
      assert.equal(
        (await pg.query('SELECT FROM billing.hold WHERE operation_id=$1 AND NOT settled', [id]))
          .rowCount,
        0,
      )
      assert.ok(
        (await owner.dashboard()).sites.find((s) => s.workspaceId === t.fixture.a)?.latest?.publicHttps,
      )
    },
  )
  await suite.test(
    'a series keeps its own confirmed paths and sitemap choice for every slot',
    async () => {
      const current = await fileGrant('daily')
      const scope = { maxDepth: 2, include: ['/blog'], exclude: ['/blog/archiv'] }
      const next = { ...(await plan(2)), pageLimit: 3, scope, sitemap: true as const }
      for (const invalid of [
        { render: true },
        { packageId: randomUUID() },
        { pageLimit: 1 },
        { scope: {} },
        { scope: { include: ['blog'] } },
        { scope: { include: Array.from({ length: 51 }, (_, i) => '/x' + i) } },
        { scope: { maxDepth: 25 } },
        { sitemap: false },
      ])
        assert.equal((await schedule({ ...next, ...invalid })).status, 400)
      const responses = await Promise.all([schedule(next), schedule(next)])
      assert.deepEqual(
        responses.map((r) => r.status),
        [200, 200],
      )
      // A replay can neither narrow, widen nor drop the confirmed selection.
      for (const changed of [
        { scope: { ...scope, exclude: ['/blog/alt'] } },
        { scope: { include: ['/blog'] } },
        { scope: undefined },
        { sitemap: undefined },
      ])
        assert.equal((await schedule({ ...next, ...changed })).status, 409)
      const saved = (await read()).schedule
      assert.deepEqual(saved?.scope, scope)
      assert.equal(saved?.sitemap, true)
      assert.equal(saved?.pageLimit, 3)
      await assert.rejects(
        pg.query('UPDATE app.public_https_schedule SET page_limit=1 WHERE approval_id=$1', [
          next.approvalId,
        ]),
        { code: '23514' },
      )
      const id = await due(next)
      await tick()
      await checkOwnershipFile(worker, current.profile, AbortSignal.timeout(18000), current.fetch)
      await tick()
      assert.equal((await state(id))?.state, 'queued')
      assert.deepEqual(
        (
          await pg.query(
            'SELECT input FROM jobs.operation WHERE id=$1 AND public_https_approval_id=$2',
            [id, next.approvalId],
          )
        ).rows,
        [{ input: { mode: 'http', pageLimit: 3, sitemap: true, scope, assets: true } }],
      )
      await processAudit(worker, samples(undefined, current.fetch), id)
      const fetched = current.received.slice(2)
      assert.ok(
        fetched.every(
          (path) =>
            path === '/robots.txt' ||
            path === '/' ||
            path.endsWith('.xml') ||
            (path.startsWith('/blog') && !path.startsWith('/blog/archiv')),
        ),
        JSON.stringify(fetched),
      )
      assert.equal((await pg.query('SELECT FROM data.audit WHERE operation_id=$1', [id])).rowCount, 1)
      assert.ok((await read()).schedule?.slots.some((s) => s.state === 'completed'))
      await ok(await stop(next))
    },
  )
  await suite.test(
    'the server timer requests fresh GSC ownership and never turns a permission failure into a job',
    async () => {
      await connect()
      const profile = await approve('hourly')
      await pulse(profile)
      const request = await plan()
      assert.equal((await schedule(request)).status, 200)
      const calls = () => google.calls.filter((path) => path === '/webmasters/v3/sites').length
      const before = calls()
      const id = await due(request)
      await waitFor(id, 'queued')
      assert.equal(calls(), before + 1)
      await ok(await owner.call('operations/' + id + '/cancel', { confirmed: true }))
      google.proof.owner = false
      const second = await due(request)
      await waitFor(second, 'blocked')
      assert.equal(calls(), before + 2)
      assert.equal((await state(second))?.reason, 'proof')
      assert.equal((await read()).state, 'revoked')
      assert.equal(
        (
          await pg.query('SELECT FROM jobs.operation WHERE public_https_approval_id=$1', [
            request.approvalId,
          ])
        ).rowCount,
        1,
      )
    },
  )
  await suite.test(
    'a membership change between proof and admission terminates the schedule even if restored',
    async () => {
      const current = await fileGrant('daily')
      const next = await plan()
      assert.equal((await schedule(next)).status, 200)
      // Future slots use the explicit standing grant, independent of the short-lived login.
      const signedOut = await pg.query('DELETE FROM auth.session WHERE "userId"=$1', [
        t.fixture.owner.subject,
      ])
      assert.ok(signedOut.rowCount)
      const id = await due(next)
      await tick()
      await pg.query('BEGIN')
      try {
        await pg.query("SELECT pg_advisory_xact_lock(hashtext('cf.public.schedule'))")
        await checkOwnershipFile(worker, current.profile, AbortSignal.timeout(18000), current.fetch)
        assert.equal((await state(id))?.state, 'verified')
        for (const active of [false, true])
          await pg.query('UPDATE app.membership SET active=$1 WHERE organization_id=$2 AND user_id=$3', [
            active,
            t.fixture.org,
            t.fixture.owner.subject,
          ])
        await pg.query('COMMIT')
      } catch (error) {
        await pg.query('ROLLBACK')
        throw error
      }
      await tick()
      assert.equal((await state(id))?.reason, 'authority')
      assert.equal(
        (
          await pg.query('SELECT FROM jobs.operation WHERE public_https_approval_id=$1', [
            next.approvalId,
          ])
        ).rowCount,
        0,
      )
      assert.equal(
        (
          await pg.query("SELECT FROM jobs.public_https_slot WHERE approval_id=$1 AND state='stopped'", [
            next.approvalId,
          ])
        ).rowCount,
        2,
      )
    },
  )
})
