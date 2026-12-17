import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import { Accepted, Operation, PublicStatus, renderPageLimit } from '@crawlfoundry/contracts/audit'
import { AuditPreferences, SaveAuditPreferences } from '@crawlfoundry/contracts/audit-preferences'
import { processAudit } from '@crawlfoundry/core/worker'
import { bind, listScopes, publicSchedules } from '@crawlfoundry/database'
import { samples } from '@crawlfoundry/worker/sample'
import { local } from '../../tools/local.ts'
import { featureClient, ok } from '../features.ts'
import { publicGoogle, publicSite } from '../public-https.ts'

await test('private crawl templates and live notices respect site access, roles and series', async () => {
  await using handles = new AsyncDisposableStack()
  const google = publicGoogle()
  const t = handles.use(await local({ providers: google.providers, worker: false }))
  const { pg, owner, worker, connect, approve, revoke, pulse } = await publicSite(handles, t, google)
  const { a, b, c, customerA } = t.fixture
  const editor = await featureClient(t, 'editor')
  const reader = await featureClient(t, 'reader')
  const path = 'audit-preferences'
  const read = async (client = owner, site = a) =>
    AuditPreferences.parse(await ok(await client.call(path, undefined, site)))
  const save = async (settings: SaveAuditPreferences) =>
    AuditPreferences.parse(await ok(await owner.call(path, settings)))
  const initial = await read()
  assert.ok(initial.canManage && initial.settings)
  assert.equal(initial.settings.revision, 0)
  assert.deepEqual(initial.notices, [])
  const profile = {
    name: 'Artikel',
    pageLimit: 3,
    render: true,
    sitemap: true,
    scope: { include: ['/artikel'], exclude: ['/artikel/archiv'], maxDepth: 2 },
  }
  const input = SaveAuditPreferences.parse({
    revision: 0,
    profiles: [profile],
    alerts: {
      enabled: true,
      recipients: 'members',
      triggers: ['failed', 'cancelled', 'partial', 'findings'],
      severity: 'error',
      threshold: 1,
    },
    seriesAlerts: {
      enabled: true,
      recipients: 'managers',
      triggers: ['schedule'],
      severity: 'error',
      threshold: 1,
    },
  })
  for (const invalid of [
    { profiles: [profile, { ...profile, name: ' artikel ' }] },
    { profiles: Array.from({ length: 6 }, (_, i) => ({ ...profile, name: String(i) })) },
    // A rendered template stays within the JavaScript audit limit (ADR 0006).
    { profiles: [{ ...profile, pageLimit: renderPageLimit + 1 }] },
    { profiles: [{ ...profile, pageLimit: 1 }] },
    { profiles: [{ ...profile, scope: { include: ['/shop?query=1'] } }] },
    { profiles: [{ ...profile, confirmed: true }] },
    { alerts: { ...input.alerts, recipients: 'other@example.org' } },
    { alerts: { ...input.alerts, threshold: 0 } },
    { alerts: { ...input.alerts, triggers: [] } },
    { seriesAlerts: { ...input.seriesAlerts, triggers: ['failed', 'failed'] } },
  ])
    assert.equal((await owner.call(path, { ...input, ...invalid })).status, 400)
  for (const actor of [editor, reader]) assert.equal((await actor.call(path, input)).status, 403)
  assert.equal((await owner.call(path, input, c)).status, 404)
  assert.equal((await owner.call(path, undefined, c)).status, 404)
  const concurrent = await Promise.all([owner.call(path, input), owner.call(path, input)])
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [200, 409])
  const stored = await read()
  assert.deepEqual(stored.settings, { ...input, revision: 1 })
  assert.equal((await read(owner, b)).settings?.revision, 0)
  assert.equal((await pg.query('SELECT FROM jobs.operation')).rowCount, 0)
  assert.equal((await pg.query('SELECT FROM app.public_https_approval')).rowCount, 0)
  for (const actor of [editor, reader]) {
    assert.deepEqual(await read(actor), { workspaceId: a, canManage: false, notices: [] })
  }
  await t.db.read(t.fixture.reader, async (tx) => {
    const [scope] = await listScopes(tx, a)
    assert.ok(scope)
    await bind(tx, scope, 'read')
    const result = await tx.execute(sql`SELECT settings FROM app.read_audit_preferences(${a})`)
    assert.equal(result.rows[0]?.settings, null)
  })
  await assert.rejects(
    t.db.read(t.fixture.reader, (tx) => tx.execute(sql`SELECT * FROM app.audit_preferences`)),
    { code: 'forbidden' },
  )
  await assert.rejects(
    t.db.read(t.fixture.grantB.identity, async (tx) => {
      const [scope] = await listScopes(tx, b)
      assert.ok(scope)
      await bind(tx, scope, 'read')
      await tx.execute(sql`SELECT * FROM app.read_audit_preferences(${b})`)
    }),
    { code: 'forbidden' },
  )

  await connect()
  const manual = await approve()
  await pulse(manual)
  const source = 'sources/public-https'
  const approval = async () => {
    const result = PublicStatus.parse(await ok(await owner.call(source))).approval
    assert.ok(result)
    return { approvalId: result.approvalId, version: result.version, origin: result.origin }
  }
  const start = async () => {
    const response = await owner.call(
      source + '/start',
      { ...(await approval()), confirmed: true, pageLimit: 1 },
      a,
      { 'Idempotency-Key': randomUUID() },
    )
    assert.equal(response.status, 202)
    return Accepted.parse(await response.json()).operationId
  }
  const run = await start()
  const html = '<h1>Blumen</h1><a href="/news/">News</a>'
  await processAudit(
    worker,
    samples(undefined, ({ path }) =>
      Promise.resolve({ ok: true, path, status: 200, redirects: 0, html }),
    ),
    run,
  )
  const report = Operation.parse(await ok(await owner.call('operations/' + run)))
  assert.ok(report.auditId)
  const failed = await start()
  await processAudit(
    worker,
    samples(undefined, () => Promise.resolve({ ok: false, reason: 'denied' })),
    failed,
  )
  const cancelled = await start()
  await ok(await owner.call('operations/' + cancelled + '/cancel', { confirmed: true }))
  const { notices } = await read(reader)
  assert.equal(new Set(notices.map((n) => n.id)).size, 4)
  assert.ok(notices.some((n) => n.kind === 'failed' && n.operationId === failed))
  assert.ok(notices.some((n) => n.kind === 'cancelled' && n.operationId === cancelled))
  assert.ok(notices.some((n) => n.kind === 'partial' && n.auditId === report.auditId))
  assert.ok(notices.some((n) => n.kind === 'findings' && n.count === 1 && n.severity === 'error'))
  assert.deepEqual((await read(editor)).notices, notices)
  assert.doesNotMatch(JSON.stringify(await read(reader)), /Artikel|artikel|archiv/)

  await revoke(manual.approvalId)
  const series = await approve('hourly')
  await pulse(series)
  await ok(
    await owner.call(source + '/schedule', {
      ...(await approval()),
      requestId: randomUUID(),
      confirmed: true,
      pageLimit: 1,
      cadence: 'hourly',
      firstAt: (Math.floor(Date.now() / 60000) + 3) * 60000,
      runs: 2,
      zone: 'UTC',
    }),
  )
  const past = Date.now() - 360000
  await pg.query(
    `UPDATE jobs.public_https_slot SET planned_at=$2
      WHERE id=(SELECT id FROM jobs.public_https_slot WHERE approval_id=$1 ORDER BY planned_at LIMIT 1)`,
    [series.approvalId, past],
  )
  await publicSchedules.next(t.db)
  const missed = (await read()).notices.find((n) => n.kind === 'schedule')
  assert.ok(missed?.scheduled && missed.state === 'missed' && missed.plannedAt === past)
  assert.equal(missed.operationId, undefined)
  assert.deepEqual((await read(reader)).notices, notices)
  const alerts = { ...input.alerts, threshold: 2, recipients: 'editors' as const }
  const strict = await save({ ...input, revision: 1, alerts })
  assert.ok(!strict.notices.some((n) => n.kind === 'findings'))
  assert.deepEqual((await read(reader)).notices, [])
  assert.equal((await read(editor)).notices.length, 3)
  await save({ ...input, revision: 2, alerts: { ...alerts, severity: 'warning' } })
  assert.ok((await read(editor)).notices.some((n) => n.kind === 'findings' && (n.count ?? 0) > 1))
  await pg.query('UPDATE app.membership SET active=false WHERE user_id=$1', [t.fixture.editor.subject])
  assert.equal((await editor.call(path)).status, 404)
  assert.deepEqual(
    (
      await save({
        ...input,
        revision: 3,
        seriesAlerts: undefined,
        alerts: { ...alerts, enabled: false },
      })
    ).notices,
    [],
  )

  // Customer reassignment also removes private templates when the workspace ID survives.
  await ok(await owner.call(path, input, b))
  await pg.query('UPDATE app.workspace SET customer_id=$1 WHERE id=$2', [customerA, b])
  const next = await read(await featureClient(t, 'owner'), b)
  assert.deepEqual(next.settings?.profiles, [])
  assert.equal(next.settings?.revision, 0)
})
