import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { z } from 'zod'
import { maintain, issueCode } from '@crawlfoundry/database/operator'
import { openDatabase, authConnection, work } from '@crawlfoundry/database'
import { migrate, restore } from '@crawlfoundry/database/migrate'
import { seed } from '@crawlfoundry/database/testing'
import {
  startAudit,
  cancelAudit,
  registerSite,
  importKeywords,
  importSite,
  digest,
  requireGrant,
  policy,
  getOperation,
  createPackage,
  getAuditDetails,
} from '@crawlfoundry/core'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { analyticsFixture } from '../tracking.ts'
import { adapters } from '@crawlfoundry/core/providers'
import { websiteSources, connectionKey, storeDocument } from '@crawlfoundry/core'
import { hashPassword, sessions } from '@crawlfoundry/server/auth'
import { prepare, processAudit } from '@crawlfoundry/core/worker'
import { sampleSource } from '@crawlfoundry/worker/sample'
import { setup, standard } from '../setup.ts'
import { secret } from '../../tools/postgres.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'
import { preflightRoles, RoleEvidence } from '../../deploy/recovery-roles.ts'
const origin = 'http://127.0.0.1:3100'
const mail = 'owner@demo.example'
const grantInfo = z.object({ id: z.uuid(), token: z.string(), resource: z.url() })
await test('local account and credential commands require a precise actor, workspace and epoch', async () => {
  await using t = await setup({ passwordHash: await hashPassword(secret()) })
  const { a, c, owner } = t.fixture
  const hash = await hashPassword(secret())
  const identity = await sessions(t.urls.auth, origin, secret(), t.epoch)
  try {
    await assert.rejects(authConnection(t.urls.migrate, t.epoch, policy), /runtime role/)
    await assert.rejects(maintain(t.urls.app, t.epoch, { action: 'status' }), /migration role/)
    await assert.rejects(maintain(t.urls.migrate, randomUUID(), { action: 'status' }), /Epoch mismatch/)
    await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    await maintain(t.urls.migrate, t.epoch, {
      action: 'reader',
      workspace: a,
      email: 'guest@studio.example',
      hash,
    })
    const issue = {
      action: 'grant',
      kind: 'mcp',
      client: 'local.reader',
      workspace: a,
      email: mail,
      origin,
    } as const
    await assert.rejects(
      maintain(t.urls.migrate, t.epoch, { ...issue, email: 'guest@studio.example' }),
      /owner required/,
    )
    await assert.rejects(maintain(t.urls.migrate, t.epoch, { ...issue, workspace: c }), /owner required/)
    const grant = grantInfo.parse(await maintain(t.urls.migrate, t.epoch, issue))
    const actor = {
      kind: 'mcp',
      digest: digest(grant.token),
      client: issue.client,
      resource: origin + '/mcp',
    } as const
    assert.equal(await requireGrant(t.app, actor), a)
    await maintain(t.urls.migrate, t.epoch, { action: 'revoke', id: grant.id })
    await assert.rejects(requireGrant(t.app, actor), { code: 'unauthorized' })
    const prior = grantInfo.parse(await maintain(t.urls.migrate, t.epoch, issue))
    await t.admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [owner.subject])
    await t.admin.query('UPDATE app.membership SET active=true WHERE user_id=$1', [owner.subject])
    await assert.rejects(requireGrant(t.app, { ...actor, digest: digest(prior.token) }), {
      code: 'unauthorized',
    })
    const active = grantInfo.parse(await maintain(t.urls.migrate, t.epoch, issue))
    const pass = secret()
    await maintain(t.urls.migrate, t.epoch, {
      action: 'reset',
      email: mail,
      hash: await hashPassword(pass),
    })
    await assert.rejects(requireGrant(t.app, { ...actor, digest: digest(active.token) }), {
      code: 'unauthorized',
    })
    await assert.rejects(startAudit(t.app, owner, a, randomUUID(), standard), { code: 'unauthorized' })
    const cookies = await identity.login({ email: mail, password: pass }, new Headers({ origin }))
    assert.ok(cookies.length > 0)
  } finally {
    await identity.close()
  }
})

