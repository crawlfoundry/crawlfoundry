import type { AiEngine } from '@crawlfoundry/contracts/ai-tools'
import type { AiCheck, AiModule } from '@crawlfoundry/contracts/domain-checks'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { decimal, units } from './amount.ts'
import {
  liveAnswerRequest,
  storedAnswersRequest,
  webMoodRequest,
  type AiToolRequest,
} from './providers/dataforseo-ai-tools.ts'

type Place = Pick<Market, 'market' | 'language'>
export type AiStep = {
  module: AiModule
  // One page per engine, so what arrived stays when a later engine fails.
  page: number
  engine?: AiEngine
  maximumUsd: string
  // The judgement reads the answers, so its request exists only after them.
  request: AiToolRequest | null
}
const judgementUsd = '0.020'
// List prices for the estimate before a price is frozen. An answer of Perplexity or
// Claude is priced at its ceiling, because the supplier adds the tokens of the model.
export function aiUnitUsd(id: AiEngine | 'storedAnswers' | 'brandJudgement' | 'webMood') {
  const place = { market: 'DE', language: 'de' } as const
  if (id === 'storedAnswers') return { baseUsd: '0.1', rowUsd: '0.001' }
  if (id === 'brandJudgement') return { baseUsd: judgementUsd, rowUsd: '0' }
  const request =
    id === 'webMood' ? webMoodRequest('x', null, 'price') : liveAnswerRequest(id, 'x', place, 'price')
  return { baseUsd: request.maximumUsd, rowUsd: '0' }
}

export function aiSteps(check: AiCheck, place: Place, tag: string): AiStep[] {
  const once = (module: AiModule, request: AiToolRequest): AiStep => ({
    module,
    page: 1,
    maximumUsd: request.maximumUsd,
    request,
  })
  const ask = (module: AiModule, question: string, engines: readonly AiEngine[]) =>
    engines.map((engine, index): AiStep => {
      const request = liveAnswerRequest(engine, question, place, tag)
      return { module, page: index + 1, engine, maximumUsd: request.maximumUsd, request }
    })
  switch (check.kind) {
    case 'mentions':
      return [
        once(
          'storedAnswers',
          storedAnswersRequest({ topic: check.topic }, place, check.rows, tag, {
            ...(check.engine && { platform: check.engine === 'google' ? 'google' : 'chat_gpt' }),
            ...((check.research || check.engine) && { onlyWithRequests: true }),
          }),
        ),
      ]
    case 'prompt':
      return ask('promptAnswers', check.question, check.engines)
    case 'brand':
      return [
        ...ask('brandKnown', check.questions.known, check.engines),
        ...ask('brandFacts', check.questions.facts, check.engines),
        ...ask('brandTone', check.questions.tone, check.engines),
        ...ask('brandAdvice', check.questions.advice, check.engines),
        { module: 'brandJudgement', page: 1, maximumUsd: judgementUsd, request: null },
        ...(check.mood ? [once('webMood', webMoodRequest(check.brand, check.domain, tag))] : []),
      ]
  }
}
export function aiMaximumUsd(steps: readonly AiStep[]) {
  return decimal(steps.reduce((sum, step) => sum + units(step.maximumUsd), 0n))
}
// What the check stores and what a later check compares.
export function aiScope(check: AiCheck, steps: readonly AiStep[]) {
  const modules = [...new Set(steps.map((step) => step.module))].map((module) => ({ module }))
  const asked = Object.entries(check).filter(([key]) => key !== 'kind' && key !== 'domain')
  return { ...Object.fromEntries(asked), modules }
}
// The way back: what was asked, without the parts that were bought for it.
export const askedOf = (scope: unknown): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(scope as Record<string, unknown>).filter(([key]) => key !== 'modules'),
  )
