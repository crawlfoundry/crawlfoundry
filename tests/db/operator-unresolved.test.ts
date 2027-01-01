import assert from 'node:assert/strict'
import { test } from 'node:test'
import { operatorBoardService } from '@crawlfoundry/core/operator-board'
import { setup } from '../setup.ts'
import { interrupted } from './keyword-discovery-fixture.ts'

await test('a failed discovery with a missing receipt is one unresolved run', async () => {
  await using t = await setup()
  await using w = await interrupted(t)
  const { owner, org } = t.fixture
  await t.admin.query('UPDATE app.installation SET operator_id=$1', [owner.subject])
  await t.admin.query('UPDATE data.discovery_task SET held_until=1 WHERE id=$1', [w.job.id])
  assert.equal((await w.runner.sweep()).released, 1)
  const started = Date.now() - 7200000
  await t.admin.query(
    `UPDATE data.discovery_task SET state='failed',created_at=$2,accepted_at=$2,finished_at=$2::bigint+1000
     WHERE id=$1 AND held_cents=0`,
    [w.job.id, started],
  )
  assert.equal((await w.current())?.state, 'failed')
  const board = operatorBoardService(t.app)
  const since = started - 1
  const runs = await board.runs(owner, { state: 'all', since, cursor: null })
  assert.deepEqual(
    runs.items.filter((r) => r.id === w.job.id).map((r) => r.state),
    ['unresolved'],
  )
  const causes = await board.causes(owner, since)
  for (const boundary of [started, started + 1]) {
    assert.deepEqual((await board.causes(owner, boundary)).items, causes.items)
  }
  const recent = await board.runs(owner, { state: 'all', since: started + 1, cursor: null })
  assert.ok(!recent.items.some((r) => r.id === w.job.id))
  assert.deepEqual(causes.items[0], {
    state: 'unresolved',
    reason: null,
    runs: 1,
    organizations: 1,
    oldestAt: started,
    maximumCents: w.quote.maximumCents,
  })
  assert.deepEqual((await board.organization(owner, org)).open, {
    runs: 1,
    maximumCents: w.quote.maximumCents,
  })
})
