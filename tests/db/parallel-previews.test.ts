// Programs call their tools at once. Every price locks the payer before the website
// (billing.lock_parents), so previews wait for each other and never in a circle.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sample as places } from '@crawlfoundry/contracts/agent/local'
import { setup } from '../setup.ts'
import { filledProgram } from './program-fixture.ts'

await test('previews of local data at the same time', async () => {
  await using t = await setup()
  await using lab = await filledProgram(t)
  const { a: site } = t.fixture
  const preview = (action: string, args: object) => ({
    name: 'local_preview',
    args: { site, action, ...args },
  })
  // PostgreSQL repeats nothing here. A circle costs seconds and ends in internal_error.
  const deadlocks = async () => {
    const { rows } = await t.admin.query<{ count: string }>(
      `SELECT pg_stat_get_db_deadlocks(oid) AS count FROM pg_database WHERE datname=current_database()`,
    )
    return Number(rows[0]?.count)
  }
  const before = await deadlocks()
  for (const round of [1, 2, 3]) {
    const calls = [
      ...[1, 2, 3, 4].map((n) =>
        preview('search', { phrase: `gärtnerei ${round} ${n}`, place: 1004074 }),
      ),
      preview('reviews', { businessIds: [places.business] }),
      {
        name: 'local_save',
        args: {
          site,
          action: 'business_add',
          reference: `https://maps.google.com/?cid=77${round}`,
          name: 'Beet',
        },
      },
    ]
    const replies = await Promise.all(calls.map(({ name, args }) => lab.call(name, args)))
    for (const [index, { status, text }] of replies.entries())
      assert.equal(status, 200, `${JSON.stringify(calls[index])}: ${text.slice(0, 300)}`)
  }
  assert.equal(await deadlocks(), before)
})
