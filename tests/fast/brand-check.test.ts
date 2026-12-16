import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { Visibility } from '@crawlfoundry/contracts/visibility'
import { brandReport, isExampleBrand } from '../../apps/web/src/brand-check-data.ts'

const workspaceId = randomUUID()
const prompt = randomUUID()
const time = Date.UTC(2026, 11, 14)
const question = {
  id: prompt,
  workspaceId,
  title: 'Where?',
  kind: 'prompt',
  version: 1,
  createdAt: time,
  updatedAt: time,
  body: { kind: 'prompt', text: 'Where?', market: 'DE', language: 'de', brand: 'Rosen', tracked: false },
}
const answer = {
  id: randomUUID(),
  model: 'Alpha',
  prompt,
  observedAt: time,
  mentioned: false,
  cited: true,
  citations: 1,
  sources: 0,
  followUps: 0,
}
const data = Visibility.parse({
  workspaceId,
  total: 1,
  questions: [question],
  observationsTotal: 3,
  observations: [
    answer,
    { ...answer, id: randomUUID(), model: 'alpha', observedAt: time - 200, mentioned: true },
    { ...answer, id: randomUUID(), model: 'Beta', mentioned: true },
  ],
})

await test('only the fixed example brand can show the template counts', () => {
  assert.equal(isExampleBrand(' Alpenrad '), true)
  assert.equal(isExampleBrand('ALPENRAD'), true)
  for (const name of ['Nordlicht Studio', 'Alpenrad Shop', 'meinAlpenrad', 'Atelier Grün', ''])
    assert.equal(isExampleBrand(name), false)
})

await test('the check uses each latest model answer per prompt, including a measured zero and citation', () => {
  const result = brandReport(data, workspaceId, ' rosen ')
  assert.deepEqual(
    result?.models.map((row) => [row.name, row.mentions, row.total]),
    [
      ['Beta', 1, 1],
      ['Alpha', 0, 1],
    ],
  )
  assert.equal(result?.models[1]?.evidence[0]?.answer.id, answer.id)
  assert.equal(result?.models[1]?.evidence[0]?.answer.cited, true)
  assert.equal(result?.models[1]?.evidence[0]?.prompt.id, prompt)
  assert.deepEqual(
    brandReport({ ...data, observations: [], observationsTotal: 0 }, workspaceId, 'Rosen')?.models,
    [],
  )
})

await test('wrong brand, foreign workspace and unattached answers fail closed', () => {
  assert.equal(brandReport(data, workspaceId, 'Rose'), null)
  assert.equal(brandReport(data, randomUUID(), 'Rosen'), null)
  assert.equal(brandReport({ ...data, questions: [] }, workspaceId, 'Rosen'), null)
  const foreign = Visibility.parse({ ...data, questions: [{ ...question, workspaceId: randomUUID() }] })
  assert.equal(brandReport(foreign, workspaceId, 'Rosen'), null)
})
