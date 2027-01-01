import { deliverEdition } from './report-delivery.ts'
import type { z } from 'zod'
import { WorkspaceId, OrganizationId, Site } from '@crawlfoundry/contracts/access'
import type { Window } from '@crawlfoundry/contracts/analytics'
import { DocumentId, DocumentTitle, Report, ReportChapter } from '@crawlfoundry/contracts/documents'
import { calendarDay, shiftDay, type Baseline } from '@crawlfoundry/contracts/monitoring'
import {
  ReportPreview,
  AnswerQuery,
  ReportAnswers,
  ReportReply,
  ReportSchedule,
  ScheduleCommand,
  ReleaseState,
  ReleaseCommand,
  SharedReport,
  SharedReportKey,
  SharedReportsQuery,
  SharedReportIndex,
  reportEdition,
  ReportPartKey,
  composeReport,
  measurementSource,
  missingPart,
  partOn,
  reportParts,
  reportText,
  reportTitle,
  periodLabel,
  reportSections,
  templateParts,
  type ReportLanguage,
  type ReportSnapshot,
  type ScheduleCadence,
} from '@crawlfoundry/contracts/shared-reports'
import { ScheduleId } from '@crawlfoundry/contracts/automation'
import {
  automation,
  reportLibrary,
  reportReadings,
  sharedReports,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, workspaceCommand, workspaceQuery } from './access.ts'
import { automationService } from './automation.ts'
import { monthWindowMs } from './automation-schedule.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { assemble } from './report-readings.ts'

function requireSession(actor: Principal) {
  if (actor.kind !== 'session' || !Site.shape.accessRevision.safeParse(actor.expectedAccess).success)
    throw new Fault('forbidden')
}

export function state(db: Database, actor: Principal, id: WorkspaceId, report: DocumentId) {
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), ReleaseState, (tx, s) =>
    sharedReports.state(tx, s, DocumentId.parse(report)),
  )
}

export function preview(db: Database, actor: Principal, id: WorkspaceId, report: DocumentId) {
  requireSession(actor)
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), ReportPreview, (tx, s) =>
    sharedReports.preview(tx, s, DocumentId.parse(report)),
  )
}

// Only a person releases a report to the accounts of a client. SQL also lets a connection end it.
export function change(db: Database, actor: Principal, id: WorkspaceId, command: ReleaseCommand) {
  const request = ReleaseCommand.parse(command)
  // The SQL operation locks the organization before taking the module's membership and site locks.
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s) => {
    const result = await sharedReports.change(tx, s, request)
    if (result !== 'ok') throw new Fault(result)
    const current = await sharedReports.state(tx, s, request.id)
    if (!current) throw new Fault('conflict')
    return current
  })
}

// Customer access is an organization permission and never a workspace read grant.
// A second transaction catches a withdrawal or assignment change during the read.
async function read<T extends SharedReport | SharedReportIndex>(
  db: Database,
  actor: Principal,
  organization: OrganizationId,
  schema: z.ZodType<T>,
  page: number,
  key: string | null,
): Promise<T> {
  requireSession(actor)
  const team = OrganizationId.parse(organization)
  const load = () =>
    db.read(actor, async (tx) => {
      const value = await sharedReports.forCustomer(tx, team, page, key)
      if (value === null) throw new Fault('not_found')
      return schema.parse(value)
    })
  const before = await load()
  const current = await load()
  const edition = (value: T) => JSON.stringify('key' in value ? reportEdition(value) : value)
  if (edition(before) !== edition(current)) throw new Fault('conflict')
  return current
}

export function list(db: Database, actor: Principal, organization: OrganizationId, page: number) {
  return read(db, actor, organization, SharedReportIndex, SharedReportsQuery.parse({ page }).page, null)
}

export function detail(db: Database, actor: Principal, organization: OrganizationId, key: string) {
  return read(db, actor, organization, SharedReport, 1, SharedReportKey.parse(key))
}

export async function reply(
  db: Database,
  actor: Principal,
  org: OrganizationId,
  key: string,
  input: ReportReply,
) {
  requireSession(actor)
  const command = ReportReply.parse(input)
  const team = OrganizationId.parse(org)
  const ref = SharedReportKey.parse(key)
  return db.write(actor, async (tx) => {
    const current = await sharedReports.forCustomer(tx, team, 1, ref)
    if (current == null || SharedReport.parse(current).key !== ref) throw new Fault('not_found')
    const result = await sharedReports.reply(tx, team, ref, command)
    if ('error' in result) throw new Fault(result.error)
    return result
  })
}

