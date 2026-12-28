// A release, a changed connection and the deletion of an own account lock organizations before a
// website. Whoever works there stores rows that name the organization. Both succeed at the first try:
// the database repeats a deadlocked command, and nobody would notice the circle.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { presetRights, type ChangeConnection } from '@crawlfoundry/contracts/agent/connections'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  agentConnections,
  organizationService,
  registerSite,
  sharedReports,
  storeDocument,
} from '@crawlfoundry/core'
import {
  bind,
  listScopes,
  modules,
  organizations,
  reportDelivery,
  type Principal,
} from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { counted } from './lock-fixture.ts'

await test('a release and a deleted account let work on the website finish', async (suite) => {
  const hash = randomBytes(64).toString('hex')
  await using t = await setup({ passwordHash: hash })
  const { a, org, owner, editor, reader } = t.fixture
  await t.admin.query("UPDATE app.membership SET level='manage' WHERE user_id=$1", [editor.subject])
  const [scope] = await t.app.read(owner, (tx) => listScopes(tx, a))
  assert.ok(scope)
  const manager = { ...owner, expectedAccess: scope.stamp }
  const blocked = async () => {
    await t.admin.query('SELECT pg_stat_clear_snapshot()')
    const { rowCount } = await t.admin.query(
      `SELECT FROM pg_stat_activity WHERE datname=current_database()
         AND cardinality(pg_blocking_pids(pid))>0`,
    )
    return (rowCount ?? 0) > 0
  }
  // Somebody holds the website, the other command arrives, then a row names the organization.
  async function meet(who: Principal, other: () => Promise<unknown>) {
    let tries = 0
    let arrived: Promise<unknown> | undefined
    await t.app.write(who, async (tx) => {
      tries++
      const [s] = await listScopes(tx, a)
      assert.ok(s)
      await bind(tx, s, 'start')
      await modules.lock(tx, s, 'reports')
      if (!arrived) {
        arrived = other()
        for (const end = Date.now() + 10_000; !(await blocked()); await sleep(10))
          assert.ok(Date.now() < end, 'The other command never arrived')
      }
      assert.ok(await reportDelivery.takeRecipients(tx, s, [randomUUID() + '@kunde.example']))
    })
    assert.equal(tries, 1)
    return arrived
  }

  await suite.test('a colleague works while a report is released and withdrawn', async () => {
    const id = DocumentId.parse(randomUUID())
    await storeDocument(t.app, manager, a, {
      ...{ id, title: 'Bericht', version: null, maximumCents: 0 },
      body: {
        kind: 'report',
        language: 'de',
        layout: 'letter',
        period: { from: '2026-10-01', to: '2026-10-31' },
        intro: 'Oktober',
        sections: [{ heading: 'Audit', date: '2026-10-31', source: 'Audit', text: 'Gut.' }],
      },
    })
    for (const action of ['release', 'withdraw'] as const) {
      const { version, siteRevision } = await sharedReports.state(t.app, manager, a, id)
      // One answer of the database, so a repeated release would show.
      const { db, tries } = counted(t.app)
      const command = { id, version, siteRevision, action, confirmed: true as const }
      const state = await meet(editor, () => sharedReports.change(db, manager, a, command))
      assert.equal(tries.count, 1)
      assert.equal((state as { releasedAt: number | null }).releasedAt !== null, action === 'release')
    }
    // Who may not release cannot hold the organization either.
    const { version, siteRevision } = await sharedReports.state(t.app, manager, a, id)
    await assert.rejects(
      sharedReports.change(t.app, { ...reader, expectedAccess: scope.stamp }, a, {
        ...{ id, version, siteRevision, action: 'release', confirmed: true },
      }),
    )
  })

  await suite.test('a colleague works while an owner changes a connection', async () => {
    const { connection } = await agentConnections.createConnection(
      t.app,
      owner,
      org,
      'http://127.0.0.1:3100',
      {
        kind: 'api',
        label: 'Alt',
        rights: presetRights('buy'),
        lifetimeDays: null,
        requestId: randomUUID(),
        selection: 'allIncludingFuture',
      },
    )
    const changes: ChangeConnection[] = [{ label: 'Neu' }, { selection: 'allCurrent' }]
    for (const change of changes) {
      const { db, tries } = counted(t.app)
      const changed = await meet(editor, () =>
        agentConnections.changeConnection(db, owner, org, connection.id, change),
      )
      assert.equal(tries.count, 1)
      assert.partialDeepStrictEqual(changed, change)
    }
  })

  await suite.test('an owner saves a report recipient while inviting a team member', async () => {
    const info = await t.app.read(owner, (tx) => organizations.info(tx, org))
    assert.ok(info)
    const { db, tries } = counted(t.app)
    const team = organizationService(db, randomBytes(32))
    await meet(owner, async () => {
      const result = await team.change({ ...owner, expectedAccess: info.accessRevision }, org, {
        revision: info.revision,
        change: {
          action: 'invite',
          email: 'gast@kunde.example',
          permission: { role: 'member', level: 'read', scope: 'site', targets: [a], billing: false },
        },
      })
      assert.ok('invitation' in result && result.invitation)
    })
    assert.equal(tries.count, 1)
  })

  await suite.test('an owner saves a report recipient while registering another site', async () => {
    const { db, tries } = counted(t.app)
    const domain = 'zweite.example'
    const site = await meet(owner, () =>
      registerSite(db, owner, a, { organizationId: org, domain, confirmed: true }),
    )
    assert.partialDeepStrictEqual(site, { organizationId: org, domain })
    assert.equal(tries.count, 1)
  })

  await suite.test('somebody works in one window and deletes the account in another', async () => {
    const { rows } = await t.admin.query<{ email: string }>(
      'SELECT email FROM auth."user" WHERE id=$1',
      [editor.subject],
    )
    const command = JSON.stringify({ action: 'delete', confirm: rows[0]?.email })
    let tries = 0
    const answer = await meet(editor, () =>
      t.app.write(editor, async (tx) => {
        tries++
        const result = await tx.execute(sql`SELECT app.account_closure(${command}::jsonb,${hash}) AS v`)
        return result.rows[0]?.['v']
      }),
    )
    assert.equal(tries, 1)
    assert.partialDeepStrictEqual(answer, { action: 'delete' })
  })
})
