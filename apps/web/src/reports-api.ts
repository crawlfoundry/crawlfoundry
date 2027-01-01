import { hc } from 'hono/client'
import { z } from 'zod'
import type { PublicReportApi } from '@crawlfoundry/server/public-reports'
import type { Site } from '@crawlfoundry/contracts/access'
import {
  BrandState,
  BrandSuggestion,
  DeliveredReport,
  RecipientSuggestions,
  ReportActivity,
  ReportDeliveries,
  ReportPlan,
  ReportRecipients,
  ReportTemplate,
  ReportTemplates,
  SentReport,
  type DecideRecipient,
  type DeliverReport,
  type SaveBrand,
  type SaveReportPlan,
  type SaveTemplate,
  type SendReport,
  type TemplateFromReport,
  type TemplateId,
} from '@crawlfoundry/contracts/shared-reports'
import {
  ReportSnapshot,
  type CreateReport,
  type ReportSnapshotQuery,
} from '@crawlfoundry/contracts/shared-reports'
import { Stored, type DocumentId } from '@crawlfoundry/contracts/documents'
import { ExportFile, ExportFormat, type ExportLocale } from '@crawlfoundry/contracts/exports'
import { TrashEntry } from '@crawlfoundry/contracts/trash'
import { read, write, RequestError } from './api.ts'

const Items = z.strictObject({ items: z.array(TrashEntry) })
const Formats = z.strictObject({ formats: z.array(ExportFormat) })

// Building reports from the stored figures (docs/reports.md).
export function reportApi(session: string, { workspaceId, accessRevision }: Site) {
  const route = hc<PublicReportApi>('/', {
    headers: { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision },
  }).api.v1.workspaces[':workspaceId']['report-builder']
  const param = { workspaceId }
  return {
    snapshot: async (json: ReportSnapshotQuery, signal: AbortSignal) => {
      const value = await read(
        route.readings.$post({ param, json }, { init: { signal } }),
        ReportSnapshot,
      )
      if (value.site.workspaceId !== workspaceId) throw new RequestError('proxy')
      return value
    },
    create: (json: CreateReport) => write(route.$post({ param, json }), Stored),
    template: (json: TemplateFromReport) => write(route.template.$post({ param, json }), ReportTemplate),
    formats: (signal: AbortSignal) => read(route.files.$get({ param }, { init: { signal } }), Formats),
    // The finished file with its name. A PDF takes a moment to print.
    file: async (id: DocumentId, format: ExportFormat, locale: ExportLocale) => {
      const file = await read(
        route.files[':id'].$post({ param: { ...param, id }, json: { format, locale } }),
        ExportFile,
      )
      const pending = route.files[':file'].$get({ param: { ...param, file: file.id } })
      const answer = await pending.catch(() => undefined)
      if (!answer?.ok) return read(pending, z.never())
      return { name: file.name, content: await answer.blob() }
    },
    deliver: (id: DocumentId, json: DeliverReport) =>
      read(route.deliveries[':id'].$post({ param: { ...param, id }, json }), DeliveredReport),
    deliveries: (id: DocumentId, signal: AbortSignal) =>
      read(
        route.deliveries[':id'].$get({ param: { ...param, id } }, { init: { signal } }),
        ReportDeliveries,
      ),
    cancelDelivery: (id: string) =>
      read(
        route.deliveries[':id'].cancel.$post({ param: { ...param, id }, json: {} }),
        z.strictObject({ ok: z.literal(true) }),
      ),
    recipients: (signal: AbortSignal) =>
      read(route.recipients.$get({ param }, { init: { signal } }), ReportRecipients),
    decide: (json: DecideRecipient) => write(route.recipients.$post({ param, json }), ReportRecipients),
    remove: (id: DocumentId) =>
      write(route.trash[':id'].$post({ param: { ...param, id }, json: {} }), Items),
  }
}

// Templates of the organization the website belongs to.
export function templateApi(session: string, { organizationId, accessRevision }: Site) {
  const route = hc<PublicReportApi>('/', {
    headers: { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision },
  }).api.v1.organizations[':organizationId']['report-templates']
  const param = { organizationId }
  return {
    list: (signal: AbortSignal) => read(route.$get({ param }, { init: { signal } }), ReportTemplates),
    save: (json: SaveTemplate) => write(route.$post({ param, json }), ReportTemplate),
    remove: (id: TemplateId) =>
      write(route[':id'].trash.$post({ param: { ...param, id }, json: {} }), Items),
  }
}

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
      scoped(await write(route.brand.$post({ param: { workspaceId }, json }), BrandState)),
    suggestBrand: () =>
      read(route.brand.suggestions.$post({ param: { workspaceId }, json: {} }), BrandSuggestion),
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
      scoped(await write(route.plan[':id'].$post({ param: { workspaceId, id }, json }), ReportPlan)),
  }
}
