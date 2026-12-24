import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sql } from 'drizzle-orm'
import type { Principal } from '@crawlfoundry/database'
import { setup } from '../setup.ts'

type Card = { accessRevision: string; revision: number; pdfStyle: number }

await test('the PDF style belongs to the organization and only administrators change it', async () => {
  await using t = await setup()
  const { owner, editor, reader, other, org, foreignOrg } = t.fixture
  const card = (who: Principal, team: string = org) =>
    t.app.read(who, async (tx) => {
      const result = await tx.execute<{ value: Card | null }>(sql`SELECT app.org_info(${team}) AS value`)
      return result.rows[0]?.value ?? null
    })
  const set = async (who: Principal, style: number | null, from?: Card) => {
    const seen = from ?? (await card(who))
    return t.app.write(who, async (tx) => {
      const result = await tx.execute<{ value: Record<string, string> }>(
        sql`SELECT app.set_pdf_style(${org},${seen?.accessRevision ?? null},${seen?.revision ?? 0},${style}::integer) AS value`,
      )
      return result.rows[0]?.value
    })
  }
  const style = async () => (await card(owner))?.pdfStyle
  const events = async () =>
    (
      await t.admin.query<{ actor: string; before: string; after: string }>(
        "SELECT actor,before,after FROM app.organization_event WHERE organization_id=$1 AND action='pdfStyle' ORDER BY at,after",
        [org],
      )
    ).rows

  // Everyone who exports reads the default without another request.
  for (const who of [owner, editor, reader]) assert.equal((await card(who))?.pdfStyle, 2)

  const before = await card(owner)
  assert.ok(before)
  assert.deepEqual(await set(owner, 3), { organizationId: org })
  assert.equal((await card(reader))?.pdfStyle, 3)
  // A page opened before the change does not overwrite it.
  assert.deepEqual(await set(owner, 1, before), { error: 'conflict' })
  // The same style again leaves no trace.
  const revision = (await card(owner))?.revision
  await set(owner, 3)
  assert.equal((await card(owner))?.revision, revision)

  await assert.rejects(set(reader, 1), { code: 'forbidden' })
  await assert.rejects(set(editor, 1), { code: 'forbidden' })
  await assert.rejects(set(other, 1), { code: 'forbidden' })
  const stamp = await card(other, foreignOrg)
  assert.ok(stamp)
  await assert.rejects(set(other, 1, stamp), { code: 'forbidden' })
  for (const wrong of [0, 4, null]) await assert.rejects(set(owner, wrong), { code: 'forbidden' })
  assert.equal(await style(), 3)
  assert.equal((await card(other, foreignOrg))?.pdfStyle, 2)

  await t.admin.query(
    "UPDATE app.membership SET role='admin',scope='all',level='manage',billing=true WHERE organization_id=$1 AND user_id=$2",
    [org, editor.subject],
  )
  await set(editor, 1)
  assert.equal(await style(), 1)
  assert.deepEqual(await events(), [
    { actor: owner.subject, before: '2', after: '3' },
    { actor: editor.subject, before: '3', after: '1' },
  ])
})
