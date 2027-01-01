// A website in the archive is there to read, one in the trash is gone. For programs too, and for
// everything they may do besides reading.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { capabilities } from '@crawlfoundry/core/capabilities'
import { setup } from '../setup.ts'
import { changedTables, furnished, storedRows } from './angriff-fixture.ts'

await test('no program changes a closed website', async (suite) => {
  await using use = new AsyncDisposableStack()
  const t = use.use(await setup())
  const { a, org, customerA, owner } = t.fixture
  const { server, ask } = await furnished(t, use)
  const sibling = randomUUID() as WorkspaceId
  await t.admin.query(
    `INSERT INTO app.workspace(id,organization_id,customer_id,domain) VALUES($1,$2,$3,'laden.example')`,
    [sibling, org, customerA],
  )
  const scoped = capabilities.capabilities.filter(({ reach }) => reach === 'site')
  for (const state of ['archived', 'scheduled'])
    await suite.test(state, async () => {
      await t.admin.query('DELETE FROM app.closure')
      const calls = state === 'scheduled' ? scoped : scoped.filter(({ right }) => right !== 'read')
      // A program may only call 200 times a minute. All connect before the website closes.
      const programs: Awaited<ReturnType<typeof server.connect>>[] = []
      for (let n = 0; n < calls.length; n += 150)
        programs.push(await server.connect('api', { sites: [a, sibling] }))
      await t.admin.query(
        `INSERT INTO app.closure(kind,target,organization_id,state,actor,epoch,at,due_at)
         VALUES('site',$1,$2,$3,$4,$5,1,CASE WHEN $3='scheduled' THEN 32503680000000 END)`,
        [a, org, state, owner.subject, t.epoch],
      )
      const before = await storedRows(t.admin, a)
      const inside: string[] = []
      for (const [index, use] of calls.entries()) {
        const { status, body } = await ask(programs[Math.floor(index / 150)]!, use, a)
        if (state === 'scheduled') assert.deepEqual([status, body.error], [404, 'not_found'], use.id)
        if (status < 300) inside.push(use.id)
      }
      // In the archive some calls find nothing to do or show a preview. In the trash nothing answers.
      if (state === 'scheduled') assert.deepEqual(inside, [])
      assert.deepEqual(changedTables(before, await storedRows(t.admin, a)), [])
    })
})
