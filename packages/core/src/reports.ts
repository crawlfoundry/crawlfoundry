import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, type Report, type ReportBrand } from '@crawlfoundry/contracts/documents'
import {
  buildChapters,
  composeReport,
  CopyReport,
  CreateReport,
  defaultReportSettings,
  effectiveBrand,
  outline,
  ReportOptions,
  ReportRequest,
  ReportSettings,
  ReportSnapshotQuery,
  reportText,
  ReportView,
  ScheduleFromTemplate,
  sourceOverview,
  UpdateReport,
  withheldChapters,
  type ReportSnapshot,
} from '@crawlfoundry/contracts/shared-reports'
import {
  documents,
  reportDelivery,
  reportLibrary,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { z } from 'zod'
import { Fault } from './access.ts'
import { store } from './documents.ts'
import { keywordView } from './keyword-orders.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { requestPdf, storePlan } from './report-delivery.ts'
import { readSnapshot } from './report-readings.ts'
import { templateOf } from './report-templates.ts'
import { lastPeriod, storeSchedule } from './shared-reports.ts'

// Reports of one website: what they can show, a preview without saving and the saved report.
// Every figure comes from the stored readings. Whoever writes chooses and adds words.

// The figures of one period. The create dialog arranges them with the same function as the server.
export function snapshot(db: Database, actor: Principal, id: WorkspaceId, input: ReportSnapshotQuery) {
  return read(db, actor, id, ReportSnapshotQuery.parse(input), (_, __, data) => Promise.resolve(data))
}

function read<T>(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  { period, rival }: ReportSnapshotQuery,
  use: (tx: Tx, s: Scope, data: ReportSnapshot) => Promise<T>,
) {
  // Looking at the figures is reading, also while a connection saves a report.
  const reader = 'digest' in actor ? { ...actor, right: 'read' as const } : actor
  return moduleQuery(
    'reports',
    keywordView(db),
    reader,
    WorkspaceId.parse(id),
    z.custom<T>(),
    async (tx, s) => use(tx, s, await readSnapshot(tx, s, { period, ...(rival && { rival }) })),
  )
}

// Defaults, then the template, then what the request names.
async function choose(tx: Tx, s: Scope, input: Omit<ReportRequest, 'period'>) {
  const template = input.template && (await templateOf(tx, s, input.template))
  const language = await reportLibrary.siteLanguage(tx, s)
  const { title, intro = template?.intro, texts = template?.texts } = input
  return {
    settings: ReportSettings.parse({
      ...defaultReportSettings(language),
      ...template?.settings,
      ...input.settings,
    }),
    ...(title !== undefined && { title }),
    ...(intro !== undefined && { intro }),
    ...(texts && { texts }),
  }
}

async function compose(tx: Tx, s: Scope, data: ReportSnapshot, input: ReportRequest) {
  const chosen = await choose(tx, s, input)
  const brand: ReportBrand | undefined = effectiveBrand(await reportDelivery.brand(tx, s))?.brand
  return { settings: chosen.settings, ...composeReport(data.site, data.readings, chosen, brand) }
}

// The stored report. A connection gets it without purchased data that may not leave on its way.
export const view = (db: Database, actor: Principal, id: WorkspaceId, report: DocumentId) =>
  moduleQuery('reports', db, actor, WorkspaceId.parse(id), ReportView, (tx, s) =>
    reportLibrary.view(tx, s, DocumentId.parse(report)),
  )

// The usual choice of this website, before anybody names something else.
export const usualSettings = (db: Database, actor: Principal, id: WorkspaceId) =>
  moduleQuery(
    'reports',
    db,
    actor,
    WorkspaceId.parse(id),
    ReportSettings,
    async (tx, s) => (await choose(tx, s, {})).settings,
  )

// The report as it would be saved, with the next step for every chosen chapter without data.
export function preview(db: Database, actor: Principal, id: WorkspaceId, raw: ReportRequest) {
  const input = ReportRequest.parse(raw)
  return read(db, actor, id, input, async (tx, s, data) => {
    const { settings, ...composed } = await compose(tx, s, data, input)
    return outline(s.site, composed, settings.language, data.withheld)
  })
}

// Which chapters have data in the period and what brings the missing ones.
export function options(db: Database, actor: Principal, id: WorkspaceId, raw: ReportSnapshotQuery) {
  const input = ReportSnapshotQuery.parse(raw)
  return read(db, actor, id, input, async (tx, s, data) => {
    const { site, readings, withheld } = data
    const { settings: defaults } = await choose(tx, s, input)
    const { language, theme, depth, compare } = defaults
    const chapters = buildChapters(site, readings, language, depth, theme, compare)
    return ReportOptions.parse({
      workspaceId: s.site,
      period: input.period,
      sources: sourceOverview(chapters, data, defaults),
      defaults,
      ...(withheld && { withheld: withheldChapters(withheld) }),
    })
  })
}

// Reads and composes first, so saving holds its locks only briefly. The same request can repeat.
export async function create(db: Database, actor: Principal, id: WorkspaceId, raw: CreateReport) {
  const { report } = await write(db, actor, id, raw)
  if (!report) throw new Fault('conflict')
  return report
}
// The same with what is not in it. Without data for any chosen chapter there is no report.
export async function write(db: Database, actor: Principal, id: WorkspaceId, raw: CreateReport) {
  const { id: report, draft, ...input } = CreateReport.parse(raw)
  // The right to write is checked before the figures of a whole period are read.
  await moduleCommand('reports', db, actor, WorkspaceId.parse(id), () => Promise.resolve())
  const { title, body, missing, withheld, gaps } = await preview(db, actor, id, input)
  if (!body) return { report: undefined, missing, withheld, gaps }
  const saved = draftOf(report, title, { ...body, draft })
  const stored = await moduleCommand('reports', db, actor, WorkspaceId.parse(id), (tx, s) =>
    store(tx, s, saved),
  )
  return { report: stored, missing, withheld, gaps }
}
const draftOf = (id: DocumentId, title: string, body: Report) => ({
  ...{ id, title, body },
  version: null,
  maximumCents: 0 as const,
})
async function stored(tx: Tx, s: Scope, id: DocumentId) {
  const found = await documents.reportSource(tx, s, id)
  if (found?.body.kind !== 'report') throw new Fault('not_found')
  return { ...found, body: found.body }
}

// Changes the words, order and look of a draft or finishes it. Its figures stay as they are.
export function update(db: Database, actor: Principal, id: WorkspaceId, raw: UpdateReport) {
  const input = UpdateReport.parse(raw)
  return moduleCommand('reports', db, actor, WorkspaceId.parse(id), async (tx, s) => {
    const { body, title, version } = await stored(tx, s, input.id)
    if (version !== input.version || !body.draft) throw new Fault('conflict')
    const sections = input.sections?.map((edit) => {
      if (!('from' in edit)) {
        body.generatedText = false
        return {
          ...edit,
          source: reportText(body.language ?? 'de')('rpOwnText'),
          date: body.period.to,
        }
      }
      const section = body.sections[edit.from]
      if (!section) throw new Fault('invalid_request')
      const { heading = section.heading, text = section.text, next = section.next } = edit
      if (heading !== section.heading || text !== section.text || next !== section.next)
        body.generatedText = false
      return { ...section, heading, text, ...(next !== undefined && { next }) }
    })
    if ((input.intro ?? body.intro) !== body.intro || (input.title ?? title) !== title)
      body.generatedText = false
    return store(tx, s, {
      id: input.id,
      version,
      title: input.title ?? title,
      maximumCents: 0,
      body: {
        ...body,
        ...(input.intro !== undefined && { intro: input.intro }),
        ...(input.layout && { layout: input.layout }),
        ...(sections && { sections }),
        draft: input.draft ?? true,
      },
    })
  })
}

// A copy starts as a draft, also of a finished report.
export function copy(db: Database, actor: Principal, id: WorkspaceId, raw: CopyReport) {
  const input = CopyReport.parse(raw)
  return moduleCommand('reports', db, actor, WorkspaceId.parse(id), async (tx, s) => {
    const { body, title } = await stored(tx, s, input.from)
    if ((input.title ?? title) !== title) body.generatedText = false
    return store(tx, s, {
      id: input.id,
      version: null,
      title: input.title ?? title,
      maximumCents: 0,
      body: { ...body, draft: true },
    })
  })
}

// The first report of the last full period, its rhythm and its recipients, all or nothing.
export async function scheduleFromTemplate(
  db: Database,
  actor: Principal,
  origin: string,
  id: WorkspaceId,
  raw: ScheduleFromTemplate,
) {
  const input = ScheduleFromTemplate.parse(raw)
  const pdf = requestPdf(input.pdf)
  const { id: report, template, title, cadence, day, recipients, note } = input
  const first = await preview(db, actor, id, {
    template,
    period: lastPeriod(cadence, Date.now()),
    ...(title !== undefined && { title }),
  })
  if (!first.body) throw new Fault('conflict')
  const saved = draftOf(report, first.title, { ...first.body, draft: false })
  return moduleCommand('reports', db, actor, WorkspaceId.parse(id), async (tx, s) => {
    await store(tx, s, saved)
    const schedule = await storeSchedule(tx, s, {
      action: 'save',
      id: report,
      version: null,
      cadence,
      day,
    })
    if (recipients.length) await storePlan(tx, s, origin, report, { version: 0, recipients, note, pdf })
    return schedule
  })
}
