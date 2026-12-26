import { Hono, type Context } from 'hono'
import { validator } from 'hono/validator'
import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, Stored } from '@crawlfoundry/contracts/documents'
import { ExportFile, ExportFormat, ExportLocale } from '@crawlfoundry/contracts/exports'
import {
  OrganizationBrand,
  SaveOrganizationBrand,
  CreateReport,
  DecideRecipient,
  DeliveredReport,
  DeliverReport,
  ReportDeliveries,
  ReportRecipients,
  ReportSnapshot,
  ReportSnapshotQuery,
  ReportTemplate,
  ReportTemplates,
  SaveTemplate,
  TemplateFromReport,
} from '@crawlfoundry/contracts/shared-reports'
import { TrashEntry } from '@crawlfoundry/contracts/trash'
import {
  reportBrand,
  exportService,
  exportSources,
  reportDelivery,
  reportFileFormats,
  reports,
  reportTemplates,
  trashService,
} from '@crawlfoundry/core'
import { respondFile } from '../download.ts'
import type { Services } from '../services.ts'
import { input, respond } from '../transport.ts'

const site = (c: Context) => input(WorkspaceId, c.req.param('workspaceId'))
const org = (c: Context) => input(OrganizationId, c.req.param('organizationId'))
const report = (c: Context) => input(DocumentId, c.req.param('id'))
const Done = z.strictObject({ ok: z.literal(true) })
const Items = z.strictObject({ items: z.array(TrashEntry) })
const Formats = z.strictObject({ formats: z.array(ExportFormat) })
const nothing = validator('json', (raw) => input(z.strictObject({}), raw))
const CreateFile = z.strictObject({ format: ExportFormat, locale: ExportLocale })

// Building reports from stored figures. The browser sends choices and words, never numbers.
export function reportRoutes({ db, actor }: Services, origin: string) {
  const trash = trashService(db)
  const files = exportService(db, exportSources(db))
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/report-builder')
      .post(
        '/',
        validator('json', (raw) => input(CreateReport, raw)),
        async (c) =>
          respond(
            c,
            Stored,
            await reports.create(db, await actor(c.req.raw), site(c), c.req.valid('json')),
            200,
          ),
      )
      .post(
        '/readings',
        validator('json', (raw) => input(ReportSnapshotQuery, raw)),
        async (c) =>
          respond(
            c,
            ReportSnapshot,
            await reports.snapshot(db, await actor(c.req.raw), site(c), c.req.valid('json')),
            200,
          ),
      )
      .post(
        '/template',
        validator('json', (raw) => input(TemplateFromReport, raw)),
        async (c) =>
          respond(
            c,
            ReportTemplate,
            await reportTemplates.templateFromReport(
              db,
              await actor(c.req.raw),
              site(c),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get('/recipients', async (c) =>
        respond(
          c,
          ReportRecipients,
          await reportDelivery.recipients(db, await actor(c.req.raw), site(c)),
          200,
        ),
      )
      .post(
        '/recipients',
        validator('json', (raw) => input(DecideRecipient, raw)),
        async (c) =>
          respond(
            c,
            ReportRecipients,
            await reportDelivery.decideRecipient(
              db,
              await actor(c.req.raw),
              site(c),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get('/files', async (c) =>
        respond(
          c,
          Formats,
          { formats: await reportFileFormats(db, await actor(c.req.raw), site(c)) },
          200,
        ),
      )
      // The finished file. Its link opens for a day and only for whoever asked.
      .post(
        '/files/:id',
        validator('json', (raw) => input(CreateFile, raw)),
        async (c) =>
          respond(
            c,
            ExportFile,
            await files.create(await actor(c.req.raw), site(c), {
              ...c.req.valid('json'),
              kind: 'reports.report',
              filter: { id: report(c) },
            }),
            200,
          ),
      )
      .get('/files/:file', async (c) => {
        const id = input(z.uuid(), c.req.param('file'))
        const { file, type, body } = await files.open(await actor(c.req.raw), site(c), id)
        return respondFile(c, { name: file.name, type, body })
      })
      .post('/trash/:id', nothing, async (c) =>
        respond(
          c,
          Items,
          {
            items: await trash.put(await actor(c.req.raw), site(c), {
              kind: 'reports.report',
              items: [report(c)],
            }),
          },
          200,
        ),
      )
      .get('/deliveries/:id', async (c) =>
        respond(
          c,
          ReportDeliveries,
          await reportDelivery.deliveries(db, await actor(c.req.raw), site(c), report(c)),
          200,
        ),
      )
      .post(
        '/deliveries/:id',
        validator('json', (raw) => input(DeliverReport, raw)),
        async (c) =>
          respond(
            c,
            DeliveredReport,
            await reportDelivery.deliver(
              db,
              await actor(c.req.raw),
              origin,
              site(c),
              report(c),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post('/deliveries/:id/cancel', nothing, async (c) => {
        const id = input(z.uuid(), c.req.param('id'))
        await reportDelivery.cancelDelivery(db, await actor(c.req.raw), site(c), id)
        return respond(c, Done, { ok: true as const }, 200)
      })
  )
}

// The report brand of the organization, without a website in between.
export function reportBrandRoutes({ db, actor }: Services) {
  return new Hono()
    .basePath('/api/v1/organizations/:organizationId/report-brand')
    .get('/', async (c) =>
      respond(
        c,
        OrganizationBrand,
        await reportBrand.organizationBrand(db, await actor(c.req.raw), org(c)),
        200,
      ),
    )
    .post(
      '/',
      validator('json', (raw) => input(SaveOrganizationBrand, raw)),
      async (c) =>
        respond(
          c,
          OrganizationBrand,
          await reportBrand.saveOrganizationBrand(
            db,
            await actor(c.req.raw),
            org(c),
            c.req.valid('json'),
          ),
          200,
        ),
    )
}

// Report templates belong to the organization.
export function reportTemplateRoutes({ db, actor }: Services) {
  const trash = trashService(db).organization
  return new Hono()
    .basePath('/api/v1/organizations/:organizationId/report-templates')
    .get('/', async (c) =>
      respond(
        c,
        ReportTemplates,
        await reportTemplates.templates(db, await actor(c.req.raw), org(c)),
        200,
      ),
    )
    .post(
      '/',
      validator('json', (raw) => input(SaveTemplate, raw)),
      async (c) =>
        respond(
          c,
          ReportTemplate,
          await reportTemplates.saveTemplate(db, await actor(c.req.raw), org(c), c.req.valid('json')),
          200,
        ),
    )
    .post('/:id/trash', nothing, async (c) =>
      respond(
        c,
        Items,
        {
          items: await trash.put(await actor(c.req.raw), org(c), {
            kind: 'reports.template',
            items: [input(z.uuid(), c.req.param('id'))],
          }),
        },
        200,
      ),
    )
}
