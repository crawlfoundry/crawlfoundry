// A program of one website names the objects of another one of the same client: IDs in paths,
// bodies, cursors and lists. Nothing of them comes back and nothing of them changes.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { capabilities } from '@crawlfoundry/server/capabilities'
import { setup } from '../setup.ts'
import { changedTables, furnished, storedRows } from './angriff-fixture.ts'

await test('the IDs of another website open and change nothing', async () => {
  await using use = new AsyncDisposableStack()
  const t = use.use(await setup())
  const { a, org, customerA } = t.fixture
  const { server, ask } = await furnished(t, use)
  const sibling = randomUUID() as WorkspaceId
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'laden.example')`,
    [sibling, org, customerA],
  )
  const before = await storedRows(t.admin, a)
  let program = await server.connect('api', { sites: [sibling] })
  const leaks: string[] = []
  for (const [index, use] of capabilities.capabilities.entries()) {
    // A connection may ask 300 times a minute.
    if (index % 200 === 199) program = await server.connect('api', { sites: [sibling] })
    const { status, text } = await ask(program, use, sibling)
    // What the call itself sent may come back, the name of the other website never.
    const sent = JSON.stringify(use.example).includes('garten.example')
    if (text.includes(a) || (text.includes('garten.example') && !sent))
      leaks.push(`${use.id}: ${status} ${text.slice(0, 200)}`)
  }
  assert.deepEqual(leaks, [])
  assert.deepEqual(changedTables(before, await storedRows(t.admin, a)), [])
})