await test('unconfirmed recovery has no operator, active password or job release and only a reconciled owner can start again', async () => {
  await using pg = await sharedPostgres()
  const original = await testDatabase(pg)
  const f = await seed(original.urls.migrate, original.epoch, {
    passwordHash: await hashPassword(secret()),
  })
  const source = new Client({ connectionString: original.urls.migrate })
  await source.connect()
  try {
    await source.query('UPDATE app.installation SET operator_id=$1', [f.owner.subject])
  } finally {
    await source.end()
  }
  const app = await openDatabase({ url: original.urls.app, epoch: original.epoch, policy, role: 'app' })
  const worker = await openDatabase({
    url: original.urls.worker,
    epoch: original.epoch,
    policy,
    role: 'worker',
  })
  let receipt: string
  let keywordReceipt: string
  const promptId = DocumentId.parse(randomUUID())
  const answerId = DocumentId.parse(randomUUID())
  try {
    const runtime = websiteSources(app, {
      ...adapters(analyticsFixture().providers),
      key: connectionKey(secret(), original.epoch),
      origin: 'http://127.0.0.1',
    })
    const connected = await runtime.connect(f.owner, f.a, {
      request: randomUUID(),
      input: { provider: 'tracking' },
    })
    assert.ok(connected.ok && connected.state.source?.snapshot)
    const source = connected.state.source
    assert.ok(
      await runtime.collect(source.id, source.label, '/example', [
        { event: 'view', count: 1, target: '' },
      ]),
    )
    const { operationId } = await startAudit(app, f.other, f.c, randomUUID(), standard)
    await processAudit(worker, sampleSource, operationId)
    const { auditId } = await getOperation(app, f.other, f.c, operationId)
    assert.ok(auditId)
    const issue = (await getAuditDetails(app, f.other, { workspaceId: f.c, auditId })).pages.flatMap(
      (p) => p.findings,
    )[0]
    assert.ok(issue)
    const copy = await createPackage(app, f.other, f.c, {
      auditId,
      urlId: issue.urlId,
      rule: issue.rule,
    })
    const { ids } = await importKeywords(app, f.other, f.c, {
      entries: [
        {
          phrase: 'Removed after backup',
          topic: null,
          metrics: {
            kind: 'metrics',
            source: 'file',
            costCents: 0,
            observedAt: Date.now(),
            value: {
              volume: 8,
              competition: null,
              difficulty: null,
              cpc: null,
              intent: null,
              trend: [],
            },
          },
        },
      ],
      tracked: false,
      maximumCents: 0,
      source: 'csv',
      list: null,
      market: 'DE',
      language: 'de',
      engine: 'google',
      device: 'desktop',
      location: null,
    })
    await storeDocument(app, f.other, f.c, {
      id: promptId,
      title: 'Question',
      version: null,
      maximumCents: 0,
      body: {
        kind: 'prompt',
        text: 'Question',
        brand: 'Example',
        market: 'DE',
        language: 'de',
        tracked: false,
      },
    })
    await storeDocument(app, f.other, f.c, {
      id: answerId,
      title: 'Observation',
      version: null,
      maximumCents: 0,
      body: {
        kind: 'answer',
        prompt: promptId,
        model: 'Manual',
        observedAt: Date.now() - 10000,
        response: 'Example',
        sources: [],
        citations: [],
        followUps: [],
      },
    })
    keywordReceipt = digest('keyword:' + f.c + ':' + ids[0])
    receipt = createHash('sha256')
      .update(f.c + ':' + copy.packageId)
      .digest('hex')
    await startAudit(app, f.owner, f.a, randomUUID(), standard)
    const stopping = await startAudit(app, f.owner, f.b, randomUUID(), standard)
    const lease = await work.claim(worker, stopping.operationId, Date.now())
    assert.ok(lease)
    assert.equal((await prepare(worker, lease, Date.now()))?.action, 'run')
    await cancelAudit(app, f.owner, f.b, stopping.operationId, { confirmed: true })
    const site = await registerSite(app, f.owner, f.a, {
      domain: 'restore.test',
      organizationId: f.org,
      confirmed: true,
    })
    await importSite(app, f.owner, site.workspaceId, randomUUID(), {
      mode: 'export',
      pageLimit: 1,
      files: [{ path: '/', html: '<title>Before restore</title>' }],
    })
  } finally {
    await worker.close()
    await app.close()
  }
  const copy = await pg.create(original.name)
  const url = copy.urls.migrate
  const epoch = await restore(url, policy)
  const admin = new Client({ connectionString: url })
  await admin.connect()
  try {
    await assert.rejects(authConnection(copy.urls.auth, epoch, policy), { code: 'recovery_required' })
    await assert.rejects(maintain(url, epoch, { action: 'restart', policy }), /reconciliation/i)
    assert.equal((await admin.query('SELECT FROM auth.account WHERE password IS NOT NULL')).rowCount, 0)
    const password = secret()
    const candidates = await maintain(url, epoch, { action: 'candidates', email: mail })
    assert.deepEqual(candidates, {
      account: f.owner.subject,
      archivedOperator: true,
      organizations: [{ id: f.org, name: 'Studio Nord' }],
    })
    const snapshot = RoleEvidence.parse({
      mode: 'source',
      sourceEpoch: original.epoch,
      roles: await maintain(original.urls.migrate, original.epoch, {
        action: 'recovery-roles',
        targetEpoch: epoch,
      }),
    })
    assert.equal(snapshot.mode, 'source')
    const { roles } = snapshot
    const selected = {
      email: mail,
      organization: f.org,
      operatorProof: roles.operator,
      ownerProof: z.string().parse(roles.owners.find((o) => o.organization === f.org)?.digest),
    }
    const command = {
      action: 'resume',
      reconciled: true,
      ...selected,
      hash: await hashPassword(password),
      backupAt: Date.now() - 10000,
    } as const
    await assert.rejects(
      maintain(url, epoch, { ...command, organization: f.foreignOrg }),
      /reconciliation/i,
    )
    const preflight = { action: 'preflight', ...selected } as const
    await admin.query('UPDATE jobs.operation SET price=100')
    await assert.rejects(maintain(url, epoch, preflight), /reconciliation/i)
    await assert.rejects(maintain(url, epoch, command), /reconciliation/i)
    await admin.query('UPDATE jobs.operation SET price=0')
    const readiness = await maintain(url, epoch, preflight)
    assert.deepEqual(
      preflightRoles(snapshot, { email: mail, organization: f.org }, () => readiness),
      selected,
    )
    const pending = { ...preflight, action: 'replay', receipts: [receipt] } as const
    const unrelated = Array.from({ length: 32 }, () =>
      createHash('sha256').update(randomUUID()).digest('hex'),
    )
    await assert.rejects(maintain(url, epoch, { ...pending, receipts: [...unrelated, receipt] }))
    await assert.rejects(
      maintain(url, epoch, { ...pending, organization: f.foreignOrg, receipts: [receipt] }),
    )
    assert.deepEqual(await maintain(url, epoch, { ...pending, receipts: unrelated }), { removed: 0 })
    assert.equal((await admin.query('SELECT FROM data.work_package')).rowCount, 1)
    assert.deepEqual(await maintain(url, epoch, { ...pending, receipts: [receipt] }), { removed: 1 })
    assert.deepEqual(await maintain(url, epoch, { ...pending, receipts: [receipt] }), { removed: 0 })
    assert.equal((await admin.query('SELECT FROM app.erasure')).rowCount, 33)
    assert.equal((await admin.query('SELECT FROM data.keyword_reading')).rowCount, 1)
    assert.deepEqual(await maintain(url, epoch, { ...pending, receipts: [keywordReceipt] }), {
      removed: 1,
    })
    assert.deepEqual(await maintain(url, epoch, { ...pending, receipts: [keywordReceipt] }), {
      removed: 0,
    })
    assert.equal((await admin.query('SELECT FROM app.erasure')).rowCount, 34)
    const promptReceipt = digest('document:' + f.c + ':' + promptId)
    assert.deepEqual(await maintain(url, epoch, { ...pending, receipts: [promptReceipt] }), {
      removed: 2,
    })
    assert.equal((await admin.query('SELECT FROM data.document')).rowCount, 0)
    assert.equal(
      (
        await admin.query('SELECT FROM app.erasure WHERE digest=$1', [
          digest('document:' + f.c + ':' + answerId),
        ])
      ).rowCount,
      1,
    )
    assert.equal((await admin.query('SELECT FROM data.keyword')).rowCount, 0)
    assert.equal((await admin.query('SELECT FROM data.keyword_reading')).rowCount, 0)
    assert.equal((await admin.query('SELECT FROM app.erasure')).rowCount, 36)
    const digestRow = await admin.query<{ fingerprint: string }>(
      'SELECT fingerprint FROM data.measurement_source',
    )
    const fingerprint = digestRow.rows[0]?.fingerprint
    assert.ok(fingerprint)
    assert.equal((await admin.query('SELECT FROM data.page_behavior')).rowCount, 1)
    for (const removed of [1, 0])
      assert.deepEqual(await maintain(url, epoch, { ...pending, receipts: [fingerprint] }), { removed })
    assert.equal((await admin.query('SELECT FROM data.measurement_source')).rowCount, 0)
    assert.equal((await admin.query('SELECT FROM data.page_behavior')).rowCount, 0)
    assert.equal((await admin.query('SELECT FROM data.evidence')).rowCount, 0)
    await admin.query(
      "INSERT INTO app.system_event(at,event,actor,target) VALUES (1,'restore_approved',$1,$2)",
      [f.owner.subject, f.org],
    )
    const approval = { action: 'approved', backupAt: command.backupAt } as const
    await assert.rejects(maintain(url, epoch, approval))
    await maintain(url, epoch, command)
    assert.deepEqual(await maintain(url, epoch, approval), { approved: true })
    const restored = await maintain(url, epoch, { action: 'status' })
    assert.deepEqual(z.object({ backupAt: z.null(), verifiedAt: z.null() }).parse(restored), {
      backupAt: null,
      verifiedAt: null,
    })
    const at = Date.now()
    await maintain(url, epoch, { action: 'backup', at })
    await maintain(url, epoch, { action: 'verified', at: at + 1, archiveAt: at })
    const after = await maintain(url, epoch, { action: 'status' })
    assert.deepEqual(z.object({ backupAt: z.string(), verifiedAt: z.string() }).parse(after), {
      backupAt: String(at),
      verifiedAt: String(at + 1),
    })
    assert.deepEqual(await maintain(url, epoch, approval), { approved: true })
    await assert.rejects(maintain(url, epoch, { ...approval, backupAt: command.backupAt + 1 }))
    assert.deepEqual(await maintain(url, epoch, command), { ok: true, alreadyApproved: true })
    await assert.rejects(
      maintain(url, epoch, { ...command, hash: await hashPassword(secret()) }),
      /Invalid recovery/,
    )
    await assert.rejects(maintain(url, epoch, { ...pending, receipts: [receipt] }))
    await assert.rejects(
      maintain(url, epoch, {
        action: 'reader',
        workspace: f.c,
        email: 'guest@studio.example',
        hash: command.hash,
      }),
    )
    await assert.rejects(
      maintain(url, epoch, { ...command, backupAt: command.backupAt - 1 }),
      /Invalid recovery/,
    )
    assert.equal((await admin.query("SELECT FROM jobs.operation WHERE status='blocked'")).rowCount, 2)
    assert.equal(
      (await admin.query("SELECT FROM jobs.operation WHERE status='cancelled' AND reason IS NULL"))
        .rowCount,
      1,
    )
    assert.equal((await admin.query('SELECT FROM data.local_import')).rowCount, 0)
    assert.equal((await admin.query('SELECT FROM billing.hold WHERE NOT settled')).rowCount, 0)
    assert.equal((await admin.query('SELECT FROM app.access_grant WHERE NOT revoked')).rowCount, 0)
    assert.equal((await admin.query('SELECT FROM app.membership WHERE active')).rowCount, 1)
    const auth = await sessions(copy.urls.auth, origin, secret(), epoch)
    try {
      const results = await auth.login({ email: mail, password }, new Headers({ origin }))
      assert.ok(results.length > 0)
    } finally {
      await auth.close()
    }
  } finally {
    await admin.end()
  }
})

