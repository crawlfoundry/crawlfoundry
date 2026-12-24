import assert from 'node:assert/strict'
import { recoveryReview } from '../recovery-review.ts'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { openDatabase, organizations } from '@crawlfoundry/database'
import { maintain, Maintenance } from '@crawlfoundry/database/operator'
import { migrate, restore } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import {
  dashboard,
  issueReader,
  revokeReader,
  organizationService,
  operatorStatus,
  policy,
} from '@crawlfoundry/core'
import type { OrganizationChange } from '@crawlfoundry/contracts/organization'
import { hashPassword, sessions } from '@crawlfoundry/server/auth'
import {
  RoleEvidence,
  organizationProof,
  recoveryProofs,
  preflightRoles,
} from '../../deploy/recovery-roles.ts'
import { secret } from '../../tools/postgres.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'

const email = 'owner@demo.example'
const recipient = 'editor@demo.example'
const origin = 'http://127.0.0.1:3100'

await test('a backup before the first billable intent stays quarantined even after a later reviewed restore', async () => {
  await using pg = await sharedPostgres()
  const source = await testDatabase(pg)
  const { owner, org } = await seed(source.urls.migrate, source.epoch, {
    passwordHash: await hashPassword(secret()),
  })
  const change = async (url: string, run: (db: Client) => Promise<void>) => {
    const db = new Client({ connectionString: url })
    await db.connect()
    try {
      await run(db)
    } finally {
      await db.end()
    }
  }
  await change(source.urls.migrate, async (db) => {
    await db.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  })
  const at = Date.now()
  const old = await pg.create(source.name)
  // Only the discarded installation saw the first dispatch. There is no
  // idempotency key, meter or pending hold in the archive to warn the operator.
  await change(source.urls.migrate, async (db) => {
    await db.query(
      `INSERT INTO app.provider_usage(id,kind,maximum_cents,created_at)
       VALUES(gen_random_uuid(),'openai',1,$1)`,
      [Date.now()],
    )
  })
  const release = async (
    copy: typeof old,
    backupAt: number,
    prior?: ReturnType<typeof recoveryReview>,
  ) => {
    const epoch = await restore(copy.urls.migrate, policy)
    const run = (cmd: Parameters<typeof maintain>[2]) => maintain(copy.urls.migrate, epoch, cmd)
    const resume = {
      action: 'resume',
      email,
      backupAt,
      reconciled: true,
      hash: await hashPassword(secret()),
      ...recoveryProofs({ mode: 'manual' }, org, owner.subject, org + ':' + owner.subject),
    } as const
    await assert.rejects(run(resume), /reconciliation/i)
    const review = recoveryReview(epoch, backupAt, owner.subject, org)
    if (prior) {
      await assert.rejects(run({ ...resume, review: prior }), /reconciliation/i)
      await assert.rejects(run({ ...resume, review: { ...review, id: prior.id } }), /reconciliation/i)
    }
    assert.partialDeepStrictEqual(await run({ action: 'status' }), {
      paused: true,
      installed: false,
      pending: 0,
    })
    await run({ ...resume, review })
    await change(copy.urls.migrate, async (db) => {
      assert.equal((await db.query('SELECT FROM app.provider_usage')).rowCount, 0)
      assert.equal(
        (
          await db.query('SELECT FROM app.system_event WHERE id=$1 AND event=$2 AND target=$3', [
            review.id,
            'restore_reviewed',
            epoch,
          ])
        ).rowCount,
        1,
      )
      assert.equal((await db.query('SELECT FROM app.membership WHERE active')).rowCount, 1)
    })
    return review
  }
  const review = await release(old, at)
  const nextAt = Date.now()
  await release(await pg.create(old.name), nextAt, review)
})

