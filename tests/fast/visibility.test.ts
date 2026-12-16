import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { Question, type Observation } from '@crawlfoundry/contracts/visibility'
import {
  byAssistant,
  campaignKey,
  dailyMentions,
  promptCounts,
  promptResults,
  sourceDomains,
  summary,
} from '../../apps/web/src/visibility-data.ts'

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

await test('the site overview counts one prompt even when two assistants name the brand', () => {
  const entries = ['Alpha', 'Beta'].flatMap((model) => [
    response({ model, observedAt: today - 7 * day }),
    response({ model, mentioned: true }),
  ])
  assert.deepEqual(promptCounts(entries), { count: 1, total: 1, week: 1 })
  assert.equal(dailyMentions(entries, 'prompts').at(-1)?.value, 1)
  assert.equal(dailyMentions(entries).at(-1)?.value, 2)
  assert.deepEqual(promptCounts([]), { count: 0, total: 0, week: null })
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

await test('calendar gaps stay empty, zero is measured, and repeated answers do not inflate mentions', () => {
  const entries = [
    response({ observedAt: today - 2 * day }),
    response({ observedAt: today - 1, mentioned: true }),
    response({ mentioned: true }),
  ]
  assert.deepEqual(dailyMentions(entries), [
    { date: '2026-12-12', value: 0 },
    { date: '2026-12-13', value: null },
    { date: '2026-12-14', value: 1 },
  ])
  assert.equal(dailyMentions([...entries, response({ observedAt: today - 50 * day })]).length, 28)
  assert.equal(promptResults(question, []).sources, null)
  assert.equal(promptResults(question, [response()]).sources, 0)
})

await test('rank comes from recorded mentions only, domains count each answer once per source kind', () => {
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
  assert.deepEqual(sourceDomains(list), [
    { domain: 'shop.example', citations: 2, sources: 1, answers: [first, other] },
  ])
  const withheld = response({ model: 'Gamma', citations: 1 })
  assert.equal(promptResults(question, [first, withheld]).sources, null)
  assert.equal(sourceDomains([first, withheld]), null)
})
