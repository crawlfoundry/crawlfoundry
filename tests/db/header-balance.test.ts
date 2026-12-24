import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import type { Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { checkFunctionAccess } from './migration-catalog.ts'

await test('the header choice belongs to one person and the provider balance to the operator', async () => {
  await using t = await setup()
  const { owner, editor, reader, org, grant } = t.fixture
  const { app, admin } = t
  const hidden = (who: Principal) =>
    app.read(
      who,
      async (tx) => (await tx.execute(sql`SELECT app.header_balance_hidden() AS v`)).rows[0]?.v,
    )
  const choose = (who: Principal, show: boolean | null) =>
    app.write(who, (tx) => tx.execute(sql`SELECT app.choose_header_balance(${show})`))
  const visible = (who: Principal, id: string = org) =>
    app.read(
      who,
      async (tx) =>
        (await tx.execute(sql`SELECT billing.supplier_balance_visible(${id}) AS v`)).rows[0]?.v,
    )

  await checkFunctionAccess(admin)
  const access = await admin.query(`SELECT signature,rolname FROM pg_roles CROSS JOIN (VALUES
      ('app.header_balance_hidden()'),('app.choose_header_balance(boolean)'),
      ('billing.supplier_balance_visible(uuid)')) f(signature)
    WHERE rolname ~ '^cf_' AND has_function_privilege(oid,signature::regprocedure,'EXECUTE')
      IS DISTINCT FROM (rolname IN ('cf_migrate','cf_app'))`)
  assert.deepEqual(access.rows, [])
  await assert.rejects(app.read(owner, (tx) => tx.execute(sql`SELECT FROM app.header_balance`)))

  // Shown is the default. The choice touches nobody else and the last one wins.
  assert.equal(await hidden(reader), null)
  await choose(reader, false)
  await choose(reader, false)
  assert.equal(await hidden(reader), true)
  assert.equal(await hidden(owner), null)
  await choose(reader, true)
  assert.equal(await hidden(reader), null)
  await assert.rejects(choose(reader, null))
  await assert.rejects(choose(grant.identity, false))

  // Billing access counts only in an organization the operator runs.
  const operator = (subject: string) =>
    admin.query('UPDATE app.installation SET operator_id=$1', [subject])
  const billing = (subject: string, value: boolean) =>
    admin.query("UPDATE app.membership SET billing=$2 WHERE user_id=$1 AND role='member'", [
      subject,
      value,
    ])
  await operator(owner.subject)
  await billing(reader.subject, false)
  assert.equal(await visible(owner), true)
  assert.equal(await visible(reader), false)
  assert.equal(await visible(grant.identity), false)
  assert.equal(await visible(owner, randomUUID()), false)
  await billing(reader.subject, true)
  assert.equal(await visible(reader), true)
  // An operator who only works here as a member keeps the account to themself.
  await operator(editor.subject)
  assert.equal(await visible(owner), false)
  await operator(owner.subject)

  // Losing access ends the choice, deleting the person removes it.
  await choose(reader, false)
  await admin.query('UPDATE app.membership SET active=false WHERE user_id=$1', [reader.subject])
  await assert.rejects(choose(reader, true))
  const deletion = await admin.query(`SELECT confdeltype FROM pg_constraint
    WHERE conrelid='app.header_balance'::regclass AND contype='f'`)
  assert.deepEqual(deletion.rows, [{ confdeltype: 'c' }])
})