export function answers(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  reports: DocumentId[] | DocumentId,
) {
  if (actor.kind === 'chat' || actor.kind === 'own_agent') throw new Fault('forbidden')
  const { ids } = AnswerQuery.parse({ ids: Array.isArray(reports) ? reports : [reports] })
  return moduleQuery('reports', db, actor, site, ReportAnswers, async (tx, s) => {
    if (!Array.isArray(reports) && !(await reportLibrary.view(tx, s, reports)))
      throw new Fault('not_found')
    return sharedReports.answers(tx, s, ids)
  })
}

export function schedule(db: Database, actor: Principal, id: WorkspaceId, report: DocumentId) {
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), ReportSchedule, (tx, s) =>
    sharedReports.schedule(tx, s, DocumentId.parse(report)),
  )
}

// Writing requires the same module write access as creating a report. Editions buy nothing.
export function changeSchedule(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  command: ScheduleCommand,
) {
  const request = ScheduleCommand.parse(command)
  return moduleCommand('reports', db, actor, WorkspaceId.parse(id), (tx, s) =>
    storeSchedule(tx, s, request),
  )
}
export async function storeSchedule(tx: Tx, s: Scope, request: ScheduleCommand) {
  const result = await sharedReports.changeSchedule(tx, s, request)
  if (result !== 'ok') throw new Fault(result)
  const current = await sharedReports.schedule(tx, s, request.id)
  if (!current) throw new Fault('conflict')
  return ReportSchedule.parse(current)
}

// The last full week or month before a moment, as app.report_period counts it.
export function lastPeriod(cadence: ScheduleCadence, now: number): Window {
  const today = calendarDay(now)
  if (cadence === 'monthly') {
    const to = shiftDay(today.slice(0, 8) + '01', -1)
    return { from: to.slice(0, 8) + '01', to }
  }
  const to = shiftDay(today, -(new Date(now).getUTCDay() || 7))
  return { from: shiftDay(to, -6), to }
}

// Makes the edition of the last full period now. One that exists or is being made is answered
// instead of a second one, so nobody receives the same report twice.
export async function issueNow(db: Database, actor: Principal, id: WorkspaceId, report: DocumentId) {
  const workspace = WorkspaceId.parse(id)
  const edition = async () => {
    const { schedule: plan, editions } = await schedule(db, actor, workspace, report)
    if (plan?.state !== 'active') throw new Fault('conflict')
    const { from } = lastPeriod(plan.cadence, Date.now())
    return editions.find((e) => e.period.from === from && (e.state === 'pending' || e.state === 'ready'))
  }
  const open = await edition()
  if (open) return open
  const automated = await workspaceQuery(db, actor, workspace, ScheduleId.nullable(), async (tx, s) => {
    const { startMs, endMs } = monthWindowMs(Date.now())
    const plans = await automation.listSchedules(tx, s, startMs, endMs)
    return plans.find(({ scope }) => 'reportId' in scope && scope.reportId === report)?.id ?? null
  })
  if (!automated) throw new Fault('conflict')
  await automationService(db).runNow(actor, workspace, automated)
  const made = await edition()
  if (!made) throw new Fault('conflict')
  return made
}

type Edition = Omit<reportReadings.Edition, 'readings'>
type Language = ReportLanguage

export function editionLabel(period: Window, cadence: Edition['cadence'], language: Language) {
  const options = { timeZone: 'UTC', year: 'numeric' } as const
  if (cadence === 'monthly')
    return new Intl.DateTimeFormat(language, { ...options, month: 'long' }).format(
      Date.parse(period.from),
    )
  return new Intl.DateTimeFormat(language, { ...options, month: 'short', day: 'numeric' }).formatRange(
    Date.parse(period.from),
    Date.parse(period.to),
  )
}

// A calendar month compares with the complete month before, a week with the seven days before.
function baseline(period: Window, cadence: Edition['cadence']): Baseline {
  if (cadence === 'weekly') return 'previous'
  const to = shiftDay(period.from, -1)
  return { from: to.slice(0, 8) + '01', to }
}

