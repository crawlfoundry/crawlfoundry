import assert from 'node:assert/strict'
import { test } from 'node:test'
import { explorationAnswers } from '@crawlfoundry/contracts/ai-exploration'
import { brandTable } from '@crawlfoundry/contracts/ai-tools-report'
import {
  appProviders,
  ExplorationProviderResult,
  LiveVisibilityProvider,
} from '@crawlfoundry/contracts/visibility'

const result = (provider: string, change: object = {}) =>
  ExplorationProviderResult.parse({
    provider,
    label: 'Eigenes Modell',
    model: 'model-1',
    state: 'completed',
    response: 'Beliebt sind **Grünhof** und **Gartenwerk**.',
    citations: ['https://www.gartenforum.example/thema'],
    sources: ['https://www.gartenforum.example/thema', 'https://gartenwerk.example/stauden'],
    followUps: ['stauden kaufen'],
    brands: ['Grünhof', 'Gartenwerk'],
    mentioned: true,
    cited: true,
    maximumCents: 3,
    chargedCents: 1,
    actualUsd: null,
    ...change,
  })
const run = (results: ExplorationProviderResult[]) =>
  explorationAnswers({ results, createdAt: 1000, finishedAt: 2000 })

await test('every provider of an old question stays readable under its own name', () => {
  const { options } = LiveVisibilityProvider
  const answers = run(options.map((provider) => result(provider)))
  assert.equal(answers.length, options.length)
  // Answers of the apps arrive later, so the explorer never holds one.
  for (const provider of appProviders) assert.throws(() => result(provider))
  assert.equal(new Set(answers.map((answer) => answer.engine)).size, answers.length)
  for (const answer of answers) {
    assert.deepEqual(
      answer.sources.map((source) => source.domain),
      ['gartenforum.example', 'gartenwerk.example'],
    )
    assert.deepEqual(answer.searches, ['stauden kaufen'])
    assert.equal(answer.at, 2000)
    assert.equal(answer.failed, undefined)
    assert.equal(
      answer.label,
      answer.engine === 'openrouter' || answer.engine === 'local' ? 'Eigenes Modell' : undefined,
    )
  }
  assert.equal(brandTable(answers, 'Gartenwerk').own?.named, answers.length)
})

await test('a failed or unresolved request never counts as an answer', () => {
  const answers = run([
    result('openai'),
    ...(['failed', 'unavailable', 'invalid', 'unresolved'] as const).map((state, i) =>
      result(['gemini', 'perplexity', 'anthropic', 'google_ai_overview'][i]!, { state }),
    ),
  ])
  assert.equal(brandTable(answers, 'Gartenwerk').answered, 1)
  assert.deepEqual(
    answers.map((answer) => answer.failed ?? false),
    [false, true, true, true, true],
  )
  assert.ok(answers.slice(1).every((answer) => answer.answer === null))
})
