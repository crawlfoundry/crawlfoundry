import { hc } from 'hono/client'
import {
  AreaNow,
  AreaQuote,
  AreaSchedulePage,
  AreaScheduleResult,
  type AreaQuoteRequest,
  type AreaScheduleCommand,
  type DocumentId,
  type MeasureShown,
} from '@crawlfoundry/contracts/documents'
import type { DocumentApi } from '@crawlfoundry/server/documents'
import { read, RequestError } from './api-response.ts'

// Local rankings on the map: schedules, their price and one measurement now.
export function areaClient(headers: Record<string, string>, param: { workspaceId: string }) {
  const records = hc<DocumentApi>('/', { headers }).api.v1.workspaces[':workspaceId'].documents
  return {
    areaSchedules: async (page: number, signal: AbortSignal) => {
      const result = await read(
        records['area-schedules'].$post({ param, json: { page } }, { init: { signal } }),
        AreaSchedulePage,
      )
      if (result.workspaceId !== param.workspaceId) throw new RequestError('proxy')
      return result
    },
    previewAreaSchedule: async (json: AreaQuoteRequest) => {
      const result = await read(records['preview-area-schedule'].$post({ param, json }), AreaQuote)
      if (result.workspaceId !== param.workspaceId) throw new RequestError('proxy')
      return result
    },
    changeAreaSchedule: async (json: AreaScheduleCommand) => {
      const result = await read(
        records['change-area-schedule'].$post({ param, json }),
        AreaScheduleResult,
      )
      if (result.item && result.item.workspaceId !== param.workspaceId) throw new RequestError('proxy')
      return result
    },
    areaNow: async (document: DocumentId, signal: AbortSignal) => {
      const result = await read(
        records['area-now'].$post({ param, json: { document } }, { init: { signal } }),
        AreaNow,
      )
      if (result.workspaceId !== param.workspaceId) throw new RequestError('proxy')
      return result
    },
    measureArea: (json: MeasureShown) =>
      read(records['measure-area'].$post({ param, json }), AreaScheduleResult),
  }
}