await test('a post-backup transfer keeps the operator separate and releases each current owner exactly once', async () => {
  await using pg = await sharedPostgres()
  const original = await testDatabase(pg)
  const originalPassword = secret()
  const f = await seed(original.urls.migrate, original.epoch, {
    passwordHash: await hashPassword(originalPassword),
  })
  const config = { url: original.urls.app, role: 'app' as const, epoch: original.epoch, policy }
  const create = async () => {
    const db = await openDatabase(config)
    const admin = new Client({ connectionString: original.urls.migrate })
    try {
      await admin.connect()
      await admin.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
      return await organizationService(db, randomBytes(32)).create(f.editor, {
        name: 'Second studio',
        domain: 'second.example',
      })
    } finally {
      await Promise.all([db.close(), admin.end()])
    }
  }
  const second = await create()
  const copy = await pg.create(original.name)
  const url = copy.urls.migrate
  const epoch = await restore(url, policy)
  const roles = async () => {
    const snapshot = RoleEvidence.parse({
      mode: 'source',
      sourceEpoch: original.epoch,
      roles: await maintain(original.urls.migrate, original.epoch, {
        action: 'recovery-roles',
        targetEpoch: epoch,
      }),
    })
    assert.equal(snapshot.mode, 'source')
    return snapshot
  }
  const before = await roles()
  const originalApp = await openDatabase(config)
  try {
    const service = organizationService(originalApp, randomBytes(32))
    const change = async (change: OrganizationChange) => {
      const state = await originalApp.read(f.owner, (tx) => organizations.info(tx, f.org))
      assert.ok(state)
      await service.change({ ...f.owner, expectedAccess: state.accessRevision }, f.org, {
        revision: state.revision,
        change,
      })
    }
    await change({
      action: 'permissions',
      userId: f.editor.subject,
      permission: {
        role: 'admin',
        level: 'manage',
        scope: 'all',
        billing: true,
        targets: [],
      },
    })
    await change({ action: 'transferOwner', userId: f.editor.subject, confirmed: true })
    await operatorStatus(originalApp, f.owner)
    await assert.rejects(operatorStatus(originalApp, f.editor))
    for (const candidate of [email, recipient]) {
      await assert.rejects(
        maintain(original.urls.migrate, original.epoch, {
          action: 'grant',
          email: candidate,
          workspace: f.a,
          client: 'recovery',
          kind: 'api',
          origin,
        }),
        /installation owner/,
      )
      await assert.rejects(
        maintain(original.urls.migrate, original.epoch, {
          action: 'site',
          email: candidate,
          organization: f.org,
          origin: 'http://local.example',
          activate: false,
        }),
        /installation owner/,
      )
    }
    const site = (await dashboard(originalApp, f.editor)).sites.find((s) => s.workspaceId === f.a)
    assert.ok(site)
    const owner = { ...f.editor, expectedAccess: site.accessRevision }
    const reader = await issueReader(
      originalApp,
      owner,
      f.a,
      {
        requestId: randomUUID(),
        client: 'recovery',
        kind: 'api',
        domain: site.domain,
        scope: 'audit:read',
        confirmed: true,
      },
      origin,
    )
    await revokeReader(originalApp, owner, f.a, reader.id)
  } finally {
    await originalApp.close()
  }

  const retire = (fingerprint: string) =>
    maintain(original.urls.migrate, original.epoch, {
      action: 'retire',
      targetEpoch: epoch,
      fingerprint,
    })
  assert.deepEqual(await retire(before.roles.fingerprint), {
    retired: false,
    reason: 'roles_changed',
    targetEpoch: epoch,
    fingerprint: before.roles.fingerprint,
  })
  const current = await roles()
  const call = (cmd: Parameters<typeof maintain>[2]) => maintain(url, epoch, cmd)
  const operatorPassword = secret()
  const resume = {
    action: 'resume',
    email,
    backupAt: Date.now() - 2000,
    reconciled: true,
    hash: await hashPassword(operatorPassword),
    ...recoveryProofs(current),
  } as const
  assert.ok(!Maintenance.safeParse({ ...resume, operatorProof: undefined }).success)
  await assert.rejects(call({ ...resume, email: recipient }), /reconciliation/i)
  await assert.rejects(call({ ...resume, ...recoveryProofs(current, f.org) }), /reconciliation/i)
  await assert.rejects(call({ ...resume, ...recoveryProofs(current, f.foreignOrg) }), /reconciliation/i)
  await assert.rejects(
    call({ ...resume, operatorProof: organizationProof(current, f.org) }),
    /reconciliation/i,
  )
  await assert.rejects(
    call({
      ...resume,
      operatorProof: { userId: f.other.subject, organization: null },
      email: 'other@demo.example',
    }),
    /reconciliation/i,
  )
  const ready = await call({ action: 'preflight', email, ...recoveryProofs(current) })
  assert.deepEqual(
    preflightRoles(current, { email }, () => ready),
    { email, operatorProof: current.roles.operator },
  )
  await retire(current.roles.fingerprint)
  await retire(current.roles.fingerprint)
  await call(resume)
  assert.deepEqual(await call({ action: 'approved', backupAt: resume.backupAt }), { approved: true })
  const admin = new Client({ connectionString: url })
  await admin.connect()
  const recovered = await openDatabase({ url: copy.urls.app, epoch, role: 'app', policy })
  const auth = await sessions(copy.urls.auth, origin, secret(), epoch)
  const login = async (email: string, password: string) => {
    const cookies = await auth.login({ email, password }, new Headers({ origin }))
    const cookie = cookies.map((c) => c.split(';')[0]).join('; ')
    return auth.actor(new Headers({ origin, cookie }))
  }
  try {
    const operator = await login(email, operatorPassword)
    await operatorStatus(recovered, operator)
    const installed = await recovered.read(operator, organizations.directory)
    assert.equal(installed.operator, true)
    assert.deepEqual(installed.organizations, [])
    await assert.rejects(login(recipient, originalPassword))
    const ownerPassword = secret()
    const first = {
      action: 'recover-organization',
      email: recipient,
      organization: f.org,
      reconciled: true,
      ownerProof: organizationProof(current, f.org),
    } as const
    const hash = await hashPassword(ownerPassword)
    await assert.rejects(call({ action: 'reset', email: recipient, hash }), /Missing local identity/)
    await assert.rejects(login(recipient, ownerPassword))
    await assert.rejects(call(first), /new password/)
    await assert.rejects(call({ ...first, hash, email }), /reconciliation/i)
    await assert.rejects(call({ ...first, hash, email: 'missing@demo.example' }))
    await assert.rejects(
      call({ ...first, hash, ownerProof: organizationProof(current, f.foreignOrg) }),
      /reconciliation/i,
    )
    assert.deepEqual(await call({ ...first, hash }), { released: true })
    const actor = await login(recipient, ownerPassword)
    await assert.rejects(operatorStatus(recovered, actor))
    const state = await recovered.read(actor, organizations.directory)
    assert.equal(state.operator, false)
    assert.deepEqual(
      state.organizations.map((o) => [o.organizationId, o.role]),
      [[f.org, 'owner']],
    )
    await assert.rejects(call(first), /awaiting recovery/)
    const next = {
      ...first,
      organization: second.organizationId,
      ownerProof: organizationProof(current, second.organizationId),
    }
    await assert.rejects(call({ ...next, hash: resume.hash }), /new password/)
    assert.equal((await recovered.read(actor, organizations.directory)).organizations.length, 1)
    await call(next)
    await assert.rejects(recovered.read(actor, organizations.directory))
    const renewed = await login(recipient, ownerPassword)
    assert.deepEqual(
      (await recovered.read(renewed, organizations.directory)).organizations
        .map((o) => o.organizationId)
        .sort(),
      [f.org, second.organizationId].sort(),
    )
    assert.equal(
      (await admin.query('SELECT FROM app.membership WHERE active AND user_id<>$1', [f.editor.subject]))
        .rowCount,
      0,
    )
    assert.equal(
      (await admin.query('SELECT FROM app.assignment WHERE user_id=$1', [f.editor.subject])).rowCount,
      0,
    )
    assert.equal((await admin.query('SELECT FROM app.access_grant WHERE NOT revoked')).rowCount, 0)
    assert.equal((await admin.query('SELECT FROM auth."user"')).rowCount, 4)
    for (const candidate of [email, recipient]) {
      await assert.rejects(
        call({
          action: 'erase',
          email: candidate,
          organization: f.org,
          workspace: f.a,
          package: randomUUID(),
          confirmed: true,
        }),
        /installation owner/,
      )
    }
    await call({ action: 'drain' })
    await call({ action: 'restart', policy })
    await operatorStatus(recovered, operator)
  } finally {
    await Promise.all([admin.end(), recovered.close(), auth.close()])
  }
})

