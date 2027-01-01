import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  defaultReportSettings,
  ReportDirectoryQuery,
  SaveTemplate,
  TemplateContent,
  TemplateFromReport,
  type ReportTemplate,
  type TemplateContent as Content,
  type TemplateId,
} from '@crawlfoundry/contracts/shared-reports'
import {
  documents,
  reportLibrary,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleCommand } from './modules.ts'

// Templates of an organization and the list of all its reports. SQL checks who may see and
// change them (report_library.sql). Deleting goes through the trash as `reports.template`.
export const templates = (db: Database, actor: Principal, org: OrganizationId) =>
  db.read(actor, (tx) => reportLibrary.templates(tx, OrganizationId.parse(org)))

export const directory = (
  db: Database,
  actor: Principal,
  org: OrganizationId,
  query: ReportDirectoryQuery = {},
) =>
  db.read(actor, (tx) =>
    reportLibrary.directory(tx, OrganizationId.parse(org), ReportDirectoryQuery.parse(query)),
  )

// The template itself with its new version. The same request can repeat.
export function saveTemplate(db: Database, actor: Principal, org: OrganizationId, raw: SaveTemplate) {
  const input = SaveTemplate.parse(raw)
  return db.write(actor, (tx) => store(tx, OrganizationId.parse(org), input))
}
async function store(tx: Tx, org: OrganizationId, input: SaveTemplate): Promise<ReportTemplate> {
  const result = await reportLibrary.saveTemplate(tx, org, input)
  if (result !== 'ok') throw new Fault(result)
  return find(tx, org, input.id)
}
async function find(tx: Tx, org: OrganizationId, id: TemplateId) {
  const template = (await reportLibrary.templates(tx, org)).items.find((t) => t.id === id)
  if (!template) throw new Fault('not_found')
  return template
}
// The template a report of this website starts from.
export async function templateOf(tx: Tx, s: Scope, id: TemplateId): Promise<Content> {
  const { settings, intro, texts } = await find(tx, OrganizationId.parse(s.org), id)
  return { settings, ...(intro !== undefined && { intro }), ...(texts && { texts }) }
}

// Chapters, order, look and introduction of a saved report. Its other words belong to its period.
export function templateFromReport(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  raw: TemplateFromReport,
) {
  const input = TemplateFromReport.parse(raw)
  return moduleCommand('reports', db, actor, WorkspaceId.parse(id), async (tx, s) => {
    const report = (await documents.reportSource(tx, s, input.report))?.body
    if (report?.kind !== 'report') throw new Fault('not_found')
    const { language = 'de', theme, depth, layout, intro, sections } = report
    const defaults = defaultReportSettings(language)
    const chapters = [...new Set(sections.flatMap((section) => section.chapter ?? []))]
    const content = TemplateContent.parse({
      settings: {
        ...defaults,
        theme: theme ?? defaults.theme,
        depth: depth ?? defaults.depth,
        layout: layout ?? defaults.layout,
        compare: typeof report.compare === 'string' ? report.compare : defaults.compare,
        ...(chapters.length && { chapters }),
      },
      ...(intro && { intro }),
    })
    return store(tx, OrganizationId.parse(s.org), {
      id: input.id,
      name: input.name,
      version: null,
      ...content,
    })
  })
}
