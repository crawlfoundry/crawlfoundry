import { deliverEdition } from './report-delivery.ts'
import { z } from 'zod'
import { WorkspaceId, OrganizationId, Site } from '@crawlfoundry/contracts/access'
import { SearchValue, searchSummary, type Window } from '@crawlfoundry/contracts/analytics'
import { belongsTo, DocumentId, DocumentTitle, Report } from '@crawlfoundry/contracts/documents'
import { AnalyticsDay, dailyReadings, trafficTotals } from '@crawlfoundry/contracts/monitoring'
import { mentions } from '@crawlfoundry/contracts/visibility'
import {
  ReportPreview,
  ReportSchedule,
  ScheduleCommand,
  ReleaseState,
  ReleaseCommand,
  SharedReport,
  SharedReportKey,
  SharedReportsQuery,
  SharedReportIndex,
  ReportPartKey,
  backlinksPart,
  competitionPart,
  missingPart,
  rankingsPart,
  reportPartTypes,
  reportImpact,
  reportWork,
  templateParts,
  visibilityPart,
  vitalsPart,
  workPart,
  type ReportPart,
  type TemplateSection,
} from '@crawlfoundry/contracts/shared-reports'
import { sharedReports, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, workspaceCommand } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

const SearchDay = SearchValue.safeExtend({ date: z.iso.date() })

function requireSession(actor: Principal) {
  if (actor.kind !== 'session' || !Site.shape.accessRevision.safeParse(actor.expectedAccess).success)
    throw new Fault('forbidden')
}

