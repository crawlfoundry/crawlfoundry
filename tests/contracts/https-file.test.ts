import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { test } from 'node:test'
import { Accepted, PublicStatus } from '@crawlfoundry/contracts/audit'
import { verificationPath } from '@crawlfoundry/contracts/fetch'
import { processAudit } from '@crawlfoundry/core/worker'
import { samples } from '@crawlfoundry/worker/sample'
import { local } from '../../tools/local.ts'
import { ok, featureClient } from '../features.ts'
import { publicSite } from '../public-https.ts'

await test('A fixed HTTPS ownership file authorizes one operation without Google or analytics', async (suite) => {
  await using handles = new AsyncDisposableStack()
  const t = handles.use(await local({ worker: false }))
  const domain = 'garten.auditfixture'
  const origin = 'https://' + domain
  const { pg, owner, worker, fileGrant, revoke } = await publicSite(handles, t, { domain, origin })
  const path = 'sources/public-https'
  const status = async () => PublicStatus.parse(await ok(await owner.call(path))).approval
  const start = (approvalId: string, version: number, key: string = randomUUID(), who = owner) =>
    who.call(
      path + '/start',
      {
        approvalId,
        origin,
        version,
        pageLimit: 2,
        confirmed: true,
      },
      t.fixture.a,
      { 'Idempotency-Key': key },
    )
  const first = await fileGrant()
  const file = first.contents.file
  const digest = createHash('sha256').update(file).digest('hex')
  assert.match(file, /^[0-9a-f]{64}$/)
  assert.equal((await pg.query('SELECT FROM data.measurement_source')).rowCount, 0)
  assert.equal((await pg.query('SELECT FROM app.google_account')).rowCount, 0)
  const info = await status()
  assert.ok(info)
  assert.equal(info.method, 'file')
  assert.equal(info.property, null)
  assert.ok(!JSON.stringify(info).includes(file) && !JSON.stringify(info).includes(digest))
  await suite.test('the operator must confirm the exact origin, profile and order', async () => {
    assert.ok(
      (await start(info.approvalId, info.version, randomUUID(), await featureClient(t, 'editor')))
        .status >= 400,
    )
    assert.equal((await start(randomUUID(), info.version)).status, 409)
    assert.deepEqual(first.received, [])
    const key = randomUUID()
    const [response] = await Promise.all([start(info.approvalId, info.version, key), first.check()])
    const data: unknown = await response.json()
    assert.equal(response.status, 202, JSON.stringify(data))
    const { operationId } = Accepted.parse(data)
    assert.deepEqual(first.received, ['/robots.txt', verificationPath])
    const replay = await start(info.approvalId, info.version, key)
    assert.equal(replay.status, 202)
    assert.equal(Accepted.parse(await replay.json()).operationId, operationId)
    await processAudit(worker, samples(undefined, first.fetch), operationId)
    // Rule set 13: the desktop sample of the homepage passes the same gateway.
    assert.deepEqual(first.received, ['/robots.txt', verificationPath, '/robots.txt', '/', '/'])
    const dashboard = await owner.dashboard()
    const report = dashboard.sites.find((s) => s.workspaceId === t.fixture.a)?.latest
    assert.ok(report?.publicHttps)
    assert.equal(report.pagesChecked, 1)
    assert.ok(!JSON.stringify(dashboard).includes(file) && !JSON.stringify(dashboard).includes(digest))
    const rows = await pg.query<{ value: string }>(
      'SELECT to_jsonb(g)::text AS value FROM app.public_https_approval g WHERE id=$1',
      [info.approvalId],
    )
    assert.ok(rows.rows[0]?.value.includes(digest) && !rows.rows[0]?.value.includes(file))
  })
  await suite.test(
    'a previous file cannot prove a renewal and mismatch revokes the approval',
    async () => {
      const replacement = await fileGrant()
      assert.notEqual(replacement.contents.file, file)
      replacement.contents.file = file
      const [response] = await Promise.all([
        start(replacement.profile.approvalId, info.version + 1),
        replacement.check(),
      ])
      assert.equal(response.status, 403)
      assert.equal((await status())?.state, 'revoked')
      assert.deepEqual(replacement.received, ['/robots.txt', verificationPath])
    },
  )
  await suite.test(
    'robots denial, a redirect and revocation never allow access to another path',
    async () => {
      const denied = await fileGrant()
      denied.contents.deny = true
      const [blocked] = await Promise.all([
        start(denied.profile.approvalId, info.version + 2),
        denied.check(),
      ])
      assert.equal(blocked.status, 503)
      assert.deepEqual(denied.received, ['/robots.txt'])
      const redirected = await fileGrant()
      redirected.contents.redirect = true
      const [refused] = await Promise.all([
        start(redirected.profile.approvalId, info.version + 3),
        redirected.check(),
      ])
      assert.equal(refused.status, 503)
      assert.deepEqual(redirected.received, ['/robots.txt', verificationPath])
      const withdrawn = await fileGrant()
      // The answer arrives only after the approval was revoked.
      const revoked = Promise.withResolvers<void>()
      withdrawn.contents.robots = revoked.promise
      const pending = start(withdrawn.profile.approvalId, info.version + 4)
      const check = withdrawn.check()
      const end = Date.now() + 4000
      while (!withdrawn.received.length) {
        assert.ok(Date.now() < end)
        await new Promise((r) => setTimeout(r, 25))
      }
      await revoke(withdrawn.profile.approvalId)
      revoked.resolve()
      await check
      assert.equal((await pending).status, 403)
      assert.deepEqual(withdrawn.received, ['/robots.txt'])
      assert.equal(
        (await pg.query('SELECT FROM jobs.operation WHERE public_https_approval_id IS NOT NULL'))
          .rowCount,
        1,
      )
    },
  )
  await suite.test('a free HTTPS confirmation cannot reserve a newly active compute rate', async () => {
    const grant = await fileGrant()
    const approval = await status()
    assert.ok(approval)
    await pg.query('UPDATE billing.wallet SET balance=1000 WHERE organization_id=$1', [t.fixture.org])
    const costs = async () =>
      (
        await pg.query<{
          balance: number
          reserved: number
          events: string
          jobs: string
          lease: string | null
        }>(
          `SELECT balance,reserved,
            (SELECT count(*) FROM billing.ledger_event WHERE organization_id=$1 AND source='audit') AS events,
            (SELECT count(*) FROM jobs.operation WHERE public_https_approval_id=$2) AS jobs,
            (SELECT lease FROM app.public_https_approval WHERE id=$2) AS lease
           FROM billing.wallet WHERE organization_id=$1`,
          [t.fixture.org, approval.approvalId],
        )
      ).rows
    const before = await costs()
    assert.equal(before.length, 1)
    await pg.query('UPDATE billing.compute_price SET active=true WHERE version=1')
    const [rejected] = await Promise.all([start(approval.approvalId, approval.version), grant.check()])
    assert.equal(rejected.status, 409)
    assert.deepEqual(await costs(), before)
    assert.deepEqual(grant.received, ['/robots.txt', verificationPath])
  })
})
