import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { moduleQuery } from '../../packages/core/src/modules.ts'
import { setup } from '../setup.ts'

await test('a read outlasts orders that arrive one after another', async () => {
  await using t = await setup()
  const { a, owner } = t.fixture
  let reads = 0
  // Every read meets a change until `calm` of them passed.
  const read = (calm: number, change: string) => {
    reads = 0
    return moduleQuery('keywords', t.app, owner, a, z.number(), async () => {
      if (++reads <= calm) await t.admin.query(change, [a])
      return reads
    })
  }
  const arrival = 'UPDATE app.workspace SET revision=revision+1 WHERE id=$1'
  assert.equal(await read(0, arrival), 1)
  assert.equal(await read(5, arrival), 6)
  // A website that never rests still answers.
  await assert.rejects(read(Infinity, arrival), /conflict/)
  assert.equal(reads, 6)
  // A feature that is gone ends the read at once.
  await assert.rejects(
    read(
      Infinity,
      `UPDATE app.organization SET disabled_modules='{keywords}'
       WHERE id=(SELECT organization_id FROM app.workspace WHERE id=$1)`,
    ),
    /forbidden|not_found|module/,
  )
  assert.equal(reads, 1)
})
