import { hc } from 'hono/client'
import type { z } from 'zod'
import type { Site } from '@crawlfoundry/contracts/access'
import type { RankingApi } from '@crawlfoundry/server/rankings'
import {
  CompetitorQuery,
  CompetitorTimeline,
  CompetitorTimelineQuery,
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
  RankingSuggestions,
  RankingSummary,
  RankingTable,
  RankingTimeline,
  TimelineQuery,
  SuggestionQuery,
  AheadStarted,
  LossDetail,
  LossDetailQuery,
  LossQuery,
  RankingLosses,
  type AddCompetitor,
  type CompareAhead,
  type HistoryQuery,
  type RemoveCompetitor,
  type RemoveView,
  type RetryRequest,
  type ViewArea,
} from '@crawlfoundry/contracts/rankings'
import { budgets, read, write } from './api-response.ts'

// Typed client of the rankings read model (docs/rankings-read.md).
// Every list is paged, sorted and filtered on the server.
export function rankingsApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { ...budgets, 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<RankingApi>('/', { headers }).api.v1.workspaces[':workspaceId'].rankings
  const param = { workspaceId }
  const init = (signal?: AbortSignal) => ({ init: { signal: signal ?? null } })
  return {
    summary: (json: z.input<typeof RankingQuery>, signal?: AbortSignal) =>
      read(route.summary.$post({ param, json: RankingQuery.parse(json) }, init(signal)), RankingSummary),
    timeline: (json: z.input<typeof TimelineQuery>, signal?: AbortSignal) =>
      read(
        route.timeline.$post({ param, json: TimelineQuery.parse(json) }, init(signal)),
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
    // The keywords that lost places, one page, and what may be behind one of them.
    losses: (json: z.input<typeof LossQuery>, signal?: AbortSignal) =>
      read(route.losses.$post({ param, json: LossQuery.parse(json) }, init(signal)), RankingLosses),
    loss: (json: z.input<typeof LossDetailQuery>, signal?: AbortSignal) =>
      read(
        route.losses.detail.$post({ param, json: LossDetailQuery.parse(json) }, init(signal)),
        LossDetail,
      ),
    // Free: opens the public pages that rank ahead.
    compareAhead: (keywordId: string, json: CompareAhead) =>
      read(
        route.keywords[':keywordId'].ahead.$post({ param: { workspaceId, keywordId }, json }),
        AheadStarted,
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
    // Keywords of the saved domain profile. Reading them is free.
    suggestions: (json: z.input<typeof SuggestionQuery>, signal?: AbortSignal) =>
      read(
        route.suggestions.$post({ param, json: SuggestionQuery.parse(json) }, init(signal)),
        RankingSuggestions,
      ),
    // One binding quote per order of at most 100 keywords. They are confirmed
    // with the keyword orders client.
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
      write(route.views.$put({ param, json: SaveView.parse(json) }), SavedViews),
    removeView: (json: RemoveView) => write(route.views.$delete({ param, json }), SavedViews),
    fixedCompetitors: (signal?: AbortSignal) =>
      read(route.competitors.fixed.$get({ param }, init(signal)), FixedCompetitors),
    // Adds a competitor or changes its label. More than ten answers 409 limit_reached.
    addCompetitor: (json: z.input<typeof AddCompetitor>) =>
      write(route.competitors.fixed.$put({ param, json: json as AddCompetitor }), FixedCompetitors),
    removeCompetitor: (json: RemoveCompetitor) =>
      write(route.competitors.fixed.$delete({ param, json }), FixedCompetitors),
  }
}
export type RankingsClient = ReturnType<typeof rankingsApi>
