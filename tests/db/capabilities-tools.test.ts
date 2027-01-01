import assert from 'node:assert/strict'
import { test } from 'node:test'
import { comparisonOutput } from '@crawlfoundry/contracts/content-comparison'
import { agentServer } from '../agent.ts'
import { comparisonId, comparisonRows } from '../capabilities/content.ts'
import { setup } from '../setup.ts'
import { everyCapability } from './capability-run.ts'

await test('every capability as tool', everyCapability('mcp'))

await test('comparison reads use UUIDs, hide costs and cross two page boundaries', async () => {
  await using t = await setup()
  const { owner, a: site } = t.fixture
  await comparisonRows({ admin: t.admin, owner, site }, 56)
  await using server = await agentServer(t)
  const base = '/api/v1/sites/' + site + '/content/comparisons'
  for (const channel of ['api', 'mcp'] as const) {
    const program = await server.connect(channel, {
      rights: { sites: ['read'], content: ['read'], research: ['read'] },
    })
    const numbers: number[] = []
    for (const page of [1, 2, 3]) {
      const result =
        channel === 'api'
          ? await server.rest(program, 'GET', base + '?page=' + page)
          : await server.call(program, 'content_comparisons', { page })
      assert.equal(result.status, 200, result.text)
      const list = comparisonOutput.list.parse(result.body.data)
      assert.equal(list.total, 56)
      assert.equal(list.visibility, false)
      numbers.push(...list.rows.map((row) => row.number))
    }
    assert.deepEqual(
      numbers,
      Array.from({ length: 56 }, (_, n) => 56 - n),
    )
    const result =
      channel === 'api'
        ? await server.rest(program, 'GET', base + '/' + comparisonId)
        : await server.call(program, 'content_comparison', { id: comparisonId })
    assert.equal(result.status, 200, result.text)
    const row = comparisonOutput.read.parse(result.body.data)
    assert.equal(row.chargedCents, null)
    assert.equal(row.visibility, false)
    assert.match(String(result.body.link), /\/content\/comparisons\/1$/)
    assert.partialDeepStrictEqual(result.body.cost, { cents: 0 })
    assert.ok(JSON.stringify(result.body.missing).includes('no_right'))
    assert.doesNotMatch(result.text, /request_hash|requestHash|private-buyer|buyer_hash/)
  }
})
