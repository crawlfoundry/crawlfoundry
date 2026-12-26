// Addresses of the people in the team never reach a program, not even where a person uses the
// address as the name. Only the recipients of reports have one, for the right to read reports.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { capabilities } from '@crawlfoundry/server/capabilities'
import { setup } from '../setup.ts'
import { furnished } from './angriff-fixture.ts'

await test('no answer names the address of a person of the team', async () => {
  await using use = new AsyncDisposableStack()
  const t = use.use(await setup())
  const { server, ask } = await furnished(t, use)
  await t.admin.query(
    `UPDATE auth."user" SET name=left(id,8)||'@name.example',email=left(id,8)||'@post.example'`,
  )
  let program = await server.connect('api')
  const leaks: string[] = []
  for (const [index, use] of capabilities.capabilities.entries()) {
    if (index % 200 === 199) program = await server.connect('api')
    const { status, text } = await ask(program, use, t.fixture.a)
    const found = /.{0,80}@(?:name|post)\.example/.exec(text)
    if (found) leaks.push(`${use.id}: ${status} ${found[0]}`)
  }
  assert.deepEqual(leaks, [])
})
