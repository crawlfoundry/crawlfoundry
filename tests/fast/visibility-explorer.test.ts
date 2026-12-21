import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ranking } from '../../apps/web/src/visibility-explorer-ranking.ts'

await test('Explorer ranks each brand and cited hostname once per completed model', () => {
  const results = [
    {
      state: 'completed',
      brands: ['B', 'Oak', 'oak'],
      citations: ['https://oak.example/a', 'https://oak.example/b'],
    },
    { state: 'failed', brands: ['B'], citations: ['https://bad.example/'] },
    { state: 'completed', brands: ['OAK'], citations: ['https://oak.example/c'] },
  ] as const
  const rows = results.map((r) => ({ ...r, brands: [...r.brands], citations: [...r.citations] }))
  assert.deepEqual(ranking(rows, 'brands'), [
    { name: 'Oak', hits: new Set([0, 2]) },
    { name: 'B', hits: new Set([0]) },
  ])
  assert.deepEqual(ranking(rows, 'citations'), [{ name: 'oak.example', hits: new Set([0, 2]) }])
})
