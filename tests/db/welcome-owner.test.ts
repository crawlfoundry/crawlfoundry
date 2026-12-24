import assert from 'node:assert/strict'
import { recoveryReview } from '../recovery-review.ts'
import { randomUUID } from 'node:crypto'
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from 'pg'
import { Challenge, Consent } from '@crawlfoundry/contracts/connect'
import { connectAction } from '@crawlfoundry/core'
import { hashPassword } from '@crawlfoundry/server/auth'
import { connectRoutes } from '../../apps/server/src/routes/connect-test.ts'
import { recoveryProofs } from '../../deploy/recovery-roles.ts'
import { reviewWelcomeOwner } from '../../deploy/welcome-owner.ts'
import { root, secret } from '../../tools/postgres.ts'
import { installation, profile } from '../connect-installation.ts'
import { connectSettings } from '../connect-profile.ts'

await test('one reviewed Cloud owner across independent Connect installations, renewal and restore', async () => {
  await using resources = new AsyncDisposableStack()
  const cloud = await installation(resources, 'cloud', secret())
  const relay = await installation(resources, 'connect-cloud', secret())
  const local = await installation(resources, 'connect-local', secret())
  for (const instance of [cloud, relay, local])
    await instance.sql.query('UPDATE app.installation SET operator_id=$1', [
      instance.fixture.owner.subject,
    ])
  const { owner, org, other, foreignOrg } = cloud.fixture
  const email = 'owner@demo.example'
  assert.equal(
    new Set([owner.subject, relay.fixture.owner.subject, local.fixture.owner.subject]).size,
    3,
  )
  const settings = connectSettings(relay.fixture.org)
  const server = profile({ ...settings.relay, epoch: relay.epoch }, () =>
    assert.fail('Unexpected supplier request'),
  )
  assert.ok(server.side === 'cloud')
  const routes = connectRoutes({ db: relay.db, actor: () => Promise.resolve(relay.admin) }, server)
  const peer = profile(
    { ...settings.client, epoch: local.epoch, organizationId: local.fixture.org },
    async (req) => {
      const response = await routes.request(req.url, {
        method: 'POST',
        headers: req.headers ?? {},
        body: req.body ?? '',
      })
      assert.ok(response.ok)
      return response.text()
    },
  )
  assert.ok(peer.side === 'local')
  const challenge = Challenge.parse(
    await connectAction(local.db, local.admin, local.fixture.org, peer, { action: 'begin' }),
  )
  const terms = Consent.parse({ ...challenge, dailyLimit: 5 })
  await connectAction(relay.db, relay.admin, relay.fixture.org, server, {
    action: 'approve',
    terms,
    confirmed: true,
  })

  const home = await mkdtemp(join(root, '.agent-work/staging/welcome-'))
  resources.defer(() => rmdir(home))
  const file = join(home, 'consent')
  await writeFile(file, randomUUID())
  resources.defer(() => unlink(file))
  const options = {
    home,
    'relay-home': join(home, 'relay'),
    'local-home': join(home, 'local'),
    email,
    organization: org,
    grant: terms.id,
  }
  const operator = (target: Pick<typeof cloud, 'call'>, extra: object = {}, parallel = false) =>
    reviewWelcomeOwner({ ...options, ...extra }, async (path, cmd) => {
      if (cmd.action === 'welcome-peer') {
        const instance = path === options['relay-home'] ? relay : local
        return instance.call({ ...cmd, organization: instance.fixture.org })
      }
      assert.equal(path, home)
      if (!parallel) return target.call(cmd)
      const [a, b] = await Promise.all([target.call(cmd), target.call(cmd)])
      assert.deepEqual(a, b)
      return a
    })
  await assert.rejects(operator(cloud), /redeemed/)
  await connectAction(local.db, local.admin, local.fixture.org, peer, {
    action: 'activate',
    terms,
    confirmed: true,
  })
  const review = await operator(cloud)
  assert.deepEqual(review, { binding: review.binding, linked: false, emailVerified: true })
  await assert.rejects(
    relay.call({
      action: 'welcome-peer',
      side: 'cloud',
      grant: terms.id,
      organization: relay.fixture.foreignOrg,
    }),
    /redeemed/,
  )
  await assert.rejects(operator(relay), /pairing/)
  await assert.rejects(operator(cloud, { organization: foreignOrg }), /owner/)
  await assert.rejects(operator(cloud, { confirm: true }))
  const approve = { binding: review.binding, receipt: [file], confirm: true }
  await assert.rejects(operator(cloud, { ...approve, binding: secret() }), /binding/)
  await assert.rejects(operator(cloud, { ...approve, receipt: [home] }), /written approval/)
  await cloud.sql.query('UPDATE auth.account SET password=NULL WHERE "userId"=$1', [owner.subject])
  await assert.rejects(operator(cloud, approve), /Cloud owner/)
  await cloud.sql.query('UPDATE auth.account SET password=$1 WHERE "userId"=$2', [
    await hashPassword(secret()),
    owner.subject,
  ])
  await cloud.sql.query('UPDATE auth."user" SET "emailVerified"=false WHERE id=$1', [owner.subject])
  assert.equal((await operator(cloud)).emailVerified, false)
  const stale = await cloud.copy()
  const linked = await operator(cloud, approve, true)
  assert.deepEqual(linked, { binding: review.binding, linked: true, emailVerified: false })
  assert.deepEqual(await operator(cloud, approve), linked)
  await assert.rejects(stale.prepare(secret()), /journal mismatch/)

  const db = new Client({ connectionString: cloud.urls.migrate })
  await db.connect()
  try {
    await db.query("UPDATE app.membership SET role='admin' WHERE user_id=$1", [owner.subject])
    await assert.rejects(operator(cloud, approve), /owner/)
    await db.query("UPDATE app.membership SET role='owner' WHERE user_id=$1", [owner.subject])
    await db.query('UPDATE app.installation SET operator_id=$1', [other.subject])
    await assert.rejects(
      operator(cloud, { organization: foreignOrg, email: 'other@demo.example' }),
      /manual review/,
    )
    await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    const mail = 'new@demo.example'
    await db.query('UPDATE auth."user" SET email=$2 WHERE id=$1', [owner.subject, mail])
    await assert.rejects(operator(cloud, approve), /owner/)
    assert.deepEqual(await operator(cloud, { email: mail }), linked)
    await db.query('UPDATE auth."user" SET email=$2 WHERE id=$1', [owner.subject, email])
    await assert.rejects(db.query('DELETE FROM billing.welcome_identity'), { code: '55000' })
    await assert.rejects(db.query('UPDATE billing.welcome_proof SET at=at'), { code: '55000' })
    const restricted = await db.query(`SELECT FROM (VALUES ('cf_worker'),('cf_app'),('cf_auth')) r(name)
      CROSS JOIN (VALUES ('billing.welcome_identity'),('billing.welcome_proof')) t(name)
      WHERE has_table_privilege(r.name,t.name,'SELECT,INSERT,UPDATE,DELETE')`)
    assert.equal(restricted.rowCount, 0)
  } finally {
    await db.end()
  }
  const backupAt = Date.now()
  const lost = await cloud.copy()
  await lost.call({
    action: 'resume',
    email,
    hash: await hashPassword(secret()),
    reconciled: true,
    backupAt,
    ...recoveryProofs(
      { mode: 'manual', review: recoveryReview(lost.epoch, backupAt, owner.subject, org) },
      org,
      owner.subject,
      org + ':' + owner.subject,
    ),
  })
  await assert.rejects(operator(lost), /reconciled source/)
  const successor = await cloud.copy()
  const manualSource = await lost.call({ action: 'recovery-roles', targetEpoch: successor.epoch })
  const checkedSource = await successor.roles()
  assert.notDeepEqual(manualSource, checkedSource.roles)
  await assert.rejects(operator(successor), /paused/)
  const { resume, retire } = await successor.prepare(secret())
  assert.partialDeepStrictEqual(await cloud.call(retire), { retired: true })
  await successor.call(resume)
  await assert.rejects(operator(cloud), /paused/)
  await assert.rejects(operator(successor, approve), /binding/)
  const renewed = await operator(successor)
  assert.equal(renewed.linked, false)
  assert.notEqual(renewed.binding, review.binding)
  const reapprove = { ...approve, binding: renewed.binding }
  await assert.rejects(operator(successor, reapprove), /written approval/)
  await writeFile(file, randomUUID())
  assert.equal((await operator(successor, reapprove)).linked, true)
  await relay.sql.query('UPDATE billing.connect_grant SET revoked_at=$1', [Date.now()])
  await assert.rejects(operator(successor, reapprove), /redeemed/)
  for (const instance of [successor, relay, local]) {
    const state = await instance.sql.query(`SELECT
      (SELECT count(*)::int FROM billing.welcome_identity) AS people,
      (SELECT count(*)::int FROM billing.welcome_proof) AS proofs,
      (SELECT count(*)::int FROM billing.welcome_claim) AS grants,
      (SELECT count(*)::int FROM billing.welcome_campaign) AS campaigns,
      (SELECT count(*)::int FROM billing.ledger_event) AS entries,
      (SELECT count(*)::int FROM billing.wallet WHERE balance<>0 OR reserved<>0) AS balances`)
    const central = instance === successor
    assert.deepEqual(state.rows[0], {
      people: central ? 1 : 0,
      proofs: central ? 2 : 0,
      grants: 0,
      campaigns: 0,
      entries: 0,
      balances: 0,
    })
  }
})
