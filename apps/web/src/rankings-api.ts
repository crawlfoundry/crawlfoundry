import { hc } from 'hono/client'
import type { z } from 'zod'
import { Problem, type Site } from '@crawlfoundry/contracts/access'
import type { RankingApi } from '@crawlfoundry/server/rankings'
import {
  CompetitorQuery,
  CompetitorTimeline,
  CompetitorTimelineQuery,
  ExportQuery,
  MeasurePrice,
  MeasurePriceRequest,
  MeasureQuotes,
  MeasureRequest,
  SaveView,
  SavedViews,
  FixedCompetitors,
  KeywordHistory,
  KeywordTableQuery,
  RankingCompetitors,
  RankingMovers,
  RankingQuery,
  RankingSummary,
  RankingTable,
  RankingTimeline,
  type AddCompetitor,
  type HistoryQuery,
  type RemoveCompetitor,
  type RemoveView,
  type RetryRequest,
  type ViewArea,
} from '@crawlfoundry/contracts/rankings'
import { read, RequestError } from './api.ts'

// Typed client of the rankings read model (.agent-work/staging/rank-design/API.md).
// Every list is paged, sorted and filtered on the server.
export function rankingsApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<RankingApi>('/', { headers }).api.v1.workspaces[':workspaceId'].rankings
  const param = { workspaceId }
  const init = (signal?: AbortSignal) => ({ init: { signal: signal ?? null } })
  return {
    summary: (json: z.input<typeof RankingQuery>, signal?: AbortSignal) =>
      read(route.summary.$post({ param, json: RankingQuery.parse(json) }, init(signal)), RankingSummary),
    timeline: (json: z.input<typeof RankingQuery>, signal?: AbortSignal) =>
      read(
        route.timeline.$post({ param, json: RankingQuery.parse(json) }, init(signal)),
        RankingTimeline,
      ),
    movers: (json: z.input<typeof RankingQuery>, signal?: AbortSignal) =>
      read(route.movers.$post({ param, json: RankingQuery.parse(json) }, init(signal)), RankingMovers),
    keywords: (json: z.input<typeof KeywordTableQuery>, signal?: AbortSignal) =>
      read(
        route.keywords.$post({ param, json: KeywordTableQuery.parse(json) }, init(signal)),
        RankingTable,
      ),
    history: (keywordId: string, json: HistoryQuery, signal?: AbortSignal) =>
      read(
        route.keywords[':keywordId'].history.$post(
          { param: { workspaceId, keywordId }, json },
          init(signal),
        ),
        KeywordHistory,
      ),
    competitors: (json: z.input<typeof CompetitorQuery>, signal?: AbortSignal) =>
      read(
        route.competitors.$post({ param, json: CompetitorQuery.parse(json) }, init(signal)),
        RankingCompetitors,
      ),
    // Daily values per host: own website, fixed competitors, then the strongest others.
    competitorTimeline: (json: z.input<typeof CompetitorTimelineQuery>, signal?: AbortSignal) =>
      read(
        route.competitors.timeline.$post(
          { param, json: CompetitorTimelineQuery.parse(json) },
          init(signal),
        ),
        CompetitorTimeline,
      ),
    // One binding quote per order of at most 100 keywords. Each is confirmed
    // with the keyword orders client (Idempotency-Key per quote).
    measurePrice: (json: z.input<typeof MeasurePriceRequest>) =>
      read(route.measure.price.$post({ param, json: MeasurePriceRequest.parse(json) }), MeasurePrice),
    measureQuotes: (json: z.input<typeof MeasureRequest>) =>
      read(route.measure.quotes.$post({ param, json: MeasureRequest.parse(json) }), MeasureQuotes),
    retryQuotes: (json: RetryRequest) => read(route.measure.retry.$post({ param, json }), MeasureQuotes),
    views: (area: ViewArea, signal?: AbortSignal) =>
      read(route.views[':area'].$get({ param: { workspaceId, area } }, init(signal)), SavedViews),
    // Without id a new view. With id and version an update. 409 conflict for a
    // taken name, the 50 view limit or a stale version.
    saveView: (json: z.input<typeof SaveView>) =>
      read(route.views.$put({ param, json: SaveView.parse(json) }), SavedViews),
    removeView: (json: RemoveView) => read(route.views.$delete({ param, json }), SavedViews),
    fixedCompetitors: (signal?: AbortSignal) =>
      read(route.competitors.fixed.$get({ param }, init(signal)), FixedCompetitors),
    // Adds a competitor or changes its label. More than ten answers 409 limit_reached.
    addCompetitor: (json: z.input<typeof AddCompetitor>) =>
      read(route.competitors.fixed.$put({ param, json: json as AddCompetitor }), FixedCompetitors),
    removeCompetitor: (json: RemoveCompetitor) =>
      read(route.competitors.fixed.$delete({ param, json }), FixedCompetitors),
    exportCsv: async (json: z.input<typeof ExportQuery>) => {
      const response = await route.export.$post({ param, json: ExportQuery.parse(json) }).catch(() => {
        throw new RequestError('network')
      })
      if (!response.ok) return read(Promise.resolve(response), Problem).then(() => '')
      return response.text()
    },
  }
}
export type RankingsClient = ReturnType<typeof rankingsApi>
