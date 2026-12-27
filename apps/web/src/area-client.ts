import { hc } from 'hono/client'
import {
  AreaNow,
  AreaQuote,
  AreaSchedulePage,
  AreaScheduleResult,
  LocalClicksLoaded,
  LocalDays,
  LocalOverview,
  LocalOverviewQuery,
  LocalQuery,
  LocalRivals,
  LocalSuggestionQuery,
  LocalSuggestions,
  LocalTaskInput,
  type AreaPreviewInput,
  type AreaChangeInput,
  type AskAreaNow,
  type LocalDaysQuery,
  type MeasureShown,
  type PreviewShown,
} from '@crawlfoundry/contracts/documents'
import { TaskCreated } from '@crawlfoundry/contracts/task-work'
import type { DocumentApi } from '@crawlfoundry/server/documents'
import type { SourceApi } from '@crawlfoundry/server/sources'
import { bare, read, RequestError } from './api-response.ts'

const rivalsQuery = LocalQuery.pick({ id: true, band: true })

// Local rankings on the map: schedules, their price and one measurement now.
export function areaClient(headers: Record<string, string>, param: { workspaceId: string }) {
  const records = hc<DocumentApi>('/', { headers }).api.v1.workspaces[':workspaceId'].documents
  const sources = hc<SourceApi>('/', { headers }).api.v1.workspaces[':workspaceId'].sources
  // An answer that names its website has to name this one.
  const own = async <T extends { workspaceId: string }>(answer: Promise<T>) => {
    const result = await answer
    if (result.workspaceId !== param.workspaceId) throw new RequestError('proxy')
    return result
  }
  return {
    areaSchedules: (page: number, signal: AbortSignal) =>
      own(
        read(
          records['area-schedules'].$post({ param, json: { page } }, { init: { signal } }),
          AreaSchedulePage,
        ),
      ),
    previewAreaSchedule: (json: AreaPreviewInput) =>
      own(read(records['preview-area-schedule'].$post({ param, json }), AreaQuote)),
    changeAreaSchedule: async (json: AreaChangeInput) => {
      const result = await read(
        records['change-area-schedule'].$post({ param, json }),
        AreaScheduleResult,
      )
      if (result.item && result.item.workspaceId !== param.workspaceId) throw new RequestError('proxy')
      return result
    },
    // The run of a measurement's grid, or of a grid itself.
    areaNow: (json: AskAreaNow, signal: AbortSignal) =>
      own(read(records['area-now'].$post({ param, json }, { init: { signal } }), AreaNow)),
    previewAreaNow: (json: PreviewShown) =>
      own(read(records['preview-area-now'].$post({ param, json }), AreaQuote)),
    measureArea: (json: MeasureShown) =>
      read(records['measure-area'].$post({ param, json }), AreaScheduleResult),
    localOverview: (json: LocalOverviewQuery, signal: AbortSignal) =>
      own(
        read(
          records['local-overview'].$post(
            { param, json: LocalOverviewQuery.parse(json) },
            { init: { signal } },
          ),
          LocalOverview,
        ),
      ),
    localDays: (json: LocalDaysQuery, signal: AbortSignal) =>
      own(read(records['local-days'].$post({ param, json }, { init: { signal } }), LocalDays)),
    // Missing search phrases from the connected Search Console. It costs nothing.
    loadLocalClicks: () => read(sources['local-clicks'].$post({ param }, bare), LocalClicksLoaded),
    localSuggestions: (json: LocalSuggestionQuery, signal: AbortSignal) =>
      own(
        read(
          records['local-suggestions'].$post(
            { param, json: LocalSuggestionQuery.parse(json) },
            { init: { signal } },
          ),
          LocalSuggestions,
        ),
      ),
    localRivals: (id: string, band: NonNullable<LocalQuery['band']>, signal: AbortSignal) =>
      read(
        records['local-rivals'].$post(
          { param, json: rivalsQuery.parse({ id, band }) },
          { init: { signal } },
        ),
        LocalRivals,
      ),
    localTask: (measurementId: string) =>
      read(
        records['local-task'].$post({ param, json: LocalTaskInput.parse({ measurementId }) }),
        TaskCreated,
      ),
  }
}
