import assert from 'node:assert/strict'
import { test } from 'node:test'
import { operatorStatus } from '@crawlfoundry/core'
import { setup } from '../setup.ts'

await test('an internal event never breaks the overview of the operator', async () => {
  await using t = await setup()
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [t.fixture.owner.subject])
  // A delivery that is repeated after a restart writes its own event.
  await t.admin.query(
    "INSERT INTO app.system_event(at,event) VALUES (1000,'module_enabled'),(2000,'keyword_redelivered')",
  )
  const { events } = await operatorStatus(t.app, t.fixture.owner)
  assert.deepEqual(
    events.filter(({ at }) => at <= 2000),
    [{ event: 'module_enabled', at: 1000, by: null }],
  )
})
