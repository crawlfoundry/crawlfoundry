import { hc } from 'hono/client'
import type { z } from 'zod'
import { Problem, type Site } from '@crawlfoundry/contracts/access'
import type { KeywordDiscoveryApi } from '@crawlfoundry/server/keyword-discovery'
import {
  CandidateDetail,
  CandidatePage,
  CompetitorSuggestions,
  DeletedRun,
  DiscoveryBudget,
  DiscoveryOrder,
  DiscoveryOrders,
  DiscoveryPreview,
  discoveryPreviewHeader,
  DiscoveryPrice,
  DiscoveryQuote,
  DiscoveryReceipt,
  EditCandidates,
  EditedCandidates,
  FanoutMatrix,
  FanoutModels,
  LiveSuggestions,
  RunList,
  RunSummary,
  SavedCandidates,
  type StartMarket,
  SearchConsoleStarts,
  Topics,
  CandidateQuery,
  type ConfirmDiscovery,
  type CreateRun,
  type ExtendRun,
  type LiveSuggest,
  RunListQuery,
  PriceDiscovery,
  QuoteDiscovery,
  SaveCandidates,
  type UpdateRun,
} from '@crawlfoundry/contracts/keyword-discovery'
import { Cancellation } from '@crawlfoundry/contracts/cancellation'
import { QuestionSources } from '@crawlfoundry/contracts/connect-link'
import { quietHeaders } from './api.ts'
import { bare, budgets, read, write, RequestError } from './api-response.ts'