await test('an interrupted empty bootstrap can be resumed in the same epoch', async () => {
  await using pg = await sharedPostgres()
  const db = await pg.create()
  await migrate(db.urls.migrate, db.epoch, policy, { baseline: true })
  await migrate(db.urls.migrate, db.epoch, policy)
  assert.ok(await issueCode(db.urls.migrate, db.epoch))
})

await test('a broken migration after quarantine cannot revive a previous setup code', async () => {
  await using pg = await sharedPostgres()
  const db = await pg.create()
  await migrate(db.urls.migrate, db.epoch, policy)
  await issueCode(db.urls.migrate, db.epoch)
  const f = await seed(db.urls.migrate, db.epoch, { passwordHash: await hashPassword(secret()) })
  const admin = new Client({ connectionString: db.urls.migrate })
  await admin.connect()
  try {
    await admin.query("UPDATE cf_schema.change SET digest='different' WHERE id=1")
    await assert.rejects(restore(db.urls.migrate, policy), /Unexpected migration/)
    const epoch = z
      .uuid()
      .parse((await admin.query<{ epoch: string }>('SELECT epoch FROM app.installation')).rows[0]?.epoch)
    const preflight = {
      action: 'preflight',
      email: mail,
      operatorProof: { userId: f.owner.subject, organization: null },
    } as const
    await assert.rejects(maintain(db.urls.migrate, epoch, preflight), /Unexpected migration/)
    assert.equal(
      (
        await admin.query(
          'SELECT FROM app.installation WHERE paused AND setup_hash IS NULL AND setup_until IS NULL AND epoch<>$1',
          [db.epoch],
        )
      ).rowCount,
      1,
    )
  } finally {
    await admin.end()
  }
})
