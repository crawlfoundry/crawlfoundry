// SQL checks the area a second time: a program with every right still changes a thing only while
// it works in the area this thing belongs to. The server names the area, not the program.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { digest } from '@crawlfoundry/core'
import type { Principal } from '@crawlfoundry/database'
import { sql, type SQL } from 'drizzle-orm'
import { agentServer, origin } from '../agent.ts'
import { setup } from '../setup.ts'
import { resolveScope } from '../../packages/core/src/access.ts'

await test('a function of one area refuses a program that works in another', async (suite) => {
  await using t = await setup()
  const { a } = t.fixture
  await using server = await agentServer(t)
  const { token, channel, address } = await server.connect('api')
  const run = (area: string, right: string, statement: SQL) =>
    t.app
      .write(
        {
          ...{ kind: channel, digest: digest(token), client: '', resource: origin + address },
          ...{ area, right },
        } as Principal,
        async (tx) => {
          await resolveScope(tx, a, 'start')
          await tx.execute(statement)
        },
      )
      .then(
        () => 'done',
        (error: { code?: string }) => error.code ?? 'unknown',
      )
  const rhythm = JSON.stringify({
    ...{ frequency: 'weekly', weekdays: [1], timeOfDay: '04:00', timezone: 'Europe/Berlin' },
    startDate: new Date().toISOString().slice(0, 10),
  })
  const audit = JSON.stringify({ kind: 'audit', mode: 'standard', maxPages: 10 })
  const plan = sql`jsonb_build_object('toolKind','audit','name','Fremd','scope',${audit}::jsonb,'rhythm',${rhythm}::jsonb)`
  const exception = JSON.stringify({ rule: 'title_missing', scope: 'site', reason: 'Gewollt so.' })
  const own: Record<string, { area: string; right: string; other: string; statement: SQL }> = {
    slug: {
      ...{ area: 'sites', right: 'write', other: 'knowledge' },
      statement: sql`SELECT app.rename_workspace_slug(${a},'neuer-name')`,
    },
    'lab pages': {
      ...{ area: 'audit', right: 'write', other: 'sites' },
      statement: sql`SELECT app.set_lab_pages(${a},7)`,
    },
    exception: {
      ...{ area: 'audit', right: 'write', other: 'keywords' },
      statement: sql`SELECT data.save_audit_exception(${a},${exception}::jsonb)`,
    },
    schedule: {
      ...{ area: 'automation', right: 'write', other: 'reports' },
      statement: sql`SELECT jobs.create_automation_schedule(${a},${plan},${Date.now() + 9e8}::bigint,0,'[]'::jsonb,0::bigint,9e15::bigint)`,
    },
    messages: {
      ...{ area: 'sites', right: 'write', other: 'automation' },
      statement: sql`SELECT app.mark_automation_notifications_read(${a},'{}'::uuid[])`,
    },
  }
  for (const [name, { area, right, other, statement }] of Object.entries(own))
    await suite.test(name, async () => {
      assert.deepEqual(
        [
          await run(other, right, statement),
          await run(area, 'read', statement),
          await run('any', 'read', statement),
          await run(area, right, statement),
        ],
        ['forbidden', 'forbidden', 'forbidden', 'done'],
      )
    })
})