await test('an owner who registered after backup blocks even operator-only handoff before retirement', async () => {
  await using pg = await sharedPostgres()
  const source = await testDatabase(pg)
  const f = await seed(source.urls.migrate, source.epoch, { passwordHash: await hashPassword(secret()) })
  const admin = new Client({ connectionString: source.urls.migrate })
  await admin.connect()
  try {
    await admin.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
  } finally {
    await admin.end()
  }
  const copy = await pg.create(source.name)
  const epoch = await restore(copy.urls.migrate, policy)
  const db = await openDatabase({ url: source.urls.app, epoch: source.epoch, role: 'app', policy })
  try {
    const service = organizationService(db, randomBytes(32))
    const current = async () => {
      const state = await db.read(f.owner, (tx) => organizations.info(tx, f.org))
      assert.ok(state)
      return { actor: { ...f.owner, expectedAccess: state.accessRevision }, revision: state.revision }
    }
    const change = async (change: OrganizationChange) => {
      const { actor, revision } = await current()
      return service.change(actor, f.org, { revision, change })
    }
    const next = 'new-owner@demo.example'
    const { invitation } = await change({
      action: 'invite',
      email: next,
      permission: {
        role: 'admin',
        level: 'manage',
        scope: 'all',
        billing: true,
        targets: [],
      },
    })
    assert.ok(invitation)
    await service.register(
      { token: invitation.token, name: 'New owner', password: secret() },
      hashPassword,
    )
    const team = await service.team((await current()).actor, f.org)
    const joined = team.members.find((m) => m.email === next)
    assert.ok(joined)
    await change({ action: 'transferOwner', userId: joined.id, confirmed: true })
    const snapshot = async () =>
      RoleEvidence.parse({
        mode: 'source',
        sourceEpoch: source.epoch,
        roles: await maintain(source.urls.migrate, source.epoch, {
          action: 'recovery-roles',
          targetEpoch: epoch,
        }),
      })
    const roles = await snapshot()
    assert.doesNotThrow(() => organizationProof(roles, f.org))
    const ready = await maintain(copy.urls.migrate, epoch, {
      action: 'preflight',
      email,
      ...recoveryProofs(roles),
    })
    assert.throws(() => preflightRoles(roles, { email }, () => ready), /Current owner unavailable/)
    const restored = await maintain(copy.urls.migrate, epoch, { action: 'status' })
    assert.partialDeepStrictEqual(restored, { installed: false, paused: true, users: 4 })
    await operatorStatus(db, f.owner)
    assert.equal(
      (await service.team((await current()).actor, f.org)).members.find((m) => m.id === joined.id)?.role,
      'owner',
    )
    const deactivate = new Client({ connectionString: source.urls.migrate })
    await deactivate.connect()
    try {
      const suspend = (id: string) =>
        deactivate.query('UPDATE auth.account SET password=NULL WHERE "userId"=$1', [id])
      await suspend(joined.id)
      const held = await snapshot()
      assert.throws(() => organizationProof(held, f.org), /No confirmed current owner/)
      await suspend(f.owner.subject)
      await assert.rejects(snapshot(), /Current operator required/)
    } finally {
      await deactivate.end()
    }
  } finally {
    await db.close()
  }
})

