// The right to read changes nothing. An export leaves its file behind and nothing else.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { capabilities } from '@crawlfoundry/server/capabilities'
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
  const before = await storedRows(t.admin, a)
  for (const [index, use] of reading.entries()) await ask(programs[Math.floor(index / 200)]!, use, a)
  assert.deepEqual(changedTables(before, await storedRows(t.admin, a)), ['app.export_file'])
})
