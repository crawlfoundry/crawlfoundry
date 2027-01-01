import { useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { Site } from '@crawlfoundry/contracts/access'
import type { BulkSave } from '@crawlfoundry/contracts/agent/bulk-checks'
import { Cancellation } from '@crawlfoundry/contracts/cancellation'
import {
  AnswerOffer,
  EvaluationOrdered,
  EvaluationOrders,
  EvaluationQuote,
  EvaluationRestored,
  EvaluationTrashed,
  CheckCandidates,
  CheckMarked,
  CheckPage,
  CheckPoints,
  CheckSaved,
  CheckTargets,
  ProfileBoard,
  ReviewPage,
  TrendCourse,
  TrendPage,
  WrittenAnswer,
  type AskEvaluation,
  type BuyEvaluation,
  type CandidatesInput,
  type CheckedFilter,
  type CheckMarks,
  type CheckQuery,
  type EvaluationTrash,
  type ProfileQuery,
  type ReviewQuery,
  type TrendQuery,
  type WriteAnswer,
} from '@crawlfoundry/contracts/evaluations'
import type { EvaluationApi } from '@crawlfoundry/server/evaluations'
import { bare, budgets, read, write } from './api-response.ts'
import { usePage } from './context.ts'
import type { Locale } from './messages.ts'

// Typed client of the market data that belongs to no research: search trends, checks of many
// domains, listings and reviews.
export function evaluationsApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { ...budgets, 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<EvaluationApi>('/', { headers }).api.v1.workspaces[':workspaceId'].evaluations
  const param = { workspaceId }
  return {
    quote: (json: AskEvaluation, signal: AbortSignal) =>
      read(route.quotes.$post({ param, json }, { init: { signal } }), EvaluationQuote),
    // key: the same one for a repeated answer, so nothing is bought twice.
    buy: (json: BuyEvaluation, key: string) =>
      read(
        route.orders.$post({ param, json }, { headers: { 'Idempotency-Key': key } }),
        EvaluationOrdered,
      ),
    orders: (signal: AbortSignal) =>
      read(route.orders.$get({ param }, { init: { signal } }), EvaluationOrders),
    cancel: (orderId: string) =>
      read(
        route.orders[':orderId'].cancel.$post({ param: { workspaceId, orderId } }, bare),
        Cancellation,
      ),
    trash: (json: EvaluationTrash) => write(route.trash.$post({ param, json }), EvaluationTrashed),
    restore: (ids: string[]) =>
      write(route.trash.restore.$post({ param, json: { ids } }), EvaluationRestored),
    trends: (json: TrendQuery, signal: AbortSignal) =>
      read(route.trends.$post({ param, json }, { init: { signal } }), TrendPage),
    trend: (trendId: string, signal: AbortSignal) =>
      read(
        route.trends[':trendId'].$get({ param: { workspaceId, trendId } }, { init: { signal } }),
        TrendCourse,
      ),
    checks: (json: CheckQuery, signal: AbortSignal) =>
      read(route.checks.$post({ param, json }, { init: { signal } }), CheckPage),
    checkPoints: (json: CheckedFilter, signal: AbortSignal) =>
      read(route.checks.points.$post({ param, json }, { init: { signal } }), CheckPoints),
    checkTargets: (json: CheckedFilter) =>
      read(route.checks.targets.$post({ param, json }), CheckTargets),
    candidates: (json: CandidatesInput, signal: AbortSignal) =>
      read(route.checks.candidates.$post({ param, json }, { init: { signal } }), CheckCandidates),
    // Free of charge, from figures that are still fresh.
    saveCheck: (json: BulkSave) => write(route.checks.save.$post({ param, json }), CheckSaved),
    mark: (json: CheckMarks) => write(route.checks.marks.$post({ param, json }), CheckMarked),
    profiles: (json: ProfileQuery, signal: AbortSignal) =>
      read(route.profiles.$post({ param, json }, { init: { signal } }), ProfileBoard),
    reviews: (json: ReviewQuery, signal: AbortSignal) =>
      read(route.reviews.$post({ param, json }, { init: { signal } }), ReviewPage),
    // What a suggested answer costs, and one paid call for it.
    // payWith: from the balance, although an own AI is chosen.
    answer: (reviewId: string, signal: AbortSignal, payWith?: 'wallet') => {
      const { answer } = route.reviews[':reviewId']
      const review = { param: { workspaceId, reviewId } }
      const init = { init: { signal } }
      return read(
        payWith ? answer.quote.$post({ ...review, json: { payWith } }, init) : answer.$get(review, init),
        AnswerOffer,
      )
    },
    writeAnswer: (reviewId: string, json: WriteAnswer) =>
      read(
        route.reviews[':reviewId'].answer.$post({ param: { workspaceId, reviewId }, json }),
        WrittenAnswer,
      ),
  }
}
export const dayText = (at: number, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
export function useEvaluations() {
  const { data, site } = usePage()
  const { session } = data.identity
  return useMemo(() => evaluationsApi(session, site), [session, site])
}
// Everything shown is read once more. Marks and purchases change it without a new revision of the
// website.
export function useReload() {
  const queries = useQueryClient()
  const { feed } = usePage()
  return () => {
    queries.invalidateQueries({ queryKey: ['feature'] }).catch(() => undefined)
    feed.refresh()
  }
}