// Exercise the exact quarantine boundary without relying on the Node and
// PostgreSQL clocks rounding the first millisecond after restore identically.
async function reviewAtPause(db: Client, epoch: string, backupAt: number, operator: string) {
  const result = await db.query<{ at: string }>(
    "SELECT at FROM app.system_event WHERE target=$1 AND event='restore_paused'",
    [epoch],
  )
  assert.equal(result.rowCount, 1)
  const through = Number(result.rows[0]!.at)
  return { ...recoveryReview(epoch, backupAt, operator), through, reviewedAt: through }
}

await test('a lost source requires every reviewed erasure before the operator and each owner can resume', async () => {
  await using pg = await sharedPostgres()
  const source = await testDatabase(pg)
  const { urls, epoch } = source
  const f = await seed(urls.migrate, epoch, { passwordHash: secret() })
  const db = new Client({ connectionString: urls.migrate })
  await db.connect()
  const prior = Array.from({ length: 32 }, () => randomBytes(32).toString('hex'))
  let pkg: string
  try {
    await db.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
    await db.query('INSERT INTO app.erasure(digest,erased_at) SELECT unnest($1::text[]),1', [prior])
    const inserted = await db.query<{ id: string }>(
      'INSERT INTO data.work_package(workspace_id,creator,fingerprint,created_at) VALUES ($1,$2,$3,1) RETURNING id',
      [f.a, f.owner.subject, randomUUID()],
    )
    pkg = inserted.rows[0]!.id
  } finally {
    await db.end()
  }
  const backupAt = Date.now()
  const copy = await pg.create(source.name)
  const erased = await maintain(urls.migrate, epoch, {
    action: 'erase',
    workspace: f.a,
    organization: f.org,
    package: pkg,
    email,
    confirmed: true,
  })
  assert.ok('receipt' in erased && typeof erased.receipt === 'string')
  const all = [...prior, erased.receipt]
  const digest = (items: string[]) =>
    createHash('sha256')
      .update([...items].sort().join('\n') + '\n')
      .digest('hex')
  const dest = await restore(copy.urls.migrate, policy)
  const call = (cmd: Parameters<typeof maintain>[2]) => maintain(copy.urls.migrate, dest, cmd)
  const admin = new Client({ connectionString: copy.urls.migrate })
  await admin.connect()
  try {
    const review = {
      ...(await reviewAtPause(admin, dest, backupAt, f.owner.subject)),
      erasureReceiptsSha256: digest(all),
    }
    const operatorProof = { userId: f.owner.subject, organization: null }
    const resume = {
      action: 'resume',
      email,
      backupAt,
      reconciled: true,
      hash: secret(),
      operatorProof,
      review,
    } as const
    const state = async () =>
      (
        await admin.query<{
          paused: boolean
          retained: boolean
          enabled: boolean
          reviewed: boolean
          receipts: number
        }>(
          `SELECT paused, EXISTS(SELECT FROM data.work_package WHERE id=$1) AS retained,
        EXISTS(SELECT FROM app.membership WHERE active) AS enabled,
        EXISTS(SELECT FROM app.system_event WHERE id=$2) AS reviewed,
        (SELECT count(*)::int FROM app.erasure WHERE digest=ANY($3::text[])) AS receipts FROM app.installation`,
          [pkg, review.id, all],
        )
      ).rows[0]!
    await assert.rejects(
      call({ ...resume, review: { ...review, erasureReceiptsSha256: undefined } }),
      /reconciliation/i,
    )
    await assert.rejects(call(resume), /complete erasure list/)
    await assert.rejects(call({ ...resume, erasureReceipts: prior }), /complete erasure list/)
    await assert.rejects(
      call({ ...resume, erasureReceipts: [...prior, secret()] }),
      /complete erasure list/,
    )
    await assert.rejects(
      call({ action: 'replay', email, operatorProof, review, receipts: [erased.receipt] }),
      /reconciliation/i,
    )
    // Fail the password write after both batches. Neither the deletion nor the approval may commit.
    await assert.rejects(call({ ...resume, erasureReceipts: all, hash: secret() + '\0' }), {
      code: '22021',
    })
    assert.deepEqual(await state(), {
      paused: true,
      retained: true,
      enabled: false,
      reviewed: false,
      receipts: 32,
    })
    await call({ ...resume, erasureReceipts: [...all, erased.receipt] })
    assert.deepEqual(await state(), {
      paused: false,
      retained: false,
      enabled: false,
      reviewed: true,
      receipts: 33,
    })
    const owner = {
      action: 'recover-organization',
      email,
      organization: f.org,
      reconciled: true,
      ownerProof: { userId: f.owner.subject, organization: f.org },
      review: {
        ...recoveryReview(dest, backupAt, f.owner.subject, f.org),
        erasureReceiptsSha256: digest(all),
      },
    } as const
    await assert.rejects(call({ ...owner, erasureReceipts: prior }), /complete erasure list/)
    const extra = [...all, randomBytes(32).toString('hex')]
    await assert.rejects(
      call({
        ...owner,
        erasureReceipts: extra,
        review: { ...owner.review, erasureReceiptsSha256: digest(extra) },
      }),
      /Incomplete erasure replay/,
    )
    assert.equal((await state()).enabled, false)
    await call({ ...owner, erasureReceipts: all.toReversed() })
    assert.equal((await state()).enabled, true)
  } finally {
    await admin.end()
  }
})