// Typed client of keyword discovery (docs/keyword-discovery.md).
// Runs are addressed by their number inside the workspace.
export function keywordDiscoveryApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { ...budgets, 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<KeywordDiscoveryApi>('/', { headers }).api.v1.workspaces[':workspaceId'][
    'keyword-discovery'
  ]
  const param = { workspaceId }
  const runParam = (number: number) => ({ workspaceId, number: String(number) })
  const runs = route.runs[':number']
  return {
    list: (signal: AbortSignal) => read(route.runs.$get({ param }, { init: { signal } }), RunList),
    // One page of runs, newest first, with total.
    listPage: (json: RunListQuery, signal: AbortSignal) =>
      read(
        route.runs.list.$post({ param, json: RunListQuery.parse(json) }, { init: { signal } }),
        RunList,
      ),
    create: (json: CreateRun) => write(route.runs.$post({ param, json }), RunSummary),
    get: (number: number, signal: AbortSignal) =>
      read(runs.$get({ param: runParam(number) }, { init: { signal } }), RunSummary),
    // Name, pin and note of a run.
    update: (number: number, json: UpdateRun) =>
      write(runs.$patch({ param: runParam(number), json }), RunSummary),
    // Moves a run to the trash. A run with open orders or an open hold answers 409.
    remove: (number: number) => write(runs.$delete({ param: runParam(number) }), DeletedRun),
    extend: (number: number, json: ExtendRun) =>
      write(runs.seeds.$post({ param: runParam(number), json }), RunSummary),
    candidates: (number: number, json: z.input<typeof CandidateQuery>, signal: AbortSignal) =>
      read(
        runs.candidates.$post(
          { param: runParam(number), json: CandidateQuery.parse(json) },
          { init: { signal } },
        ),
        CandidatePage,
      ),
    // Hides rows or shows them again.
    edit: (number: number, json: EditCandidates) =>
      write(
        runs.candidates.$patch({ param: runParam(number), json: EditCandidates.parse(json) }),
        EditedCandidates,
      ),
    // Position history and related candidates of one candidate. Free.
    detail: (number: number, key: string, signal: AbortSignal) =>
      read(
        runs.detail.$post({ param: runParam(number), json: { key } }, { init: { signal } }),
        CandidateDetail,
      ),
    topics: (number: number, signal: AbortSignal) =>
      read(runs.topics.$get({ param: runParam(number) }, { init: { signal } }), Topics),
    fanout: (number: number, signal: AbortSignal) =>
      read(runs.fanout.$get({ param: runParam(number) }, { init: { signal } }), FanoutMatrix),
    save: (number: number, json: SaveCandidates) =>
      write(
        runs.save.$post({ param: runParam(number), json: SaveCandidates.parse(json) }),
        SavedCandidates,
      ),
    preview: (number: number, json: QuoteDiscovery, signal: AbortSignal) =>
      read(
        runs.preview.$post(
          { param: runParam(number), json: QuoteDiscovery.parse(json) },
          { init: { signal } },
        ),
        DiscoveryPreview,
      ),
    quote: (number: number, json: QuoteDiscovery, previewId: string) =>
      read(
        runs.quotes.$post(
          { param: runParam(number), json: QuoteDiscovery.parse(json) },
          { headers: { [discoveryPreviewHeader]: previewId } },
        ),
        DiscoveryQuote,
      ),
    // Highest competitor price before a domain is chosen. Creates no offer.
    price: (number: number, json: z.input<typeof PriceDiscovery>, signal: AbortSignal) =>
      read(
        runs.price.$post(
          { param: runParam(number), json: PriceDiscovery.parse(json) },
          { init: { signal } },
        ),
        DiscoveryPrice,
      ),
    receipt: (number: number, id: string, signal: AbortSignal) =>
      read(
        runs.orders[':id'].receipt.$get({ param: { ...runParam(number), id } }, { init: { signal } }),
        DiscoveryReceipt,
      ),
    // The key stays the same when the person retries the same confirmation.
    confirm: (number: number, json: ConfirmDiscovery, key: string, quietCents?: number) =>
      read(
        runs.orders.$post(
          { param: runParam(number), json },
          { headers: { 'Idempotency-Key': key, ...quietHeaders(quietCents) } },
        ),
        DiscoveryOrder,
      ),
    orders: (number: number, signal: AbortSignal) =>
      read(runs.orders.$get({ param: runParam(number) }, { init: { signal } }), DiscoveryOrders),
    // Stops a running order. Answered requests stay charged, the rest is released.
    cancelOrder: (id: string) =>
      read(route.orders[':id'].cancel.$post({ param: { ...param, id } }, bare), Cancellation),
    // Which bought sources of questions are open right now, free.
    questionSources: (signal: AbortSignal) =>
      read(
        route['question-sources'].$post({ param, json: { ai: true } }, { init: { signal } }),
        QuestionSources,
      ),
    models: (signal: AbortSignal) =>
      read(route['fanout-models'].$get({ param }, { init: { signal } }), FanoutModels),
    // Free starting points and competitor suggestions from stored data.
    starts: (signal: AbortSignal, region?: StartMarket) =>
      region
        ? read(
            route['search-console'].$post({ param, json: region }, { init: { signal } }),
            SearchConsoleStarts,
          )
        : read(route['search-console'].$get({ param }, { init: { signal } }), SearchConsoleStarts),
    competitors: (signal: AbortSignal) =>
      read(route.competitors.$get({ param }, { init: { signal } }), CompetitorSuggestions),
    budget: (signal: AbortSignal) =>
      read(route.budget.$get({ param }, { init: { signal } }), DiscoveryBudget),
    suggest: (json: LiveSuggest, signal: AbortSignal) =>
      read(route.suggest.$post({ param, json }, { init: { signal } }), LiveSuggestions),
    // CSV text of the filtered run, every page, in the chosen order.
    exportCsv: async (number: number, json: z.input<typeof CandidateQuery>) => {
      const response = await runs.export
        .$post({ param: runParam(number), json: CandidateQuery.parse(json) })
        .catch(() => {
          throw new RequestError('network')
        })
      if (!response.ok) await read(Promise.resolve(response), Problem)
      return { text: await response.text(), omitted: Number(response.headers.get('X-Omitted-Keywords')) }
    },
  }
}
export type KeywordDiscoveryClient = ReturnType<typeof keywordDiscoveryApi>
