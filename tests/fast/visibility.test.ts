import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { Question, type Observation } from '@crawlfoundry/contracts/visibility'
import { answerDifferences } from '@crawlfoundry/contracts/visibility-export'
import { byAssistant, campaignKey, promptResults, summary } from '../../apps/web/src/visibility-data.ts'

const prompt = DocumentId.parse(randomUUID())
const second = DocumentId.parse(randomUUID())
const today = Date.UTC(2026, 11, 14, 9)
const day = 86_400_000
const question = Question.parse({
  id: prompt,
  workspaceId: randomUUID(),
  title: 'Which retailer?',
  kind: 'prompt',
  version: 1,
  createdAt: today,
  updatedAt: today,
  body: {
    kind: 'prompt',
    text: 'Which retailer?',
    market: 'DE',
    language: 'de',
    brand: 'Example',
    tracked: true,
  },
})
function response(fields: Partial<Observation> = {}): Observation {
  return {
    id: DocumentId.parse(randomUUID()),
    origin: 'unknown',
    prompt,
    model: 'Alpha',
    observedAt: today,
    mentioned: false,
    cited: false,
    citations: 0,
    sources: 0,
    followUps: 0,
    ...fields,
  }
}

await test('campaigns respect brand, market and language and keep case variants together', () => {
  const base = question.body
  const key = campaignKey(base)
  assert.equal(campaignKey({ ...base, brand: 'EXAMPLE ' }), key)
  assert.notEqual(campaignKey({ ...base, market: 'AT' }), key)
  assert.notEqual(campaignKey({ ...base, language: 'en' }), key)
  assert.notEqual(campaignKey({ ...base, brand: 'Different' }), key)
})

await test('a weekly change requires complete, comparable weeks and uses the latest responses in each', () => {
  const first = response({ observedAt: today - 9 * day, mentioned: true })
  const previous = response({ observedAt: today - 7 * day })
  const earlier = response({ observedAt: today - day, mentioned: true })
  const current = response({ model: 'alpha', mentioned: true })
  const entries = [earlier, previous, current, first]
  assert.equal(summary(entries).change, 0)
  assert.equal(byAssistant(entries).length, 1)
  assert.equal(byAssistant(entries)[0]?.week, 1)
  assert.equal(byAssistant([...entries, response({ prompt: second })])[0]?.week, null)
  assert.equal(byAssistant([current, response({ observedAt: today - 14 * day })])[0]?.week, null)
  assert.equal(
    byAssistant([current, response({ observedAt: today - 7 * day, mentioned: true })])[0]?.week,
    0,
  )
  assert.equal(byAssistant([response(), first])[0]?.week, -1)
})

await test('no answer is unknown and an answer without links is zero', () => {
  assert.equal(promptResults(question, []).sources, null)
  assert.equal(promptResults(question, [response()]).sources, 0)
})

await test('rank comes from recorded mentions only', () => {
  const url = 'https://shop.example/one'
  const first = response({
    mentioned: true,
    mentionRank: 2,
    citations: 2,
    citationUrls: [url, 'https://shop.example/two'],
    sources: 1,
    sourceUrls: ['https://shop.example/extra'],
  })
  const other = response({
    model: 'Beta',
    mentioned: true,
    mentionRank: 4,
    citations: 1,
    citationUrls: [url],
  })
  const list = [first, other, response({ observedAt: today - 1, mentioned: true, mentionRank: 1 })]
  assert.equal(promptResults(question, list).rank, 2)
  assert.equal(promptResults(question, list).sources, 3)
  assert.equal(promptResults(question, [first, response({ model: 'Beta', mentioned: true })]).rank, null)
  assert.equal(promptResults(question, [response({ mentionRank: 1 })]).rank, null)
  const withheld = response({ model: 'Gamma', citations: 1 })
  assert.equal(promptResults(question, [first, withheld]).sources, null)
})

await test('tracking compares only matching pairs and excludes newer or equal baselines', () => {
  const old = response({ observedAt: today - day, mentioned: true, mentionRank: 4 })
  const row = response({ mentioned: true, cited: true, mentionRank: 2 })
  assert.deepEqual(
    answerDifferences([row, response({ prompt: second }), response({ model: 'Beta' })], [old]),
    [{ row, old, mention: 0, citation: 1, rank: 2 }],
  )
  assert.deepEqual(answerDifferences([old], [row]), [])
  assert.deepEqual(answerDifferences([row], [row]), [])
  assert.equal(answerDifferences([response()], [old])[0]?.mention, -1)
})