const { language: ReportLang, theme: Theme, depth: Depth, layout: Layout } = Report.shape
// Compose one edition from stored readings with the same chapters as the create dialog. The
// template decides selection, order and style. A chosen chapter without data keeps its place
// with a note, a switched-off module drops it. Null: nothing of the choice has data.
export function composeEdition(edition: Edition, { site, readings }: ReportSnapshot) {
  const { cadence, period, template } = edition
  // Only valid values of an old template carry over.
  const language = ReportLang.catch(undefined).parse(template['language']) ?? 'de'
  const theme = Theme.catch(undefined).parse(template['theme'])
  const depth = Depth.catch(undefined).parse(template['depth'])
  const layout = Layout.catch(undefined).parse(template['layout'])
  const intro = Report.shape.intro.catch('').parse(template['intro'])
  const compare = baseline(period, cadence)
  const chapters = [
    ...new Set(template.sections.flatMap((s) => ReportChapter.safeParse(s['chapter']).data ?? [])),
  ]
  const body = chapters.length
    ? composeReport(
        site,
        readings,
        {
          settings: {
            language,
            theme: theme ?? 'seo',
            depth: depth ?? 'full',
            layout,
            chapters,
            compare,
          },
          intro,
          notes: true,
        },
        edition.brand,
      ).body
    : figures()
  if (!body) return null
  const label = editionLabel(period, cadence, language)
  const source = Report.shape.period.safeParse(template['period'])
  const suffix = source.success ? ' · ' + periodLabel(source.data, language) : ''
  const base =
    suffix && edition.title.endsWith(suffix) ? edition.title.slice(0, -suffix.length) : edition.title
  body.generatedText =
    base === reportTitle(language, theme) &&
    intro === reportText(language)('rpDefaultIntro', { domain: site.domain })
  const title = Array.from(base)
    .slice(0, 197 - Array.from(label).length)
    .join('')
    .trim()
  if (template['rival'] && readings.rival?.id && template['rival'] !== readings.rival.id) {
    const section = body.sections.find((s) => s.chapter === 'rivals' || s.part === 'competition')
    if (section)
      section.text += '\n\n' + reportText(language)('rpRivalChanged', { domain: readings.rival.domain })
  }
  return { title: DocumentTitle.parse(title + ' · ' + label), body }

  // Reports from before the chapters repeat their standard sections with key figures only.
  function figures() {
    const provider = measurementSource(readings.monitoring?.source?.provider, language)
    const parts = reportParts(site, readings, language, provider, { period, measure: period, compare })
    const wanted = templateParts(template.sections)
    const order = wanted.length ? wanted : ReportPartKey.options
    if (!parts.some((part) => order.includes(part.key))) return null
    const sections = order.flatMap((key) => {
      const own = parts.filter((part) => part.key === key)
      if (own.length || !wanted.length || !partOn(key, site.modules)) return own
      return [missingPart(key, period, language)]
    })
    return Report.parse({
      kind: 'report',
      ...(readings.rival?.id && { rival: readings.rival.id }),
      language,
      ...(layout && { layout }),
      ...(theme && { theme }),
      ...(depth && { depth }),
      compare,
      period,
      intro,
      sections: reportSections(sections, period, language),
      ...(edition.brand && { brand: edition.brand }),
    })
  }
}

export const issueEditions = (db: Database) => sharedReports.dispatchEditions(db)
export const processEdition = (db: Database, delivery: string) =>
  sharedReports.issueEdition(
    db,
    delivery,
    async (tx) => {
      const input = await reportReadings.readEdition(tx, delivery)
      if (!input) return undefined
      const { readings, ...edition } = input
      // An edition only shows link lists of its own period.
      const links = readings.links && readings.links.date >= edition.period.from ? readings.links : null
      const snapshot = await assemble(tx, { ...readings, links }, edition.period, Date.now())
      return composeEdition(edition, snapshot)
    },
    (tx) => deliverEdition(tx, db.queue, delivery),
  )
export const consumeEditions = (db: Database, signal: AbortSignal) =>
  sharedReports.consumeEditions(db, signal, (delivery) => processEdition(db, delivery))
