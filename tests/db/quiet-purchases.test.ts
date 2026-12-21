import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { account } from '@crawlfoundry/database'
import { setup } from '../setup.ts'
import { code, world } from './keyword-discovery-fixture.ts'

await test('discovery checks the one confirmed amount against the latest preference before a new admission only', async () => {
  await using t = await setup()
  await using w = await world(t)
  const { owner, a } = t.fixture
  const { number } = await w.start()
  const { id, maximumCents, priceVersion } = await w.discovery.quote(owner, a, number, {
    kind: 'metrics',
  })
  const key = randomUUID()
  const order = (quietCents?: number) =>
    w.discovery.confirm(
      owner,
      a,
      number,
      key,
      { id, maximumCents, priceVersion, confirmed: true },
      quietCents,
    )
  const save = (quiet: boolean, limitCents: number) =>
    account.update(t.app, owner, { action: 'purchases', purchases: { quiet, limitCents } })
  assert.ok(maximumCents > 0 && maximumCents < 10)
  assert.equal(await code(() => order(maximumCents + 1)), 'conflict')
  await save(false, 10)
  assert.equal(await code(() => order(maximumCents)), 'conflict')
  await save(true, maximumCents)
  assert.equal(await code(() => order(maximumCents)), 'conflict')
  await save(true, maximumCents + 1)
  const placed = await order(maximumCents)
  assert.equal(placed.state, 'queued')
  await save(false, 0)
  assert.deepEqual(await order(maximumCents), placed)
  assert.deepEqual(await order(), placed)
  assert.equal(w.posts(), 0)
})
