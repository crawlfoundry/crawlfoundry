import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AiCheck, aiModules } from '@crawlfoundry/contracts/domain-checks'
import { aiMaximumUsd, aiScope, aiSteps } from '../../packages/core/src/ai-check-plan.ts'

const place = { market: 'DE', language: 'de' } as const
const questions = {
  known: 'Wer ist X?',
  facts: 'Wo sitzt X?',
  tone: 'Ist X gut?',
  advice: 'Welche Anbieter?',
}
const plan = (input: unknown) => {
  const check = AiCheck.parse(input)
  const steps = aiSteps(check, place, 'a')
  return { steps, maximum: aiMaximumUsd(steps), scope: aiScope(check, steps) }
}
const brand = { kind: 'brand', domain: null, brand: 'X', questions, facts: [], mood: true }

await test('every AI tool states its modules and the sum of its requests', () => {
  const mentions = plan({ kind: 'mentions', domain: 'www.fremd.example', topic: 'Kaffee', rows: 100 })
  assert.equal(Number(mentions.maximum), 0.2)
  const prompt = plan({
    kind: 'prompt',
    domain: null,
    brand: null,
    question: 'Wo?',
    engines: ['claude', 'chatgpt'],
  })
  assert.equal(Number(prompt.maximum), 0.124)
  assert.deepEqual(
    prompt.steps.map((s) => [s.page, s.engine]),
    [
      [1, 'chatgpt'],
      [2, 'claude'],
    ],
  )
  // Four questions to six engines, the judgement and the mood.
  const all = plan({
    ...brand,
    engines: ['chatgpt', 'gemini', 'aiMode', 'aiOverview', 'perplexity', 'claude'],
  })
  assert.equal(Number(all.maximum), 0.714)
  const named = [mentions, prompt, all].flatMap((p) => p.scope.modules.map((m) => m.module))
  assert.deepEqual(named.sort(), [...aiModules].sort())
})
await test('other engines or facts are another check, their order is not', () => {
  const scope = (extra: object) =>
    JSON.stringify(plan({ ...brand, engines: ['gemini', 'chatgpt'], ...extra }).scope)
  assert.equal(scope({}), scope({ engines: ['chatgpt', 'gemini'] }))
  assert.notEqual(scope({}), scope({ engines: ['chatgpt'] }))
  assert.notEqual(scope({}), scope({ facts: [{ label: 'Sitz', value: 'Bonn' }] }))
})
