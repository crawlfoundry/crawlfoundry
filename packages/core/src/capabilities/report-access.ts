import { z } from 'zod'
import { Instant, instant } from '@crawlfoundry/contracts/agent/common'
import { ReportOnly, sample } from '@crawlfoundry/contracts/agent/reports'
import {
  ReportPlan,
  ReportAnswers,
  ReportSchedule,
  SharedReportIndex,
  SharedReport,
  SharedReportKey,
  SharedReportsQuery,
} from '@crawlfoundry/contracts/shared-reports'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import { sharedReports } from '@crawlfoundry/database'
import { moduleQuery } from '../modules.ts'
import { plan } from '../report-delivery.ts'
import { answers, schedule } from '../shared-reports.ts'
import { slice } from './paging.ts'
import { capability } from './registry.ts'

export const reportAnswers = capability({
  id: 'reports.answers',
  right: 'read',
  paged: true,
  usual: 4,
  title: { de: 'Antworten zum Bericht', en: 'Report responses' },
  text: {
    de: 'Lies Zustimmungen und Fragen zu den Ausgaben eines Berichts. Den Fragetext siehst du nur in der Anwendung und über REST.',
    en: 'Read approvals and questions by report version. Question text is available in the app and through REST only.',
  },
  input: ReportOnly,
  output: z.strictObject({ items: z.array(ReportAnswers.element.extend({ at: Instant })) }),
  untrusted: ['items.person', 'items.text'],
  rest: { method: 'GET', path: '/reports/{reportId}/answers' },
  example: { reportId: sample.report },
  async run({ db, actor, site, page }, { reportId }) {
    const rows = await answers(db, actor, site.id, DocumentId.parse(reportId))
    const { items, ...rest } = slice(page, rows)
    return {
      ...rest,
      data: { items: items.map((row) => ({ ...row, at: instant(row.at) })) },
      source: 'entered',
    }
  },
})

export const deliveryPlan = capability({
  id: 'reports.plan',
  right: 'read',
  title: { de: 'Versandplan lesen', en: 'Read the delivery plan' },
  text: {
    de: 'Empfänger, offene Bestätigungen und Versandart. Mit editions kannst du den Plan speichern.',
    en: 'Recipients, pending confirmations and delivery format. Use editions to save changes.',
  },
  input: ReportOnly,
  output: ReportPlan,
  untrusted: ['note'],
  rest: { method: 'GET', path: '/reports/{reportId}/plan' },
  example: { reportId: sample.report },
  async run({ db, actor, site }, { reportId }) {
    return { data: await plan(db, actor, site.id, DocumentId.parse(reportId)) }
  },
})
export const reportSchedule = capability({
  id: 'reports.schedule',
  right: 'read',
  title: { de: 'Zeitplan und Ausgaben lesen', en: 'Read schedule and editions' },
  text: {
    de: 'Zeigt den Rhythmus und für jede Ausgabe den Zeitraum, den Stand und bei Berechtigung den Versand.',
    en: 'Shows the schedule, period and status of each edition and its delivery status when permitted.',
  },
  input: ReportOnly,
  output: ReportSchedule.pick({ id: true, schedule: true, editions: true }),
  rest: { method: 'GET', path: '/reports/{reportId}/schedule' },
  example: { reportId: sample.report },
  async run({ db, actor, site }, { reportId }) {
    const result = await schedule(db, actor, site.id, DocumentId.parse(reportId))
    return { data: { id: result.id, schedule: result.schedule, editions: result.editions } }
  },
})
export const shared = capability({
  id: 'reports.shared',
  right: 'read',
  title: { de: 'Freigegebene Berichte', en: 'Shared reports' },
  text: {
    de: 'Aktuelle Freigaben für Kunden dieser Website. Beginne mit Seite 1.',
    en: 'Current client releases on this site. Start at page 1.',
  },
  input: SharedReportsQuery,
  output: SharedReportIndex,
  untrusted: ['items'],
  rest: { method: 'GET', path: '/reports/shared' },
  example: { page: 1 },
  async run({ db, actor, site }, { page }) {
    return {
      data: await moduleQuery('reports', db, actor, site.id, SharedReportIndex, (tx, s) =>
        sharedReports.released(tx, s, page, null, SharedReportIndex),
      ),
    }
  },
})
export const released = capability({
  id: 'reports.shared_report',
  right: 'read',
  title: { de: 'Freigegebenen Bericht lesen', en: 'Read a shared report' },
  text: {
    de: 'Lies die freigegebene Ausgabe mit dem Schlüssel aus der Liste.',
    en: 'Read the released edition by its key in the list.',
  },
  input: z.strictObject({ key: SharedReportKey }),
  output: z.strictObject({ report: SharedReport }),
  untrusted: ['report'],
  rest: { method: 'GET', path: '/reports/shared/{key}' },
  example: { key: '0'.repeat(64) },
  async run({ db, actor, site }, { key }) {
    const load = () =>
      moduleQuery('reports', db, actor, site.id, SharedReport, (tx, s) =>
        sharedReports.released(tx, s, 1, key, SharedReport),
      )
    return { data: { report: await load() } }
  },
})
