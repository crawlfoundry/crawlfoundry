import { hc } from 'hono/client'
import type { SharedReportApi } from '@crawlfoundry/server/shared-reports'
import type { PublicReportApi } from '@crawlfoundry/server/public-reports'
import type { Site } from '@crawlfoundry/contracts/access'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  CreatedPublicLink,
  PublicLinkInfo,
  PublicLinks,
  PublicReportResult,
  ReportPreview,
  ReportAnswers,
  ReplyState,
  type ReportReply,
  ReportSchedule,
  ReleaseState,
  SharedReport,
  SharedReportIndex,
  type CreatePublicLink,
  type OpenPublicReport,
  type ReleaseCommand,
  type ScheduleCommand,
} from '@crawlfoundry/contracts/shared-reports'
import { bare, read, write, RequestError } from './api-response.ts'

function client(session: string, accessRevision: string) {
  return hc<SharedReportApi>('/', {
    headers: { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision },
  }).api.v1
}

export function releaseApi(session: string, { workspaceId, accessRevision }: Site) {
  const route = client(session, accessRevision).workspaces[':workspaceId']['report-release']
  return {
    answers: (ids: DocumentId[], signal: AbortSignal) =>
      read(
        route.answers.$post({ param: { workspaceId }, json: { ids } }, { init: { signal } }),
        ReportAnswers,
      ),
    preview: (id: DocumentId, signal: AbortSignal) =>
      read(
        route[':id'].preview.$get({ param: { workspaceId, id } }, { init: { signal } }),
        ReportPreview,
      ),
    state: (id: DocumentId, signal: AbortSignal) =>
      read(route[':id'].$get({ param: { workspaceId, id } }, { init: { signal } }), ReleaseState),
    change: (json: ReleaseCommand) => write(route.$post({ param: { workspaceId }, json }), ReleaseState),
  }
}

// Public read-only links of one report (ADR 0010). The secret only exists in the
// answer that created it and in the link fragment.
export function publicLinkApi(session: string, { workspaceId, accessRevision }: Site) {
  const route = hc<PublicReportApi>('/', {
    headers: { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision },
  }).api.v1.workspaces[':workspaceId']['report-links'][':id']
  return {
    list: (id: DocumentId, signal: AbortSignal) =>
      read(route.$get({ param: { workspaceId, id } }, { init: { signal } }), PublicLinks),
    create: (id: DocumentId, json: CreatePublicLink) =>
      write(route.$post({ param: { workspaceId, id }, json }), CreatedPublicLink),
    revoke: (id: DocumentId, link: string) =>
      write(route.revoke[':link'].$post({ param: { workspaceId, id, link } }, bare), PublicLinkInfo),
  }
}
export function openPublicReport(json: OpenPublicReport) {
  return read(
    hc<PublicReportApi>('/', { init: { referrerPolicy: 'no-referrer' } }).api.v1.public.reports.$post({
      json,
    }),
    PublicReportResult,
  )
}

export function scheduleApi(session: string, { workspaceId, accessRevision }: Site) {
  const route = client(session, accessRevision).workspaces[':workspaceId']['report-schedules']
  return {
    view: (id: DocumentId, signal: AbortSignal) =>
      read(route[':id'].$get({ param: { workspaceId, id } }, { init: { signal } }), ReportSchedule),
    change: (json: ScheduleCommand) =>
      write(route.$post({ param: { workspaceId }, json }), ReportSchedule),
  }
}

export function sendReply(
  session: string,
  { organizationId, accessRevision }: Organization,
  key: string,
  json: ReportReply,
) {
  const route = client(session, accessRevision).organizations[':organizationId']['shared-reports']
  return write(route[':key'].reply.$post({ param: { organizationId, key }, json }), ReplyState)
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
