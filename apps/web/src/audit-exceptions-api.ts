import { hc } from 'hono/client'
import type { AuditApi } from '@crawlfoundry/server/audit'
import {
  AuditExceptions,
  SavedExceptions,
  type ExceptionId,
  type SaveException,
} from '@crawlfoundry/contracts/audit-preferences'
import { read, RequestError } from './api.ts'
import { usePage } from './context.ts'

export function useExceptionsApi() {
  const { data, site } = usePage()
  const { workspaceId, accessRevision } = site
  const headers = { 'X-Crawl-Session': data.identity.session, 'X-Crawl-Access': accessRevision }
  const route = hc<AuditApi>('/', { headers }).api.v1.workspaces[':workspaceId']['audit-exceptions']
  const param = { workspaceId }
  return {
    list: async (signal: AbortSignal) => {
      const result = await read(route.$get({ param }, { init: { signal } }), AuditExceptions)
      // Every answer names its website. A foreign one never reaches the page.
      if (result.workspaceId !== workspaceId) throw new RequestError('proxy')
      return result
    },
    save: (exceptions: SaveException[]) =>
      read(route.$post({ param, json: { exceptions } }), SavedExceptions),
    remove: (exceptionId: ExceptionId) =>
      read(route[':exceptionId'].$delete({ param: { ...param, exceptionId } }), SavedExceptions),
  }
}
