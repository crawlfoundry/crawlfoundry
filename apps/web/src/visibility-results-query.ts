import type { z } from 'zod'
import type { Question } from '@crawlfoundry/contracts/visibility'
import type { AnswerHistoryQuery } from '@crawlfoundry/contracts/visibility-export'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

// Every stored answer to the shown questions, not only the page the lists hold.
const period = { days: 540 }

export function useAnswerResults(questions: Question[], day: string) {
  const { client, site } = usePage()
  const prompts = questions.map((question) => question.id)
  return useSiteQuery(
    ['visibility-results', prompts, { day, part: 'results' }],
    async (signal) => {
      const data = await client.answerResults({ period, prompts, ...(day && { day }) }, signal)
      if (data.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return data
    },
    true,
    (data) => data.waiting > 0,
  )
}

// The stored answers to these questions page by page. Another filter keeps the shown ones until its own
// arrive, other questions never do.
export function useAnswerHistory(
  questions: Question[],
  view: Omit<z.input<typeof AnswerHistoryQuery>, 'prompts'>,
) {
  const { client, site } = usePage()
  const prompts = questions.map((question) => question.id)
  return useSiteQuery(
    ['visibility-history', prompts, { ...view, part: 'history' }],
    async (signal) => {
      const data = await client.answerHistory({ ...view, prompts }, signal)
      if (data.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return data
    },
    true,
    (data) => data.waiting > 0,
  )
}

export function useAnswerChanges(questions: Question[], day: string, base: string) {
  const { client, site } = usePage()
  const prompts = questions.map((question) => question.id)
  return useSiteQuery(
    ['visibility-changes', prompts, { day, base, part: 'changes' }],
    async (signal) => {
      const data = await client.answerChanges(
        { period, prompts, ...(day && { day }), ...(base && { base }) },
        signal,
      )
      if (data.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return data
    },
    true,
    (data) => data.waiting > 0,
  )
}
