import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import { lazySchema } from '../../apps/web/src/lazy-schema.ts'

await test('a lazy schema is built on first use only and then behaves like the schema itself', () => {
  let built = 0
  const Name = lazySchema(() => {
    built++
    return z.object({ name: z.string().max(3) }).strict()
  })
  assert.equal(built, 0)
  const Team = z.object({ lead: Name, others: Name.array().optional() })
  assert.deepEqual(Team.parse({ lead: { name: 'Ada' } }), { lead: { name: 'Ada' } })
  assert.equal(Team.safeParse({ lead: { name: 'Adam' } }).success, false)
  assert.equal(Name.safeParse({ name: 'Ada', extra: 1 }).success, false)
  assert.ok(Name.extend({ age: z.number() }).safeParse({ name: 'Ada', age: 1 }).success)
  assert.ok(Name instanceof z.ZodObject)
  assert.equal(built, 1)
})
