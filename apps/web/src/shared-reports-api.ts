import { hc } from 'hono/client'
import type { SharedReportApi } from '@crawlfoundry/server/shared-reports'
import type { Site } from '@crawlfoundry/contracts/access'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  ReportPreview,
  ReportSchedule,
  ReleaseState,
  SharedReport,
  SharedReportIndex,
  type ReleaseCommand,
  type ScheduleCommand,
} from '@crawlfoundry/contracts/shared-reports'
import { read, RequestError } from './api.ts'

function client(session: string, accessRevision: string) {
  return hc<SharedReportApi>('/', {
    headers: { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision },
  }).api.v1
}

export function releaseApi(session: string, { workspaceId, accessRevision }: Site) {
  const route = client(session, accessRevision).workspaces[':workspaceId']['report-release']
  return {
    preview: (id: DocumentId, signal: AbortSignal) =>
      read(
        route[':id'].preview.$get({ param: { workspaceId, id } }, { init: { signal } }),
        ReportPreview,
      ),
    state: (id: DocumentId, signal: AbortSignal) =>
      read(route[':id'].$get({ param: { workspaceId, id } }, { init: { signal } }), ReleaseState),
    change: (json: ReleaseCommand) => read(route.$post({ param: { workspaceId }, json }), ReleaseState),
  }
}

export function scheduleApi(session: string, { workspaceId, accessRevision }: Site) {
  const route = client(session, accessRevision).workspaces[':workspaceId']['report-schedules']
  return {
    view: (id: DocumentId, signal: AbortSignal) =>
      read(route[':id'].$get({ param: { workspaceId, id } }, { init: { signal } }), ReportSchedule),
    change: (json: ScheduleCommand) =>
      read(route.$post({ param: { workspaceId }, json }), ReportSchedule),
  }
}

export async function customerReport(
  session: string,
  organization: Organization,
  page: number,
  key: string | undefined,
  request: AbortSignal,
) {
  const { organizationId, accessRevision } = organization
  const route = client(session, accessRevision).organizations[':organizationId']['shared-reports']
  const signal = AbortSignal.any([request, AbortSignal.timeout(8500)])
  const result = key
    ? await read(
        route[':key'].$get({ param: { organizationId, key } }, { init: { signal } }),
        SharedReport,
      )
    : await read(
        route.browse.$post({ param: { organizationId }, json: { page } }, { init: { signal } }),
        SharedReportIndex,
      )
  signal.throwIfAborted()
  if ('key' in result && result.key !== key) throw new RequestError('proxy')
  return result
}
