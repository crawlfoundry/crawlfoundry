import { hc } from 'hono/client'
import type { z } from 'zod'
import { Problem, type Site } from '@crawlfoundry/contracts/access'
import type { KeywordDiscoveryApi } from '@crawlfoundry/server/keyword-discovery'
import {
  CandidatePage,
  DiscoveryBudget,
  DiscoveryOrder,
  DiscoveryOrders,
  DiscoveryQuote,
  FanoutMatrix,
  FanoutModels,
  LiveSuggestions,
  RunList,
  RunSummary,
  SavedCandidates,
  Topics,
  CandidateQuery,
  type ConfirmDiscovery,
  type CreateRun,
  type ExtendRun,
  type LiveSuggest,
  QuoteDiscovery,
  type SaveCandidates,
  type SetDiscoveryBudget,
} from '@crawlfoundry/contracts/keyword-discovery'
import { read, RequestError } from './api.ts'

// Typed client of keyword discovery (.agent-work/staging/keyword-design/API.md).
// Runs are addressed by their number inside the workspace.
export function keywordDiscoveryApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<KeywordDiscoveryApi>('/', { headers }).api.v1.workspaces[':workspaceId'][
    'keyword-discovery'
  ]
  const param = { workspaceId }
  const runParam = (number: number) => ({ workspaceId, number: String(number) })
  const runs = route.runs[':number']
  return {
    list: (signal: AbortSignal) => read(route.runs.$get({ param }, { init: { signal } }), RunList),
    create: (json: CreateRun) => read(route.runs.$post({ param, json }), RunSummary),
    get: (number: number, signal: AbortSignal) =>
      read(runs.$get({ param: runParam(number) }, { init: { signal } }), RunSummary),
    extend: (number: number, json: ExtendRun) =>
      read(runs.seeds.$post({ param: runParam(number), json }), RunSummary),
    candidates: (number: number, json: z.input<typeof CandidateQuery>, signal: AbortSignal) =>
      read(
        runs.candidates.$post(
          { param: runParam(number), json: CandidateQuery.parse(json) },
          { init: { signal } },
        ),
        CandidatePage,
      ),
    topics: (number: number, signal: AbortSignal) =>
      read(runs.topics.$get({ param: runParam(number) }, { init: { signal } }), Topics),
    fanout: (number: number, signal: AbortSignal) =>
      read(runs.fanout.$get({ param: runParam(number) }, { init: { signal } }), FanoutMatrix),
    save: (number: number, json: SaveCandidates) =>
      read(runs.save.$post({ param: runParam(number), json }), SavedCandidates),
    quote: (number: number, json: z.input<typeof QuoteDiscovery>) =>
      read(
        runs.quotes.$post({ param: runParam(number), json: QuoteDiscovery.parse(json) }),
        DiscoveryQuote,
      ),
    // The key stays the same when the person retries the same confirmation.
    confirm: (number: number, json: ConfirmDiscovery, key: string) =>
      read(
        runs.orders.$post({ param: runParam(number), json }, { headers: { 'Idempotency-Key': key } }),
        DiscoveryOrder,
      ),
    orders: (number: number, signal: AbortSignal) =>
      read(runs.orders.$get({ param: runParam(number) }, { init: { signal } }), DiscoveryOrders),
    models: (signal: AbortSignal) =>
      read(route['fanout-models'].$get({ param }, { init: { signal } }), FanoutModels),
    budget: (signal: AbortSignal) =>
      read(route.budget.$get({ param }, { init: { signal } }), DiscoveryBudget),
    setBudget: (json: SetDiscoveryBudget) => read(route.budget.$put({ param, json }), DiscoveryBudget),
    suggest: (json: LiveSuggest, signal: AbortSignal) =>
      read(route.suggest.$post({ param, json }, { init: { signal } }), LiveSuggestions),
    // CSV text of the filtered run, every page, in the chosen order.
    exportCsv: async (number: number, json: z.input<typeof CandidateQuery>) => {
      const response = await runs.export
        .$post({ param: runParam(number), json: CandidateQuery.parse(json) })
        .catch(() => {
          throw new RequestError('network')
        })
      if (!response.ok) return read(Promise.resolve(response), Problem).then(() => '')
      return response.text()
    },
  }
}
export type KeywordDiscoveryClient = ReturnType<typeof keywordDiscoveryApi>
