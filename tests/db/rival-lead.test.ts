// Who took the lead from whom: the places before and after the change, as of the newest measurement.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addReading, importKeywords } from '@crawlfoundry/core'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { agentServer } from '../agent.ts'
import { setup } from '../setup.ts'
import { at, iso, keywords, page, today } from './rankings-fixture.ts'

await test('a duel names the places before the lead changed and the newest day', async () => {
  await using t = await setup()
  await using server = await agentServer(t)
  const { a, owner } = t.fixture
  const saved = await importKeywords(t.app, owner, a, keywords([{ phrase: 'Rosen', topic: null }]))
  const [id = assert.fail()] = saved.ids
  // The rival keeps place 5, the website passes it ten days ago and stays ahead.
  for (const [day, own] of [
    [20, 9],
    [10, 2],
    [1, 3],
  ] as const)
    await addReading(t.app, owner, a, {
      id,
      reading: {
        ...{ kind: 'serp', source: 'manual', costCents: 0, observedAt: at(today - day) },
        value: {
          depth: 10,
          results: Array.from({ length: 10 }, (_, i) => ({
            ...{ absolute: i + 1, organic: i + 1, title: 'Titel ' + i },
            url: i + 1 === own ? page('rosen') : `https://rival${i}.example/`,
          })),
        },
      },
    })
  const pool = competitorPoolService(t.app)
  await pool.change(owner, a, { domain: 'rival4.example', state: 'confirmed' })
  await pool.change(owner, a, { domain: 'rival5.example', state: 'suggested' })
  const program = await server.connect('mcp')
  const read = async (input: object) => {
    const { body, text } = await server.call(program, 'competitors_get', { site: a, ...input })
    assert.ok(body.data, text)
    return body as { data: Record<string, unknown>; asOf: string; page: { total: number } }
  }
  const duel = await read({ view: 'duel', domain: 'rival4.example', period: '1m' })
  assert.deepEqual(duel.data.recent, [
    {
      ...{ phrase: 'Rosen', day: iso(today - 10), a: 2, b: 5, leader: 'a' },
      before: { day: iso(today - 20), a: 9, b: 5 },
    },
  ])
  assert.equal(duel.asOf.slice(0, 10), iso(today - 1))

  // The total belongs to the state that was asked for, the counts to all of them.
  const list = await read({ view: 'list' })
  assert.partialDeepStrictEqual(list, { data: { state: 'confirmed', counts: { confirmed: 1 } } })
  assert.equal(list.page.total, 1)
})
