// The final deletion of a person takes the second step, an open sign-up and the mark of the
// starting credit along, whoever asked for it (signup_rules.sql).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { setup } from '../setup.ts'
import { sha } from './signup-fixture.ts'

await test('forgetting a person removes what sign-up and second step knew', async () => {
  await using t = await setup()
  const { editor, reader } = t.fixture
  const [gone, stays] = [editor.subject, reader.subject]
  for (const person of [gone, stays]) {
    await t.admin.query(
      `INSERT INTO auth."twoFactor"(id,secret,"backupCodes","userId") VALUES($1,'sealed','sealed',$2)`,
      [randomUUID(), person],
    )
    await t.admin.query('UPDATE auth."user" SET "twoFactorEnabled"=true WHERE id=$1', [person])
    await t.admin.query(
      'INSERT INTO billing.welcome_address(address_hash,beneficiary,at) VALUES($1,$2,1)',
      [sha(person), person],
    )
  }
  await t.admin.query('SELECT app.forget_person($1,$1)', [gone])
  const left = async (table: string, column: string) =>
    (
      await t.admin.query<{ person: string }>(
        `SELECT ${column} AS person FROM ${table} WHERE ${column}=ANY($1)`,
        [[gone, stays]],
      )
    ).rows.map((row) => row.person)
  assert.deepEqual(await left('auth."twoFactor"', '"userId"'), [stays])
  assert.deepEqual(await left('billing.welcome_address', 'beneficiary'), [stays])
  const { rows } = await t.admin.query<{ on: boolean }>(
    'SELECT "twoFactorEnabled" AS on FROM auth."user" WHERE id=$1',
    [gone],
  )
  assert.deepEqual(rows, [{ on: false }])
})