export function state(db: Database, actor: Principal, id: WorkspaceId, report: DocumentId) {
  requireSession(actor)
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

export function change(db: Database, actor: Principal, id: WorkspaceId, command: ReleaseCommand) {
  requireSession(actor)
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
async function read<S extends z.ZodType>(
  db: Database,
  actor: Principal,
  organization: OrganizationId,
  schema: S,
  page: number,
  key: string | null,
): Promise<z.output<S>> {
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
  if (JSON.stringify(before) !== JSON.stringify(current)) throw new Fault('conflict')
  return current
}

export function list(db: Database, actor: Principal, organization: OrganizationId, page: number) {
  return read(db, actor, organization, SharedReportIndex, SharedReportsQuery.parse({ page }).page, null)
}

export function detail(db: Database, actor: Principal, organization: OrganizationId, key: string) {
  return read(db, actor, organization, SharedReport, 1, SharedReportKey.parse(key))
}

export function schedule(db: Database, actor: Principal, id: WorkspaceId, report: DocumentId) {
  requireSession(actor)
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
  requireSession(actor)
  const request = ScheduleCommand.parse(command)
  return moduleCommand('reports', db, actor, WorkspaceId.parse(id), async (tx, s) => {
    const result = await sharedReports.changeSchedule(tx, s, request)
    if (result !== 'ok') throw new Fault(result)
    const current = await sharedReports.schedule(tx, s, request.id)
    if (!current) throw new Fault('conflict')
    return ReportSchedule.parse(current)
  })
}

type Edition = sharedReports.EditionInput
type Language = Edition['language']
type Section = Report['sections'][number]
type Metric = NonNullable<Section['metrics']>[number]
const dayMs = 86400000
const iso = (time: number) => new Date(time).toISOString().slice(0, 10)
const span = ({ from, to }: Window) => 1 + (Date.parse(to) - Date.parse(from)) / dayMs

// Document text is stored, not rendered, so an edition carries its own two languages.
const words = {
  de: {
    monitoring: 'Besucher',
    googleSearch: 'Google-Suche',
    audit: 'Site Audit',
    visits: 'Besuche',
    views: 'Seitenaufrufe',
    bounce: 'Absprungrate',
    duration: 'Ø Besuchsdauer',
    clicks: 'Klicks',
    impressions: 'Impressionen',
    ctr: 'Klickrate',
    position: 'Ø Position',
    pages: 'Geprüfte Seiten',
    errors: 'Fehler',
    warnings: 'Warnungen',
    zero: 'Vorher 0',
    points: (v: string) => v + ' Pkt.',
    seconds: (v: string) => v + ' s',
    prior: (period: string) => 'Vergleich mit ' + period,
    coverage: (available: number, total: number) =>
      `${available} von ${total} Tagen mit gespeicherten Tageswerten. Fehlende Tage bleiben offen.`,
    trafficNext: 'Vergleiche die meistbesuchten Seiten mit den Einstiegsseiten im Besucherbericht.',
    searchNext:
      'Prüfe in der Google-Suche, welche Suchanfragen viele Impressionen und wenige Klicks erhalten.',
    audit_: (pages: number, errors: number, warnings: number) =>
      `${pages === 1 ? 'Eine Seite wurde' : pages + ' Seiten wurden'} geprüft. Der Site Audit ergab ${errors === 1 ? 'einen Fehler' : errors + ' Fehler'} und ${warnings === 1 ? 'eine Warnung' : warnings + ' Warnungen'}.`,
    partial: 'Die Prüfung umfasst nicht alle Seiten der Website.',
    issues:
      'Prüfe die betroffenen URLs im Site Audit und kontrolliere die Änderungen mit einem weiteren Durchlauf.',
    repeat: 'Wiederhole die Prüfung nach der nächsten Änderung an der Website.',
  },
  en: {
    monitoring: 'Visitors',
    googleSearch: 'Google Search',
    audit: 'Site audit',
    visits: 'Visits',
    views: 'Page views',
    bounce: 'Bounce rate',
    duration: 'Avg. duration',
    clicks: 'Clicks',
    impressions: 'Impressions',
    ctr: 'CTR',
    position: 'Avg. position',
    pages: 'Pages checked',
    errors: 'Errors',
    warnings: 'Warnings',
    zero: 'Previously 0',
    points: (v: string) => v + ' pp',
    seconds: (v: string) => v + ' s',
    prior: (period: string) => 'Compared with ' + period,
    coverage: (available: number, total: number) =>
      `${available} of ${total} days have stored daily readings. Missing days remain blank.`,
    trafficNext: 'Compare the most viewed pages with the entry pages in the visitors report.',
    searchNext: 'In Google Search, check which queries receive many impressions and few clicks.',
    audit_: (pages: number, errors: number, warnings: number) =>
      `The site audit checked ${pages === 1 ? 'one page' : pages + ' pages'} and found ${errors === 1 ? 'one error' : errors + ' errors'} and ${warnings === 1 ? 'one warning' : warnings + ' warnings'}.`,
    partial: 'The audit does not cover every page of the website.',
    issues: 'Review the affected URLs in the site audit and run another audit to check your changes.',
    repeat: 'Repeat the audit after the next website change.',
  },
} as const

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

function previousPeriod(period: Window, cadence: Edition['cadence']): Window {
  const to = iso(Date.parse(period.from) - dayMs)
  if (cadence === 'monthly') return { from: to.slice(0, 8) + '01', to }
  return { from: iso(Date.parse(period.from) - span(period) * dayMs), to }
}

type Measures = Record<string, number | null>
const trafficKeys = ['visits', 'views', 'bounce', 'duration'] as const
const searchKeys = ['clicks', 'impressions', 'ctr', 'position'] as const

function readings(entry: Edition['measurements'][number], period: Window) {
  // A traffic adapter may end the stored period within its last day. That day is not complete.
  const through = entry.measuredThrough
  const cut =
    entry.kind === 'traffic' && through && entry.currentTo
      ? through >= Date.parse(entry.currentTo) && through < Date.parse(entry.currentTo) + dayMs - 1
        ? entry.currentTo
        : undefined
      : undefined
  const days =
    entry.kind === 'traffic'
      ? entry.days.flatMap((raw) => {
          const day = AnalyticsDay.safeParse(raw).data
          return day && day.date !== cut && (day.visits !== null || day.views !== null) ? [day] : []
        })
      : entry.days.flatMap((raw) => {
          const day = SearchDay.safeParse(raw).data
          return day ? [day] : []
        })
  // Identical copies from overlapping series count once. Conflicting copies stay unknown.
  const unique = [...new Map(days.map((d) => [d.date + JSON.stringify(d), d])).values()]
  const selected = dailyReadings<(typeof unique)[number]>(unique, period.from, span(period))
  const available = selected.filter((d) => d !== undefined)
  if (!available.length) return undefined
  const values: Measures | undefined =
    entry.kind === 'traffic'
      ? trafficTotals(available as AnalyticsDay[])
      : searchSummary(available as z.infer<typeof SearchDay>[])
  return (
    values && { values, complete: available.length === selected.length, available: available.length }
  )
}

function format(key: string, value: number, language: Language) {
  const w = words[language]
  const number = (digits: number) => value.toLocaleString(language, { maximumFractionDigits: digits })
  if (key === 'bounce' || key === 'ctr') return number(1) + (language === 'de' ? ' %' : '%')
  if (key === 'duration') return w.seconds(number(0))
  if (key === 'position') return number(1)
  return number(0)
}

function difference(key: string, value: number, before: number, language: Language) {
  const w = words[language]
  const signed = (n: number, digits: number) =>
    n.toLocaleString(language, { signDisplay: 'exceptZero', maximumFractionDigits: digits })
  if (key === 'bounce' || key === 'ctr') return w.points(signed(value - before, 1))
  if (key === 'position') return signed(value - before, 1)
  if (before === 0) return w.zero
  return signed((100 * (value - before)) / before, 1) + (language === 'de' ? ' %' : '%')
}

function measurement(input: Edition, entry: Edition['measurements'][number]): Section | undefined {
  const w = words[input.language]
  const current = readings(entry, input.period)
  if (!current) return undefined
  const prior = previousPeriod(input.period, input.cadence)
  const earlier = current.complete ? readings(entry, prior) : undefined
  const before = earlier?.complete ? earlier.values : undefined
  const metrics: Metric[] = []
  for (const key of entry.kind === 'traffic' ? trafficKeys : searchKeys) {
    const value = current.values[key]
    if (value == null) continue
    const row: Metric = { label: w[key], value: format(key, value, input.language) }
    const old = before?.[key]
    if (old != null) {
      row.previous = format(key, old, input.language)
      row.change = difference(key, value, old, input.language)
    }
    metrics.push(row)
  }
  if (!metrics.length) return undefined
  const total = span(input.period)
  const text = [
    metrics.some((m) => m.previous) && w.prior(editionLabel(prior, input.cadence, input.language)),
    !current.complete && w.coverage(current.available, total),
    entry.kind === 'traffic' ? w.trafficNext : w.searchNext,
  ]
    .filter(Boolean)
    .join('\n\n')
  const heading = w[entry.feature]
  const date = [iso(entry.fetchedAt), input.period.to].sort()[0] ?? input.period.to
  return {
    part: reportPartTypes[entry.feature],
    heading,
    source: heading + ' · ' + editionLabel(input.period, input.cadence, input.language),
    date,
    text,
    metrics,
  }
}

function auditSection(input: Edition): Section | undefined {
  const audit = input.audit
  if (!audit) return undefined
  const w = words[input.language]
  const errors = audit.findingCount - audit.warningCount
  const count = (value: number) => value.toLocaleString(input.language)
  return {
    part: 'audit',
    heading: w.audit,
    source: w.audit,
    date: iso(audit.checkedAt),
    text: [
      w.audit_(audit.pagesChecked, errors, audit.warningCount),
      audit.coverage === 'partial' && w.partial,
      audit.nextAction === 'review_findings' ? w.issues : w.repeat,
    ]
      .filter(Boolean)
      .join('\n\n'),
    metrics: [
      { label: w.pages, value: count(audit.pagesChecked) },
      { label: w.errors, value: count(errors) },
      { label: w.warnings, value: count(audit.warningCount) },
    ],
  }
}

type Parts = Omit<sharedReports.EditionParts, 'template'> & {
  template: readonly TemplateSection[]
}
type Work = Parts['work'][number]

function workState({ decision, before, after }: Work) {
  if (before.state === 'expired' || after?.state === 'expired') return 'expired'
  if (decision === null) return 'open'
  if (decision === 'declined') return 'declined'
  return !after || after.outcome === 'baseline' ? 'waiting' : after.outcome
}

// Stored aggregates per section. Undefined means the module is on but holds
// no data for the period. Off modules are absent from the map.
function storedParts(input: Edition, parts: Parts | null) {
  const { language, period } = input
  const context = {
    language,
    label: (window: Window) =>
      window.from === window.to ? window.from : window.from + ' – ' + window.to,
  }
  const on = (...modules: string[]) => !parts || modules.every((m) => parts.modules.includes(m))
  const feature = (name: 'monitoring' | 'googleSearch') => {
    const entry = input.measurements.find((m) => m.feature === name)
    return entry && measurement(input, entry)
  }
  const result = new Map<ReportPartKey, Section | ReportPart | undefined>([
    ['audit', auditSection(input)],
  ])
  if (on('monitoring')) result.set('monitoring', feature('monitoring'))
  if (on('googleSearch')) result.set('googleSearch', feature('googleSearch'))
  if (!parts) return result
  const includes = (date: string) => date >= period.from && date <= period.to
  if (on('monitoring')) {
    const v = parts.vitals
    const heading = words[language].monitoring
    result.set(
      'vitals',
      v
        ? vitalsPart(
            {
              vitals: v.vitals,
              period: v.period,
              date: [iso(v.fetchedAt), period.to].sort()[0] ?? period.to,
              source: heading + ' · ' + context.label(v.period),
            },
            context,
          )
        : undefined,
    )
  }
  const tasks = parts.work.map((task) => ({
    ...task,
    workspaceId: input.delivery,
    state: workState(task),
  }))
  result.set(
    'work',
    workPart(
      reportWork(
        { workspaceId: input.delivery, domain: input.domain, modules: parts.modules },
        tasks,
        includes,
      ),
      context,
      reportImpact({ modules: parts.modules }, parts.impact, includes),
    ),
  )
  const k = parts.keywords
  if (on('keywords'))
    result.set(
      'keywords',
      k && k.from !== null && k.to !== null
        ? rankingsPart({ ...k, from: iso(k.from), to: iso(k.to) }, context)
        : undefined,
    )
  const c = parts.competition
  if (on('competition', 'keywords'))
    result.set(
      'competition',
      c && c.from !== null && c.to !== null
        ? competitionPart({ ...c, from: iso(c.from), to: iso(c.to) }, context)
        : undefined,
    )
  const b = parts.backlinks
  if (on('backlinks'))
    result.set('backlinks', b ? backlinksPart({ ...b, from: period.from }, context) : undefined)
  const ai = parts.visibility
  if (on('visibility')) {
    const answers = ai?.answers ?? []
    // The same figures as in the app. Origins are never added up. Until every answer of a period is
    // counted, the stored texts are read as before.
    const counted = ai?.origins?.[0]
    const times = answers.map((a) => a.observedAt)
    result.set(
      'visibility',
      counted?.answers && !ai?.origins?.some((row) => row.waiting)
        ? visibilityPart(
            {
              total: counted.answers,
              mentions: counted.mentioned,
              cited: counted.cited,
              from: iso(counted.first),
              to: iso(counted.last),
              answers: { shown: counted.answers, total: counted.answers },
              origin: counted.origin,
            },
            context,
          )
        : ai && answers.length
          ? visibilityPart(
              {
                total: answers.length,
                mentions: answers.filter((a) => mentions(a.response, a.brand)).length,
                cited: answers.filter((a) =>
                  a.citations.some((url) => {
                    const host = URL.parse(url)?.hostname
                    return !!host && belongsTo(host, ai.domain)
                  }),
                ).length,
                from: iso(Math.min(...times)),
                to: iso(Math.max(...times)),
                answers: { shown: answers.length, total: ai.total },
              },
              context,
            )
          : undefined,
    )
  }
  return result
}

// Compose one edition from stored aggregates. Nothing is fetched or purchased.
// The template's standard sections decide selection and order. A selected
// section without data keeps its place with a note. A switched-off module drops it.
export function composeEdition(
  input: Edition,
  parts: Parts | null = null,
  style: sharedReports.EditionStyle = {},
) {
  const stored = storedParts(input, parts)
  const section = (value: Section | ReportPart | undefined) =>
    value && ('section' in value ? value.section : value)
  const chosen = parts ? templateParts(parts.template) : []
  const sections = chosen.length
    ? chosen.flatMap((key) =>
        stored.has(key)
          ? [section(stored.get(key)) ?? missingPart(key, input.period, input.language).section]
          : [],
      )
    : ReportPartKey.options.flatMap((key) => {
        const value = section(stored.get(key))
        return value ? [value] : []
      })
  if (
    !ReportPartKey.options.some(
      (key) => section(stored.get(key)) && (!chosen.length || chosen.includes(key)),
    )
  )
    return null
  const label = editionLabel(input.period, input.cadence, input.language)
  const title = Array.from(input.title)
    .slice(0, 197 - Array.from(label).length)
    .join('')
    .trim()
  return {
    title: DocumentTitle.parse(title + ' · ' + label),
    body: Report.parse({
      kind: 'report',
      language: input.language,
      ...(input.layout && { layout: input.layout }),
      ...editionStyle(style),
      period: input.period,
      intro: input.intro,
      sections,
    }),
  }
}

// Only valid template values carry over, so an old template still issues editions.
function editionStyle(style: sharedReports.EditionStyle) {
  const theme = Report.shape.theme.safeParse(style.theme)
  const depth = Report.shape.depth.safeParse(style.depth)
  const brand = Report.shape.brand.safeParse(style.brand)
  return {
    ...(theme.success && theme.data && { theme: theme.data }),
    ...(depth.success && depth.data && { depth: depth.data }),
    ...(brand.success && brand.data && { brand: brand.data }),
  }
}

export const issueEditions = (db: Database) => sharedReports.dispatchEditions(db)
export const processEdition = (db: Database, delivery: string) =>
  sharedReports.issueEdition(db, delivery, composeEdition, (tx) =>
    deliverEdition(tx, db.queue, delivery),
  )
export const consumeEditions = (db: Database, signal: AbortSignal) =>
  sharedReports.consumeEditions(db, signal, (delivery) => processEdition(db, delivery))