await test('manual verification names both the archived operator and each owner independently', async () => {
  await using pg = await sharedPostgres()
  const source = await testDatabase(pg)
  const url = source.urls.migrate
  const f = await seed(url, source.epoch, { passwordHash: await hashPassword(secret()) })
  const admin = new Client({ connectionString: url })
  await admin.connect()
  try {
    await admin.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
    const epoch = randomUUID()
    const snapshot = RoleEvidence.parse({
      mode: 'source',
      sourceEpoch: source.epoch,
      roles: await maintain(url, source.epoch, { action: 'recovery-roles', targetEpoch: epoch }),
    })
    const backupAt = Date.now() - 4000
    await migrate(url, epoch, policy, { restore: true })
    const call = (cmd: Parameters<typeof maintain>[2]) => maintain(url, epoch, cmd)
    const review = await reviewAtPause(admin, epoch, backupAt, f.owner.subject)
    const manual = { mode: 'manual', review } as const
    const resume = {
      action: 'resume',
      email,
      backupAt,
      reconciled: true,
      hash: await hashPassword(secret()),
      ...recoveryProofs(manual, undefined, f.owner.subject),
    } as const
    await assert.rejects(call({ ...resume, ...recoveryProofs(snapshot) }), /reconciliation/i)
    await assert.rejects(call({ ...resume, review: undefined }), /reconciliation/i)
    await assert.rejects(
      call({ ...resume, review: { ...review, epoch: source.epoch } }),
      /reconciliation/i,
    )
    await assert.rejects(
      call({ ...resume, review: { ...review, through: backupAt, reviewedAt: backupAt } }),
      /reconciliation/i,
    )
    await assert.rejects(
      call({ ...resume, review: { ...review, reviewedAt: Date.now() + 60000 } }),
      /reconciliation/i,
    )
    await assert.rejects(call({ ...resume, backupAt: backupAt - 1 }), /reconciliation/i)
    await assert.rejects(
      call({ action: 'preflight', email, operatorProof: resume.operatorProof }),
      /reconciliation/i,
    )
    await assert.rejects(
      call({ action: 'replay', email, operatorProof: resume.operatorProof, receipts: [secret()] }),
      /reconciliation/i,
    )
    await assert.rejects(call({ ...resume, organization: f.org }), /reconciliation/i)
    await assert.rejects(
      call({ ...resume, organization: f.org, ownerProof: organizationProof(snapshot, f.org) }),
      /reconciliation/i,
    )
    await assert.rejects(
      call({
        ...resume,
        ...recoveryProofs(manual, f.org, f.owner.subject, f.org + ':' + f.editor.subject),
      }),
      /reconciliation/i,
    )
    await assert.rejects(
      call({
        ...resume,
        email: 'other@demo.example',
        ...recoveryProofs(manual, undefined, f.other.subject),
      }),
      /reconciliation/i,
    )
    assert.equal((await admin.query('SELECT FROM app.membership WHERE active')).rowCount, 0)
    assert.equal((await admin.query('SELECT FROM auth.account WHERE password IS NOT NULL')).rowCount, 0)
    await call(resume)
    assert.equal((await admin.query('SELECT FROM app.membership WHERE active')).rowCount, 0)
    const approval = {
      action: 'recover-organization',
      email: 'other@demo.example',
      organization: f.foreignOrg,
      reconciled: true,
      hash: await hashPassword(secret()),
      ownerProof: organizationProof(manual, f.foreignOrg, f.foreignOrg + ':' + f.other.subject),
      review: recoveryReview(epoch, backupAt, f.owner.subject, f.foreignOrg, f.other.subject),
    } as const
    await assert.rejects(call({ ...approval, organization: f.org }), /reconciliation/i)
    await assert.rejects(call({ ...approval, email: recipient }), /reconciliation/i)
    await assert.rejects(call({ ...approval, review: undefined }), /reconciliation/i)
    // Even an accurate pre-loss role digest cannot replace an independent review.
    await assert.rejects(
      call({ ...approval, review: undefined, ownerProof: organizationProof(snapshot, f.foreignOrg) }),
      /Independent reconciliation required for this owner/,
    )
    await assert.rejects(
      call({ ...approval, review: { ...approval.review, through: review.through } }),
      /reconciliation/i,
    )
    await assert.rejects(
      call({ ...approval, review: { ...approval.review, id: review.id } }),
      /reconciliation/i,
    )
    await assert.rejects(
      call({ ...approval, review: { ...approval.review, owner: f.owner.subject } }),
      /reconciliation/i,
    )
    await call(approval)
    assert.deepEqual(
      (await admin.query('SELECT user_id,organization_id FROM app.membership WHERE active')).rows,
      [{ user_id: f.other.subject, organization_id: f.foreignOrg }],
    )
    assert.deepEqual((await admin.query('SELECT operator_id FROM app.installation')).rows, [
      { operator_id: f.owner.subject },
    ])
  } finally {
    await admin.end()
  }
})
