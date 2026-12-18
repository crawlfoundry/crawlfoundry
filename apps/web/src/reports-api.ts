import { hc } from 'hono/client'
import type { PublicReportApi } from '@crawlfoundry/server/public-reports'
import type { Site } from '@crawlfoundry/contracts/access'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  BrandState,
  RecipientSuggestions,
  ReportActivity,
  ReportPlan,
  SentReport,
  type SaveBrand,
  type SaveReportPlan,
  type SendReport,
} from '@crawlfoundry/contracts/shared-reports'
import { read, RequestError } from './api.ts'

// Branding, delivery and list activity of customer reports (docs/reports.md).
export function deliveryApi(session: string, { workspaceId, accessRevision }: Site) {
  const route = hc<PublicReportApi>('/', {
    headers: { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision },
  }).api.v1.workspaces[':workspaceId']['report-delivery']
  const scoped = <T extends { workspaceId: string }>(value: T) => {
    if (value.workspaceId !== workspaceId) throw new RequestError('proxy')
    return value
  }
  return {
    brand: async (signal: AbortSignal) =>
      scoped(await read(route.brand.$get({ param: { workspaceId } }, { init: { signal } }), BrandState)),
    saveBrand: async (json: SaveBrand) =>
      scoped(await read(route.brand.$post({ param: { workspaceId }, json }), BrandState)),
    recipients: (signal: AbortSignal) =>
      read(
        route.recipients.$get({ param: { workspaceId } }, { init: { signal } }),
        RecipientSuggestions,
      ),
    activity: async (ids: DocumentId[], signal: AbortSignal) =>
      scoped(
        await read(
          route.activity.$post({ param: { workspaceId }, json: { ids } }, { init: { signal } }),
          ReportActivity,
        ),
      ),
    send: (id: DocumentId, json: SendReport) =>
      read(route.send[':id'].$post({ param: { workspaceId, id }, json }), SentReport),
    plan: async (id: DocumentId, signal?: AbortSignal) =>
      scoped(
        await read(
          route.plan[':id'].$get({ param: { workspaceId, id } }, { init: { signal: signal ?? null } }),
          ReportPlan,
        ),
      ),
    savePlan: async (id: DocumentId, json: SaveReportPlan) =>
      scoped(await read(route.plan[':id'].$post({ param: { workspaceId, id }, json }), ReportPlan)),
  }
}
