// The right to read changes nothing. An export leaves its file behind and nothing else.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { capabilities } from '@crawlfoundry/core/capabilities'
import type { Program } from '../agent.ts'
import { setup } from '../setup.ts'
import { changedTables, furnished, storedRows } from './angriff-fixture.ts'

await test('a call that reads leaves nothing behind but an exported file', async () => {
  await using use = new AsyncDisposableStack()
  const t = use.use(await setup())
  const { a } = t.fixture
  const { server, ask } = await furnished(t, use)
  const reading = capabilities.capabilities.filter(({ right }) => right === 'read')
  // A connection may ask 300 times a minute.
  const programs: Program[] = []
  while (programs.length * 200 < reading.length) programs.push(await server.connect('api'))
  // The server notes which suggestions it has shown. What a person decided about them stays.
  const decided = async () => {
    const { rows } = await t.admin.query<{ row: unknown }>(
      `SELECT to_jsonb(r) row FROM data.suggestion_review r
       WHERE workspace_id=$1 AND state NOT IN ('open','cache','obsolete') ORDER BY ref`,
      [a],
    )
    return rows
  }
  const decisions = await decided()
  const before = await storedRows(t.admin, a)
  for (const [index, use] of reading.entries()) await ask(programs[Math.floor(index / 200)]!, use, a)
  // The server checks the hit rate of the search lab on its own every minute.
  const changed = changedTables(before, await storedRows(t.admin, a)).filter(
    (table) => table !== 'jobs.answer_lab' && table !== 'data.suggestion_review',
  )
  assert.deepEqual(changed, ['app.export_file'])
  assert.deepEqual(await decided(), decisions)
})
