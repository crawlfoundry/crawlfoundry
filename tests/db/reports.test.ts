import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Client } from 'pg'
import { DocumentId, type Report } from '@crawlfoundry/contracts/documents'
import { policy, readDocument, sharedReports, storeDocument } from '@crawlfoundry/core'
import { listScopes, openDatabase, organizations } from '@crawlfoundry/database'
import { restore } from '@crawlfoundry/database/migrate'
import { maintain } from '@crawlfoundry/database/operator'
import { seed } from '@crawlfoundry/database/testing'
import { hashPassword, sessions } from '@crawlfoundry/server/auth'
import { recoveryProofs, RoleEvidence } from '../../deploy/recovery-roles.ts'
import { secret } from '../../tools/postgres.ts'
import { sharedPostgres } from '../../tools/shared-postgres.ts'
import { testDatabase } from '../../tools/test-database.ts'

await test('restore keeps the report and its dates but revokes existing customer sessions and shares', async () => {
  await using pg = await sharedPostgres()
  const initial = await testDatabase(pg)
  const { owner, reader, a, org } = await seed(initial.urls.migrate, initial.epoch, {
    passwordHash: await hashPassword(secret()),
  })
  const db = await openDatabase({ url: initial.urls.app, epoch: initial.epoch, policy, role: 'app' })
  const admin = new Client({ connectionString: initial.urls.migrate })
  const id = DocumentId.parse(randomUUID())
  const body: Report = {
    kind: 'report',
    language: 'en',
    period: { from: '2024-02-01', to: '2024-02-29' },
    intro: 'Monthly report',
    sections: [
      {
        heading: 'Search',
        date: '2024-03-02',
        source: 'Internal source',
        text: 'Complete month',
        metrics: [{ label: 'Clicks', value: '12' }],
      },
    ],
  }
  async function release() {
    await admin.connect()
    await admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
    await admin.query(
      "UPDATE app.membership SET level='customer' WHERE user_id=$1 AND organization_id=$2",
      [reader.subject, org],
    )
    const [scope] = await db.read(owner, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const manager = { ...owner, expectedAccess: scope.stamp }
    await storeDocument(db, manager, a, { id, title: 'February', version: null, maximumCents: 0, body })
    assert.deepEqual((await readDocument(db, manager, a, 'report', id)).body, {
      ...body,
      generatedText: false,
    })
    const { version, siteRevision } = await sharedReports.state(db, manager, a, id)
    const released = await sharedReports.change(db, manager, a, {
      id,
      version,
      siteRevision,
      action: 'release',
      confirmed: true,
    })
    assert.ok(released.releasedAt)
    const membership = await db.read(reader, (tx) => organizations.info(tx, org))
    assert.ok(membership)
    const customer = { ...reader, expectedAccess: membership.accessRevision }
    const [item] = (await sharedReports.list(db, customer, org, 1)).items
    assert.ok(item)
    const view = await sharedReports.detail(db, customer, org, item.key)
    assert.equal(view.sections[0]?.metrics?.[0]?.value, '12')
    assert.doesNotMatch(JSON.stringify(view), /Internal source/)
    return { customer, key: item.key }
  }
  const { customer, key } = await release().finally(async () => {
    await Promise.all([db.close(), admin.end()])
  })
  const backupAt = Date.now()
  const copy = await pg.create(initial.name)
  const epoch = await restore(copy.urls.migrate, policy)
  const roles = RoleEvidence.parse({
    mode: 'source',
    sourceEpoch: initial.epoch,
    roles: await maintain(initial.urls.migrate, initial.epoch, {
      action: 'recovery-roles',
      targetEpoch: epoch,
    }),
  })
  const email = 'owner@demo.example'
  const password = secret()
  await maintain(copy.urls.migrate, epoch, {
    action: 'resume',
    email,
    hash: await hashPassword(password),
    reconciled: true,
    backupAt,
    ...recoveryProofs(roles, org),
  })
  const origin = 'http://127.0.0.1:3100'
  const auth = await sessions(copy.urls.auth, origin, secret(), epoch)
  const restored = await openDatabase({ url: copy.urls.app, epoch, policy, role: 'app' })
  try {
    await assert.rejects(sharedReports.detail(restored, customer, org, key), { code: 'unauthorized' })
    const cookies = await auth.login({ email, password }, new Headers({ origin }))
    const cookie = cookies.map((c) => c.split(';')[0]).join('; ')
    const actor = await auth.actor(new Headers({ origin, cookie }))
    const [scope] = await restored.read(actor, (tx) => listScopes(tx, a))
    assert.ok(scope)
    const manager = { ...actor, expectedAccess: scope.stamp }
    assert.deepEqual((await readDocument(restored, manager, a, 'report', id)).body, {
      ...body,
      generatedText: false,
    })
    const state = await sharedReports.state(restored, manager, a, id)
    assert.equal(state.releasedAt, null)
    assert.equal(state.recipients, 0)
    await assert.rejects(sharedReports.preview(restored, manager, a, id), { code: 'not_found' })
  } finally {
    await Promise.all([auth.close(), restored.close()])
  }
})
