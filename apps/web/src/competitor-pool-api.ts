import { hc } from 'hono/client'
import { z } from 'zod'
import type { Site } from '@crawlfoundry/contracts/access'
import { marketPreviewHeader } from '@crawlfoundry/contracts/market-orders'
import type { CompetitorApi } from '@crawlfoundry/server/competitors'
import { ExportFile } from '@crawlfoundry/contracts/exports'
import {
  KnownBrand,
  AnalysisPrices,
  AnalysisQuery,
  CompetitorAnalysis,
  CompetitorDuel,
  CompetitorPool,
  DuelQuery,
  PriceQuery,
  PoolChange,
  PoolQuery,
  PoolResult,
  type PoolRemoval,
} from '@crawlfoundry/contracts/competitors'
import {
  CompetitorExport,
  GapChanged,
  KeywordGapChange,
  KeywordGapQuery,
  KeywordGaps,
} from '@crawlfoundry/contracts/competitor-insights'
import { read, write } from './api.ts'

// Typed client of the competitor pool of one website (docs/competitors.md).
export function competitorPoolApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<CompetitorApi>('/', { headers }).api.v1.workspaces[':workspaceId'].competitors
  const param = { workspaceId }
  return {
    gaps: (json: KeywordGapQuery, signal: AbortSignal) =>
      read(
        route.gaps.$post({ param, json: KeywordGapQuery.parse(json) }, { init: { signal } }),
        KeywordGaps,
      ),
    // Keeps, hides or shows keywords of the comparison, or makes tasks of them. Free.
    gapsChange: (json: KeywordGapChange) =>
      write(route.gaps.change.$post({ param, json: KeywordGapChange.parse(json) }), GapChanged),
    // The server writes the file and checks every list behind it.
    file: async (json: CompetitorExport) => {
      const file = await read(
        route.export.$post({ param, json: CompetitorExport.parse(json) }),
        ExportFile,
      )
      const pending = fetch(`/api/v1/sites/${workspaceId}/exports/${file.id}`, { headers })
      const answer = await pending.catch(() => undefined)
      if (!answer?.ok) return read(pending, z.never())
      return { name: file.name, content: await answer.blob() }
    },
    list: (json: PoolQuery, signal?: AbortSignal) =>
      read(
        route.pool.list.$post(
          { param, json: PoolQuery.parse(json) },
          { init: { signal: signal ?? null } },
        ),
        CompetitorPool,
      ),
    brand: (domain: string, signal: AbortSignal) =>
      read(route.brand.$post({ param, json: { domain } }, { init: { signal } }), KnownBrand),
    // A full pool answers 409 limit_reached.
    change: (json: PoolChange) =>
      write(route.pool.$put({ param, json: PoolChange.parse(json) }), PoolResult),
    remove: (json: PoolRemoval) => write(route.pool.$delete({ param, json }), PoolResult),
    analysis: (json: AnalysisQuery, signal?: AbortSignal) =>
      read(
        route.analysis.$post(
          { param, json: AnalysisQuery.parse(json) },
          { init: { signal: signal ?? null } },
        ),
        CompetitorAnalysis,
      ),
    duel: (json: DuelQuery, signal?: AbortSignal) =>
      read(
        route.duel.$post({ param, json: DuelQuery.parse(json) }, { init: { signal: signal ?? null } }),
        CompetitorDuel,
      ),
    prices: (json: PriceQuery, signal?: AbortSignal) =>
      read(
        route.prices.$post(
          { param, json: PriceQuery.parse(json) },
          { headers: { [marketPreviewHeader]: '1' }, init: { signal: signal ?? null } },
        ),
        AnalysisPrices,
      ),
  }
}
